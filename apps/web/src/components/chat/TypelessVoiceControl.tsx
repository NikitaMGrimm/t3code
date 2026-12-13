import { msg } from "gt-react";
import { useEffect, useId, useRef, useState } from "react";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "~/i18n/messages";
import {
  claimTypelessSession,
  currentTypelessVoiceSnapshot,
  registerTypelessComposer,
  typelessVoiceBridge,
  useTypelessInstall,
  useTypelessVoiceSnapshot,
} from "~/speech/typelessVoice";
import { ComposerSpeechControls } from "./ComposerSpeechButton";

export type TypelessVoicePhase =
  | "unavailable"
  | "idle"
  | "starting"
  | "recording"
  | "stopping"
  | "error";

export type TypelessVoiceControlState = {
  readonly available: boolean;
  readonly phase: TypelessVoicePhase;
  readonly shortcut: string | null;
  readonly error: string | null;
};

export type TypelessVoiceController = {
  readonly state: TypelessVoiceControlState;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => Promise<void>;
};

/**
 * Mirrors Typeless's own dictation state, which the desktop app reads from Typeless's floating
 * panel: started here or with Typeless's shortcut while T3 Code is focused, stopped here, with the
 * shortcut, or with Escape. A tap starts and finishes hands-free dictation; Escape discards it.
 */
export function useTypelessVoiceControl(options: {
  /** Typeless is this composer's voice destination. */
  readonly enabled: boolean;
  /** Only a composer on screen takes dictation started from Typeless's own shortcut. */
  readonly shown: boolean;
  /** Typeless pastes into the focused editor, so a dictation started by shortcut goes to this composer. */
  readonly hasFocus: () => boolean;
}): TypelessVoiceController {
  const install = useTypelessInstall();
  const available = install?.available === true;
  const watching = options.enabled && available;
  const ownerKey = useId();
  const { activity, owner, endedOwner } = useTypelessVoiceSnapshot(watching);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dismissedEndId, setDismissedEndId] = useState<number | null>(null);
  const operationRef = useRef(0);
  const hasFocus = useStableCallback(options.hasFocus);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers this composer to dictation started from Typeless's own shortcut
  useEffect(
    () => (watching && options.shown ? registerTypelessComposer(ownerKey, hasFocus) : undefined),
    [watching, options.shown, ownerKey, hasFocus],
  );

  const owned = activity.sessionId !== null && owner === ownerKey;
  const live = owned && (activity.phase === "starting" || activity.phase === "recording");
  const unresponsive =
    endedOwner === ownerKey &&
    activity.ended?.reason === "no-response" &&
    activity.ended.sessionId !== dismissedEndId;
  const phase: TypelessVoicePhase = !available
    ? "unavailable"
    : owned
      ? activity.phase === "finishing"
        ? "stopping"
        : activity.phase === "idle"
          ? "idle"
          : activity.phase
      : starting
        ? "starting"
        : error !== null || unresponsive
          ? "error"
          : "idle";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discards this composer's Typeless dictation, which would otherwise paste after it unmounts
  useEffect(
    () => () => {
      ++operationRef.current;
      const current = currentTypelessVoiceSnapshot();
      if (
        current.owner === ownerKey &&
        (current.activity.phase === "starting" || current.activity.phase === "recording")
      )
        void typelessVoiceBridge()
          ?.cancel()
          .catch(() => undefined);
    },
    [ownerKey],
  );

  const start = useStableCallback(async () => {
    const bridge = typelessVoiceBridge();
    if (!bridge || phase === "starting" || phase === "recording" || phase === "stopping") return;

    const operation = ++operationRef.current;
    setStarting(true);
    setError(null);
    setDismissedEndId(activity.ended?.sessionId ?? null);
    try {
      const started = await bridge.start();
      if (operation !== operationRef.current) {
        if (started?.sessionId != null) await bridge.cancel().catch(() => undefined);
        return;
      }
      if (started?.sessionId == null) setError(m(msg("Typeless could not start recording.")));
      else claimTypelessSession(started.sessionId, ownerKey);
    } catch {
      if (operation === operationRef.current) {
        setError(m(msg("Could not start Typeless recording.")));
      }
    } finally {
      if (operation === operationRef.current) setStarting(false);
    }
  });

  const stop = useStableCallback(async () => {
    const bridge = typelessVoiceBridge();
    if (!bridge || !live) return;
    try {
      if (!(await bridge.stop())) setError(m(msg("Typeless could not stop recording.")));
    } catch {
      setError(m(msg("Could not stop Typeless recording.")));
    }
  });

  // A start still in flight sees the new operation and discards its own recording.
  const cancel = useStableCallback(async () => {
    ++operationRef.current;
    setStarting(false);
    setError(null);
    if (unresponsive) setDismissedEndId(activity.ended?.sessionId ?? null);
    if (live)
      await typelessVoiceBridge()
        ?.cancel()
        .catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Typeless hears Escape through its own global hook, so this only records the discard
  useEffect(() => {
    if (!live) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      ++operationRef.current;
      void typelessVoiceBridge()
        ?.cancel({ heardEscape: true })
        .catch(() => undefined);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [live]);

  return {
    state: {
      available,
      phase,
      shortcut: install?.shortcut ?? null,
      error:
        phase !== "error"
          ? null
          : (error ?? m(msg("Typeless did not respond. Make sure it is running."))),
    },
    start,
    stop,
    cancel,
  };
}

function typelessSpeechState(state: TypelessVoiceControlState): VoiceInputState {
  switch (state.phase) {
    case "starting":
      return { phase: "preparing", error: null, errorAction: null };
    case "recording":
      return { phase: "recording", error: null, errorAction: null };
    case "stopping":
      return { phase: "transcribing", error: null, errorAction: null };
    case "error":
      return { phase: "error", error: state.error, errorAction: "retry" };
    case "unavailable":
      return { phase: "idle", error: null, errorAction: null };
    case "idle":
      return { phase: "idle", error: null, errorAction: null };
  }
}

export function TypelessVoiceButton({
  controller,
  disabled = false,
  onBeforeStart,
}: {
  readonly controller: TypelessVoiceController;
  readonly disabled?: boolean;
  readonly onBeforeStart?: () => void;
}) {
  const { state, start, stop } = controller;
  if (!state.available) return null;

  return (
    <ComposerSpeechControls
      state={typelessSpeechState(state)}
      shortcutLabel={state.shortcut}
      joined
      disabled={disabled}
      // Typeless's overlay can take focus for a moment as it starts; that is not the press ending.
      cancelOnBlur={false}
      onStart={() => {
        onBeforeStart?.();
        return start();
      }}
      onStop={() => stop()}
      onCancel={() => void controller.cancel()}
      onSkipPostProcessing={() => undefined}
    />
  );
}

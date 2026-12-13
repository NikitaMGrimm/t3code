import { msg } from "gt-react";
import { useEffect, useRef, useState } from "react";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";

import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { typelessVoiceBridge, useTypelessInstall } from "~/speech/typelessVoice";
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

type Activity = {
  readonly phase: Exclude<TypelessVoicePhase, "unavailable">;
  readonly error: string | null;
};

const IDLE: Activity = { phase: "idle", error: null };

export type TypelessVoiceController = {
  readonly state: TypelessVoiceControlState;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => Promise<void>;
};

/**
 * Drives Typeless's hands-free dictation by tapping its shortcut: one tap starts, the next
 * finishes and pastes into the focused editor, and Escape discards. Typeless reports nothing
 * back, so this state is T3 Code's own record of the taps it sent.
 */
export function useTypelessVoiceControl(): TypelessVoiceController {
  const install = useTypelessInstall();
  const [activity, setActivity] = useState(IDLE);
  const activityRef = useRef(activity);
  const operationRef = useRef(0);

  const update = useStableCallback((next: Activity) => {
    activityRef.current = next;
    setActivity(next);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- discards an external Typeless dictation that would otherwise paste after this editor unmounts
  useEffect(
    () => () => {
      ++operationRef.current;
      if (activityRef.current.phase === "recording")
        void typelessVoiceBridge()
          ?.cancel()
          .catch(() => undefined);
    },
    [],
  );

  const start = useStableCallback(async () => {
    const bridge = typelessVoiceBridge();
    const { phase } = activityRef.current;
    if (!bridge || phase === "starting" || phase === "recording" || phase === "stopping") return;

    const operation = ++operationRef.current;
    update({ phase: "starting", error: null });
    try {
      const started = await bridge.start();
      if (operation !== operationRef.current) {
        if (started) await bridge.cancel().catch(() => undefined);
        return;
      }
      update(
        started
          ? { phase: "recording", error: null }
          : { phase: "error", error: m(msg("Typeless could not start recording.")) },
      );
    } catch {
      if (operation === operationRef.current) {
        update({ phase: "error", error: m(msg("Could not start Typeless recording.")) });
      }
    }
  });

  const stop = useStableCallback(async () => {
    const bridge = typelessVoiceBridge();
    if (!bridge || activityRef.current.phase !== "recording") return;

    const operation = ++operationRef.current;
    update({ phase: "stopping", error: null });
    try {
      const stopped = await bridge.stop();
      if (operation !== operationRef.current) return;
      update(
        stopped ? IDLE : { phase: "error", error: m(msg("Typeless could not stop recording.")) },
      );
    } catch {
      if (operation === operationRef.current) {
        update({ phase: "error", error: m(msg("Could not stop Typeless recording.")) });
      }
    }
  });

  // A start still in flight sees the new operation and discards its own recording.
  const cancel = useStableCallback(async () => {
    const recording = activityRef.current.phase === "recording";
    ++operationRef.current;
    update(IDLE);
    if (recording)
      await typelessVoiceBridge()
        ?.cancel()
        .catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Typeless hears Escape through its own global hook, so this only mirrors the discard
  useEffect(() => {
    if (activity.phase !== "starting" && activity.phase !== "recording") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      ++operationRef.current;
      update(IDLE);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [activity.phase, update]);

  const available = install?.available === true;
  return {
    state: {
      available,
      phase: available ? activity.phase : "unavailable",
      shortcut: install?.shortcut ?? null,
      error: activity.error,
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

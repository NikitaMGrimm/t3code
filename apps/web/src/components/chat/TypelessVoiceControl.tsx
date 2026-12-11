import { msg } from "gt-react";
import { useEffect, useRef, useState } from "react";
import type { VoiceInputState } from "@t3tools/client-runtime/voice-input";
import type { DesktopBridge } from "@t3tools/contracts";

import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { ComposerSpeechControls } from "./ComposerSpeechButton";

type TypelessVoiceBridge = NonNullable<DesktopBridge["typelessVoice"]>;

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

const INITIAL_STATE: TypelessVoiceControlState = {
  available: false,
  phase: "unavailable",
  shortcut: null,
  error: null,
};

function desktopTypelessVoiceBridge(): TypelessVoiceBridge | null {
  if (typeof window === "undefined") return null;
  return window.desktopBridge?.typelessVoice ?? null;
}

function errorState(state: TypelessVoiceControlState, message: string): TypelessVoiceControlState {
  return { ...state, phase: "error", error: message };
}

export type TypelessVoiceController = {
  readonly state: TypelessVoiceControlState;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => Promise<void>;
};

export function useTypelessVoiceControl(): TypelessVoiceController {
  const [state, setState] = useState(INITIAL_STATE);
  const stateRef = useRef(state);
  const operationRef = useRef(0);

  const updateState = useStableCallback((next: TypelessVoiceControlState) => {
    stateRef.current = next;
    setState(next);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the installed Typeless bridge and releases its held hotkey while mounted
  useEffect(() => {
    const bridge = desktopTypelessVoiceBridge();
    if (!bridge) return;

    let disposed = false;
    void bridge
      .getState()
      .then((result) => {
        if (disposed) return;
        updateState({
          available: result.available,
          phase: result.available ? "idle" : "unavailable",
          shortcut: result.shortcut,
          error: result.available ? null : m(msg("Typeless is not available on this computer.")),
        });
      })
      .catch(() => {
        if (!disposed)
          updateState(errorState(stateRef.current, m(msg("Could not check Typeless."))));
      });

    return () => {
      disposed = true;
      if (stateRef.current.phase === "starting" || stateRef.current.phase === "recording") {
        void bridge.cancel().catch(() => undefined);
      }
    };
  }, [updateState]);

  const start = useStableCallback(async () => {
    const bridge = desktopTypelessVoiceBridge();
    if (
      !bridge ||
      stateRef.current.phase === "starting" ||
      stateRef.current.phase === "recording"
    ) {
      return;
    }

    const operation = ++operationRef.current;
    updateState({ ...stateRef.current, phase: "starting", error: null });
    try {
      const started = await bridge.start();
      if (operation !== operationRef.current) {
        if (started) await bridge.cancel().catch(() => undefined);
        return;
      }
      updateState(
        started
          ? { ...stateRef.current, phase: "recording", error: null }
          : errorState(stateRef.current, m(msg("Typeless could not start recording."))),
      );
    } catch {
      if (operation === operationRef.current) {
        updateState(errorState(stateRef.current, m(msg("Could not start Typeless recording."))));
      }
    }
  });

  const stop = useStableCallback(async () => {
    const bridge = desktopTypelessVoiceBridge();
    if (!bridge || stateRef.current.phase !== "recording") return;

    const operation = ++operationRef.current;
    updateState({ ...stateRef.current, phase: "stopping", error: null });
    try {
      const stopped = await bridge.stop();
      if (operation !== operationRef.current) return;
      updateState(
        stopped
          ? { ...stateRef.current, phase: "idle", error: null }
          : errorState(stateRef.current, m(msg("Typeless could not stop recording."))),
      );
    } catch {
      if (operation === operationRef.current) {
        updateState(errorState(stateRef.current, m(msg("Could not stop Typeless recording."))));
      }
    }
  });

  const cancel = useStableCallback(async () => {
    const bridge = desktopTypelessVoiceBridge();
    if (!bridge) return;

    ++operationRef.current;
    updateState({ ...stateRef.current, phase: "idle", error: null });
    await bridge.cancel().catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to Escape while Typeless owns the global shortcut
  useEffect(() => {
    if (state.phase !== "starting" && state.phase !== "recording" && state.phase !== "stopping") {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      void cancel();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [cancel, state.phase]);

  return { state, start, stop, cancel };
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
}: {
  readonly controller: TypelessVoiceController;
  readonly disabled?: boolean;
}) {
  const { state, start, stop } = controller;
  if (!state.available) return null;

  return (
    <ComposerSpeechControls
      state={typelessSpeechState(state)}
      shortcutLabel={state.shortcut}
      joined
      disabled={disabled}
      onStart={() => void start()}
      onStop={() => void stop()}
      onCancel={() => void controller.cancel()}
      onSkipPostProcessing={() => undefined}
    />
  );
}

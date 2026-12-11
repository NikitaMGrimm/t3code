import { LoaderCircleIcon, MicIcon, SquareIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopBridge } from "@t3tools/contracts";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

type TypelessVoiceBridge = NonNullable<DesktopBridge["typelessVoice"]>;

export type TypelessVoicePhase =
  | "unavailable"
  | "idle"
  | "starting"
  | "recording"
  | "stopping"
  | "error";

export type TypelessVoiceControlState = {
  readonly phase: TypelessVoicePhase;
  readonly shortcut: string | null;
  readonly error: string | null;
};

const INITIAL_STATE: TypelessVoiceControlState = {
  phase: "unavailable",
  shortcut: null,
  error: null,
};

function desktopTypelessVoiceBridge(): TypelessVoiceBridge | null {
  if (typeof window === "undefined") return null;
  return window.desktopBridge?.typelessVoice ?? null;
}

function phaseAfterFailure(message: string): TypelessVoiceControlState {
  return { phase: "error", shortcut: null, error: message };
}

export function useTypelessVoiceControl(): {
  readonly state: TypelessVoiceControlState;
  readonly start: () => Promise<void>;
  readonly stop: () => Promise<void>;
  readonly cancel: () => Promise<void>;
} {
  const [state, setState] = useState(INITIAL_STATE);
  const stateRef = useRef(state);
  const operationRef = useRef(0);

  const updateState = useCallback((next: TypelessVoiceControlState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  useEffect(() => {
    const bridge = desktopTypelessVoiceBridge();
    if (!bridge) return;

    let disposed = false;
    void bridge
      .getState()
      .then((result) => {
        if (disposed) return;
        updateState({
          phase: result.available ? "idle" : "unavailable",
          shortcut: result.shortcut,
          error: result.available ? null : "Typeless is not available on this computer.",
        });
      })
      .catch(() => {
        if (!disposed) updateState(phaseAfterFailure("Could not check Typeless."));
      });

    return () => {
      disposed = true;
      if (stateRef.current.phase === "starting" || stateRef.current.phase === "recording") {
        void bridge.cancel().catch(() => undefined);
      }
    };
  }, [updateState]);

  const start = useCallback(async () => {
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
          : phaseAfterFailure("Typeless could not start recording."),
      );
    } catch {
      if (operation === operationRef.current) {
        updateState(phaseAfterFailure("Could not start Typeless recording."));
      }
    }
  }, [updateState]);

  const stop = useCallback(async () => {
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
          : phaseAfterFailure("Typeless could not stop recording."),
      );
    } catch {
      if (operation === operationRef.current) {
        updateState(phaseAfterFailure("Could not stop Typeless recording."));
      }
    }
  }, [updateState]);

  const cancel = useCallback(async () => {
    const bridge = desktopTypelessVoiceBridge();
    if (!bridge) return;

    ++operationRef.current;
    updateState({ ...stateRef.current, phase: "idle", error: null });
    await bridge.cancel().catch(() => undefined);
  }, [updateState]);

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

function controlLabel(state: TypelessVoiceControlState): string {
  switch (state.phase) {
    case "starting":
      return "Starting Typeless dictation";
    case "recording":
      return "Stop Typeless dictation";
    case "stopping":
      return "Finishing Typeless dictation";
    case "error":
      return state.error ?? "Typeless dictation unavailable";
    case "unavailable":
      return state.error ?? "Typeless dictation unavailable";
    case "idle":
      return "Start Typeless dictation";
  }
}

export function TypelessVoiceControl({
  preserveComposerFocusOnPointerDown = false,
}: {
  readonly preserveComposerFocusOnPointerDown?: boolean;
}) {
  const { state, start, stop } = useTypelessVoiceControl();
  if (state.phase === "unavailable" && state.shortcut === null) return null;

  const isRecording = state.phase === "recording";
  const isBusy = state.phase === "starting" || state.phase === "stopping";
  const label = controlLabel(state);
  const onClick = isRecording ? stop : start;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant={isRecording ? "ghost-destructive" : isBusy ? "ghost-muted" : "ghost"}
            size="icon-sm"
            aria-label={label}
            aria-pressed={isRecording}
            disabled={isBusy || state.phase === "unavailable"}
            onPointerDown={
              preserveComposerFocusOnPointerDown ? (event) => event.preventDefault() : undefined
            }
            onClick={() => void onClick()}
          />
        }
      >
        {isBusy ? (
          <LoaderCircleIcon className="animate-spin" aria-hidden="true" />
        ) : isRecording ? (
          <SquareIcon aria-hidden="true" />
        ) : (
          <MicIcon aria-hidden="true" />
        )}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

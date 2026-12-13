import type { TypelessVoiceActivity } from "@t3tools/contracts";

/** Typeless's floating bar: 1x1 while idle, a 750x500 panel while it records, transcribes, or shows a toast. */
export type TypelessOverlay = "missing" | "collapsed" | "expanded" | "unknown";

type Phase = Exclude<TypelessVoiceActivity["phase"], "idle">;
type EndReason = NonNullable<TypelessVoiceActivity["ended"]>["reason"];

interface Session {
  readonly id: number;
  readonly origin: "app" | "external";
  readonly phase: Phase;
  readonly since: number;
}

export interface TypelessVoiceMachine {
  readonly session: Session | null;
  /**
   * The panel is up but not ours to show: dictation into another app, or the toast Typeless keeps
   * on screen for about five seconds after a discard.
   */
  readonly ignored: "foreign" | "dismissed" | null;
  readonly overlay: TypelessOverlay;
  readonly appFocusedAt: number | null;
  readonly shortcutDown: boolean;
  readonly escapeDown: boolean;
  readonly nextId: number;
  readonly ended: TypelessVoiceActivity["ended"];
}

export type TypelessVoiceInput =
  | {
      readonly type: "sample";
      readonly now: number;
      readonly overlay: Exclude<TypelessOverlay, "unknown">;
      readonly appFocused: boolean;
      /** Every key of the dictation shortcut is down, excluding T3 Code's own taps. */
      readonly shortcutDown: boolean;
      readonly escapeDown: boolean;
    }
  /** Sampling stopped, so the next sample can't tell a fresh start from one already running. */
  | { readonly type: "pause" }
  | { readonly type: "start"; readonly now: number }
  | { readonly type: "stop" }
  | { readonly type: "cancel"; readonly heardEscape: boolean };

export type TypelessVoiceEffect = "tap-shortcut" | "tap-escape" | null;

// The panel normally appears ~80 ms after the tap; a cold Typeless can take longer.
export const TYPELESS_START_TIMEOUT_MS = 2_500;
// A shortcut press can blur T3 Code for a moment before the panel shows.
export const TYPELESS_FOCUS_GRACE_MS = 500;

export const initialTypelessVoiceMachine: TypelessVoiceMachine = {
  session: null,
  ignored: null,
  overlay: "unknown",
  appFocusedAt: null,
  shortcutDown: true,
  escapeDown: true,
  nextId: 1,
  ended: null,
};

function end(machine: TypelessVoiceMachine, reason: EndReason): TypelessVoiceMachine {
  if (!machine.session) return machine;
  return { ...machine, session: null, ended: { sessionId: machine.session.id, reason } };
}

function sample(
  machine: TypelessVoiceMachine,
  input: Extract<TypelessVoiceInput, { type: "sample" }>,
): TypelessVoiceMachine {
  const appFocusedAt = input.appFocused ? input.now : machine.appFocusedAt;
  const pressedShortcut = input.shortcutDown && !machine.shortcutDown;
  const pressedEscape = input.escapeDown && !machine.escapeDown;
  let next: TypelessVoiceMachine = {
    ...machine,
    overlay: input.overlay,
    appFocusedAt,
    shortcutDown: input.shortcutDown,
    escapeDown: input.escapeDown,
  };
  const { session } = next;

  if (input.overlay !== "expanded") {
    next = { ...next, ignored: null };
    if (!session) return next;
    if (session.phase === "starting" && input.overlay === "collapsed") {
      return input.now - session.since >= TYPELESS_START_TIMEOUT_MS
        ? end(next, "no-response")
        : next;
    }
    return end(next, input.overlay === "missing" ? "closed" : "finished");
  }

  if (session) {
    if (pressedEscape) {
      return { ...end(next, "cancelled"), ignored: "dismissed" };
    }
    if (session.phase === "starting") {
      return { ...next, session: { ...session, phase: "recording" } };
    }
    if (session.phase === "recording" && pressedShortcut) {
      return { ...next, session: { ...session, phase: "finishing" } };
    }
    return next;
  }

  if (next.ignored) return next;
  const focused = appFocusedAt !== null && input.now - appFocusedAt <= TYPELESS_FOCUS_GRACE_MS;
  if (machine.overlay !== "collapsed" || !focused) return { ...next, ignored: "foreign" };
  return {
    ...next,
    session: { id: next.nextId, origin: "external", phase: "recording", since: input.now },
    nextId: next.nextId + 1,
  };
}

export function stepTypelessVoice(
  machine: TypelessVoiceMachine,
  input: TypelessVoiceInput,
): { readonly machine: TypelessVoiceMachine; readonly effect: TypelessVoiceEffect } {
  switch (input.type) {
    case "sample":
      return { machine: sample(machine, input), effect: null };
    case "pause":
      return {
        machine: { ...machine, overlay: "unknown", shortcutDown: true, escapeDown: true },
        effect: null,
      };
    case "start": {
      if (machine.session) return { machine, effect: null };
      // Tapping now would finish the dictation already running, so join it instead.
      if (machine.ignored === "foreign" && machine.overlay === "expanded") {
        return {
          machine: {
            ...machine,
            ignored: null,
            session: {
              id: machine.nextId,
              origin: "external",
              phase: "recording",
              since: input.now,
            },
            nextId: machine.nextId + 1,
          },
          effect: null,
        };
      }
      return {
        machine: {
          ...machine,
          ignored: null,
          session: { id: machine.nextId, origin: "app", phase: "starting", since: input.now },
          nextId: machine.nextId + 1,
        },
        effect: "tap-shortcut",
      };
    }
    case "stop": {
      const { session } = machine;
      if (!session || session.phase === "finishing") return { machine, effect: null };
      if (session.phase === "starting" && machine.overlay !== "expanded") {
        return { machine: { ...end(machine, "cancelled"), ignored: "dismissed" }, effect: null };
      }
      return {
        machine: { ...machine, session: { ...session, phase: "finishing" } },
        effect: "tap-shortcut",
      };
    }
    case "cancel": {
      const { session } = machine;
      if (!session || session.phase === "finishing") return { machine, effect: null };
      return {
        machine: { ...end(machine, "cancelled"), ignored: "dismissed" },
        effect: input.heardEscape ? null : "tap-escape",
      };
    }
  }
}

export function typelessVoiceActivity(machine: TypelessVoiceMachine): TypelessVoiceActivity {
  const { session } = machine;
  return {
    phase: session?.phase ?? "idle",
    sessionId: session?.id ?? null,
    origin: session?.origin ?? null,
    ended: machine.ended,
  };
}

/** Whether samples still matter even while T3 Code is in the background. */
export function typelessVoiceBusy(machine: TypelessVoiceMachine): boolean {
  return machine.session !== null || machine.ignored !== null || machine.overlay === "expanded";
}

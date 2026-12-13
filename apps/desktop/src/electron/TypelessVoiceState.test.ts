import { assert, describe, it } from "@effect/vitest";

import {
  initialTypelessVoiceMachine,
  stepTypelessVoice,
  TYPELESS_START_TIMEOUT_MS,
  typelessVoiceActivity,
  typelessVoiceBusy,
  type TypelessVoiceInput,
  type TypelessVoiceMachine,
} from "./TypelessVoiceState.ts";

type Sample = Extract<TypelessVoiceInput, { type: "sample" }>;

function sample(
  now: number,
  overlay: Sample["overlay"],
  extra: Partial<Omit<Sample, "type" | "now" | "overlay">> = {},
): Sample {
  return {
    type: "sample",
    now,
    overlay,
    appFocused: true,
    shortcutDown: false,
    escapeDown: false,
    ...extra,
  };
}

function run(inputs: readonly TypelessVoiceInput[], from = initialTypelessVoiceMachine) {
  let machine: TypelessVoiceMachine = from;
  const effects: string[] = [];
  for (const input of inputs) {
    const step = stepTypelessVoice(machine, input);
    machine = step.machine;
    if (step.effect) effects.push(step.effect);
  }
  return { machine, effects, activity: typelessVoiceActivity(machine) };
}

const idle = run([sample(0, "collapsed")]).machine;

describe("Typeless voice state", () => {
  it("follows a dictation T3 Code starts until Typeless pastes", () => {
    const started = run([{ type: "start", now: 10 }], idle);
    assert.deepEqual(started.effects, ["tap-shortcut"]);
    assert.equal(started.activity.phase, "starting");
    assert.equal(started.activity.origin, "app");

    const recording = run([sample(90, "expanded")], started.machine);
    assert.equal(recording.activity.phase, "recording");

    const stopped = run([{ type: "stop" }], recording.machine);
    assert.deepEqual(stopped.effects, ["tap-shortcut"]);
    assert.equal(stopped.activity.phase, "finishing");

    const done = run([sample(400, "expanded"), sample(900, "collapsed")], stopped.machine);
    assert.equal(done.activity.phase, "idle");
    assert.deepEqual(done.activity.ended, { sessionId: 1, reason: "finished" });
  });

  it("sees the user's shortcut tap finish a dictation T3 Code started", () => {
    const { machine, activity } = run(
      [
        { type: "start", now: 0 },
        sample(80, "expanded"),
        sample(3_000, "expanded", { shortcutDown: true }),
      ],
      idle,
    );
    assert.equal(activity.phase, "finishing");

    // A tap after Typeless already stopped would start a new dictation, so Stop sends nothing.
    assert.deepEqual(run([{ type: "stop" }], machine).effects, []);
    assert.equal(run([sample(3_900, "collapsed")], machine).activity.phase, "idle");
  });

  it("drops to idle at once when Escape discards, ignoring Typeless's lingering toast", () => {
    const cancelled = run(
      [
        { type: "start", now: 0 },
        sample(80, "expanded"),
        sample(3_000, "expanded", { escapeDown: true }),
      ],
      idle,
    );
    assert.equal(cancelled.activity.phase, "idle");
    assert.deepEqual(cancelled.activity.ended, { sessionId: 1, reason: "cancelled" });

    // The "transcript cancelled" toast keeps the panel up for ~5 s; that is not a new dictation.
    const toast = run([sample(3_050, "expanded"), sample(8_000, "expanded")], cancelled.machine);
    assert.equal(toast.activity.phase, "idle");

    const after = run([sample(8_200, "collapsed"), sample(9_000, "expanded")], toast.machine);
    assert.equal(after.activity.phase, "recording");
    assert.equal(after.activity.origin, "external");
  });

  it("only reacts to a fresh press, not to keys still held from the press that started it", () => {
    const { activity } = run(
      [
        sample(0, "collapsed", { shortcutDown: true }),
        sample(50, "expanded", { shortcutDown: true }),
        sample(100, "expanded", { shortcutDown: true }),
        sample(150, "expanded"),
      ],
      idle,
    );
    assert.equal(activity.phase, "recording");
    assert.equal(activity.origin, "external");
  });

  it("adopts a dictation started by shortcut while T3 Code is focused", () => {
    const { activity } = run([sample(100, "expanded")], idle);
    assert.equal(activity.phase, "recording");
    assert.equal(activity.origin, "external");
  });

  it("adopts when the shortcut briefly blurred T3 Code", () => {
    const { activity } = run(
      [sample(0, "collapsed"), sample(150, "expanded", { appFocused: false })],
      idle,
    );
    assert.equal(activity.phase, "recording");
  });

  it("ignores dictation into another app until Typeless's panel closes", () => {
    const foreign = run(
      [
        sample(0, "collapsed", { appFocused: false }),
        sample(2_000, "expanded", { appFocused: false }),
        sample(2_500, "expanded", { appFocused: true }),
      ],
      idle,
    );
    assert.equal(foreign.activity.phase, "idle");
    assert.isTrue(typelessVoiceBusy(foreign.machine));

    const after = run([sample(4_000, "collapsed")], foreign.machine);
    assert.isFalse(typelessVoiceBusy(after.machine));
  });

  it("treats a panel already open when sampling resumes as not ours", () => {
    const resumed = run([{ type: "pause" }, sample(5_000, "expanded")], idle);
    assert.equal(resumed.activity.phase, "idle");
  });

  it("joins a running dictation instead of tapping it off when Start is pressed", () => {
    const foreign = run(
      [
        sample(0, "collapsed", { appFocused: false }),
        sample(2_000, "expanded", { appFocused: false }),
      ],
      idle,
    );
    const joined = run([{ type: "start", now: 2_100 }], foreign.machine);
    assert.deepEqual(joined.effects, []);
    assert.equal(joined.activity.phase, "recording");

    const again = run([{ type: "start", now: 2_200 }], joined.machine);
    assert.deepEqual(again.effects, []);
    assert.equal(again.activity.sessionId, joined.activity.sessionId);
  });

  it("gives up when Typeless never shows its panel", () => {
    const started = run([{ type: "start", now: 0 }, sample(200, "collapsed")], idle);
    assert.equal(started.activity.phase, "starting");

    const { activity } = run([sample(TYPELESS_START_TIMEOUT_MS, "collapsed")], started.machine);
    assert.equal(activity.phase, "idle");
    assert.equal(activity.ended?.reason, "no-response");
  });

  it("ends the session when Typeless quits", () => {
    const { activity } = run(
      [{ type: "start", now: 0 }, sample(80, "expanded"), sample(500, "missing")],
      idle,
    );
    assert.equal(activity.ended?.reason, "closed");
  });

  it("cancels with Escape unless Typeless already heard one", () => {
    const recording = run([{ type: "start", now: 0 }, sample(80, "expanded")], idle).machine;
    assert.deepEqual(run([{ type: "cancel", heardEscape: false }], recording).effects, [
      "tap-escape",
    ]);
    const heard = run([{ type: "cancel", heardEscape: true }], recording);
    assert.deepEqual(heard.effects, []);
    assert.equal(heard.activity.ended?.reason, "cancelled");
    assert.deepEqual(run([{ type: "cancel", heardEscape: false }], idle).effects, []);
  });

  it("does nothing for Stop or Cancel with no dictation", () => {
    assert.deepEqual(
      run([{ type: "stop" }, { type: "cancel", heardEscape: false }], idle).effects,
      [],
    );
  });
});

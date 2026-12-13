import { afterEach, expect, it, vi } from "vite-plus/test";

import {
  claimTypelessSession,
  currentTypelessVoiceSnapshot,
  registerTypelessComposer,
  resetTypelessVoiceForTests,
  subscribeTypelessVoice,
  type TypelessActivity,
} from "./typelessVoice";

const IDLE: TypelessActivity = { phase: "idle", sessionId: null, origin: null, ended: null };

function follow() {
  let push: (activity: TypelessActivity) => void = () => undefined;
  const stopFollowing = vi.fn();
  vi.stubGlobal("window", {
    desktopBridge: {
      typelessVoice: {
        getActivity: () => new Promise<TypelessActivity>(() => undefined),
        onActivity: (listener: (activity: TypelessActivity) => void) => {
          push = listener;
          return stopFollowing;
        },
      },
    },
  });
  const unsubscribe = subscribeTypelessVoice(() => undefined);
  return { push: (activity: TypelessActivity) => push(activity), unsubscribe, stopFollowing };
}

afterEach(() => {
  resetTypelessVoiceForTests();
  vi.unstubAllGlobals();
});

it("gives dictation started by Typeless's shortcut to the focused composer", () => {
  const { push } = follow();
  registerTypelessComposer("focused", () => true);
  registerTypelessComposer("newer", () => false);

  push({ phase: "recording", sessionId: 1, origin: "external", ended: null });
  expect(currentTypelessVoiceSnapshot().owner).toBe("focused");
});

it("falls back to the most recently shown composer when none has focus", () => {
  const { push } = follow();
  registerTypelessComposer("older", () => false);
  registerTypelessComposer("newer", () => false);

  push({ phase: "recording", sessionId: 1, origin: "external", ended: null });
  expect(currentTypelessVoiceSnapshot().owner).toBe("newer");
});

it("keeps a started dictation with its composer whether the claim or the push comes first", () => {
  const { push } = follow();
  registerTypelessComposer("other", () => true);
  registerTypelessComposer("starter", () => false);

  claimTypelessSession(1, "starter");
  push({ phase: "starting", sessionId: 1, origin: "app", ended: null });
  expect(currentTypelessVoiceSnapshot().owner).toBe("starter");

  push({ phase: "starting", sessionId: 2, origin: "app", ended: null });
  expect(currentTypelessVoiceSnapshot().owner).toBe("other");
  claimTypelessSession(2, "starter");
  expect(currentTypelessVoiceSnapshot().owner).toBe("starter");
});

it("remembers which composer a dictation ended for", () => {
  const { push } = follow();
  registerTypelessComposer("starter", () => true);

  push({ phase: "starting", sessionId: 1, origin: "app", ended: null });
  push({ ...IDLE, ended: { sessionId: 1, reason: "no-response" } });
  expect(currentTypelessVoiceSnapshot()).toMatchObject({ owner: null, endedOwner: "starter" });
});

it("stops following and resets when the last listener leaves", () => {
  const { push, unsubscribe, stopFollowing } = follow();
  push({ phase: "recording", sessionId: 1, origin: "external", ended: null });

  unsubscribe();
  expect(stopFollowing).toHaveBeenCalledOnce();
  expect(currentTypelessVoiceSnapshot().activity).toEqual(IDLE);
});

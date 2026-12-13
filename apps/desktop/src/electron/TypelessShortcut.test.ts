import { assert, describe, it } from "@effect/vitest";

import { tapKeys, typelessShortcutKeys } from "./TypelessShortcut.ts";

function keyboard(failOn?: { readonly key: number; readonly keyUp: boolean }) {
  const events: string[] = [];
  return {
    events,
    api: {
      sendKeyboardInput: (key: number, keyUp: boolean) => {
        events.push(`${keyUp ? "up" : "down"}:${key.toString(16)}`);
        return !(failOn?.key === key && failOn.keyUp === keyUp);
      },
    },
    wait: async () => {
      events.push("wait");
    },
  };
}

describe("Typeless shortcut keys", () => {
  it.each([
    ["LeftCtrl+LeftWin", [0xa2, 0x5b]],
    ["LeftWin+LeftCtrl", [0xa2, 0x5b]],
    ["RightAlt+Space", [0xa5, 0x20]],
    ["LeftCtrl+RightShift+V", [0xa2, 0xa1, 0x56]],
    ["F13", [0x7c]],
  ] as const)("maps %s", (shortcut, keys) => {
    assert.deepEqual(typelessShortcutKeys(shortcut), keys);
  });

  it("rejects a shortcut with a key it can't press", () => {
    assert.isNull(typelessShortcutKeys("Fn+Space"));
  });
});

describe("Typeless shortcut tap", () => {
  it("presses in order, holds, and releases in reverse", async () => {
    const { api, events, wait } = keyboard();

    assert.isTrue(await tapKeys(api, [0xa2, 0x5b], wait));
    assert.deepEqual(events, ["down:a2", "down:5b", "wait", "up:5b", "up:a2"]);
  });

  it("releases the keys already down when a press fails", async () => {
    const { api, events, wait } = keyboard({ key: 0x5b, keyUp: false });

    assert.isFalse(await tapKeys(api, [0xa2, 0x5b], wait));
    assert.deepEqual(events, ["down:a2", "down:5b", "up:a2"]);
  });
});

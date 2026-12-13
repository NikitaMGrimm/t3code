import { assert, describe, it } from "@effect/vitest";
import { vi } from "vite-plus/test";

import {
  activateWindowsForegroundWithApi,
  createKeyboardInput,
  type WindowsForegroundApi,
} from "./WindowsForeground.ts";

function nativeHandle(value: bigint, bytes = 8): Buffer {
  const handle = Buffer.alloc(bytes);
  if (bytes === 8) handle.writeBigUInt64LE(value);
  else handle.writeUInt32LE(Number(value));
  return handle;
}

function makeApi(input: {
  readonly foregroundWindow?: bigint;
  readonly currentThreadId?: number;
  readonly foregroundThreadId?: number;
  readonly attached?: boolean;
  readonly activated?: boolean;
}) {
  return {
    getCurrentThreadId: vi.fn(() => input.currentThreadId ?? 10),
    getForegroundWindow: vi.fn(() => input.foregroundWindow ?? 99n),
    getWindowClassName: vi.fn(() => "Chrome_WidgetWin_1"),
    getWindowThreadId: vi.fn(() => input.foregroundThreadId ?? 20),
    getWindowThreadAndProcessId: vi.fn(() => ({
      threadId: input.foregroundThreadId ?? 20,
      processId: 500,
    })),
    getWindowText: vi.fn(() => ""),
    getWindowRect: vi.fn(() => undefined),
    getProcessImagePath: vi.fn(() => ""),
    isKeyDown: vi.fn(() => false),
    attachThreadInput: vi.fn((_source, _target, attach) =>
      attach ? (input.attached ?? true) : true,
    ),
    setForegroundWindow: vi.fn(() => input.activated ?? true),
    sendKeyboardInput: vi.fn(() => true),
    findTopLevelWindow: vi.fn(() => 0n),
    isWindow: vi.fn(() => true),
    isWindowVisible: vi.fn(() => true),
    getWindowExStyle: vi.fn(() => 0),
  } satisfies WindowsForegroundApi;
}

describe("Windows keyboard input", () => {
  it("builds a key-down INPUT record", () => {
    const input = createKeyboardInput(0xa2, false);

    assert.equal(input.length, 40);
    assert.equal(input.readUInt32LE(0), 1);
    assert.equal(input.readUInt16LE(8), 0xa2);
    assert.equal(input.readUInt32LE(12), 0);
  });

  it("marks key-up INPUT records", () => {
    const input = createKeyboardInput(0xa2, true, 0x1d);

    assert.equal(input.readUInt16LE(8), 0xa2);
    assert.equal(input.readUInt16LE(10), 0x1d);
    assert.equal(input.readUInt32LE(12), 0x0002);
  });

  it.each([0x5b, 0x5c, 0xa3, 0xa5, 0x25])("marks virtual key %i as extended", (virtualKey) => {
    assert.equal(createKeyboardInput(virtualKey, false).readUInt32LE(12), 0x0001);
    assert.equal(createKeyboardInput(virtualKey, true).readUInt32LE(12), 0x0003);
  });
});

describe("Windows foreground activation", () => {
  it.each([8])("activates a %i-byte native window handle", (bytes) => {
    const api = makeApi({});
    const handle = nativeHandle(41n, bytes);

    assert.isTrue(activateWindowsForegroundWithApi(handle, api));

    assert.deepEqual(api.attachThreadInput.mock.calls, [
      [10, 20, true],
      [10, 20, false],
    ]);
    assert.deepEqual(api.setForegroundWindow.mock.calls, [[41n]]);
  });
});

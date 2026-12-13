import { assert, describe, it } from "@effect/vitest";

import {
  isTypelessImagePath,
  makeTypelessOverlayProbe,
  type TypelessOverlayApi,
} from "./TypelessOverlay.ts";

const PANEL_EX_STYLE = 0x0828_0028;
const TYPELESS = "C:\\Users\\me\\AppData\\Local\\Programs\\Typeless\\Typeless.exe";

type FakeWindow = {
  exStyle: number;
  processId: number;
  width: number;
  height: number;
  visible?: boolean;
};

function fakeDesktop(windows: Map<bigint, FakeWindow>, images: Map<number, string>) {
  let scans = 0;
  const api: TypelessOverlayApi = {
    findTopLevelWindow: (after) => {
      const handles = [...windows.keys()];
      if (after === 0n) scans++;
      const index = after === 0n ? 0 : handles.indexOf(after) + 1;
      return handles[index] ?? 0n;
    },
    isWindow: (handle) => windows.has(handle),
    isWindowVisible: (handle) => windows.get(handle)?.visible ?? true,
    getWindowExStyle: (handle) => windows.get(handle)?.exStyle ?? 0,
    getWindowRect: (handle) => {
      const window = windows.get(handle);
      return window ? { x: 0, y: 0, width: window.width, height: window.height } : undefined;
    },
    getWindowThreadAndProcessId: (handle) => ({
      threadId: 1,
      processId: windows.get(handle)?.processId ?? 0,
    }),
    getProcessImagePath: (processId) => images.get(processId) ?? "",
  };
  return { api, scans: () => scans };
}

describe("Typeless overlay probe", () => {
  it("recognizes Typeless.exe by image path", () => {
    assert.isTrue(isTypelessImagePath(TYPELESS));
    assert.isTrue(isTypelessImagePath("typeless.exe"));
    assert.isFalse(isTypelessImagePath("C:\\Apps\\NotTypeless.exe"));
    assert.isFalse(isTypelessImagePath("C:\\Typeless\\Electron.exe"));
  });

  it("finds Typeless's panel among other Chromium windows and reads its size", () => {
    const windows = new Map<bigint, FakeWindow>([
      [1n, { exStyle: PANEL_EX_STYLE, processId: 50, width: 900, height: 600 }],
      [2n, { exStyle: 0x100, processId: 60, width: 1100, height: 700 }],
      [3n, { exStyle: PANEL_EX_STYLE, processId: 60, width: 36, height: 47 }],
    ]);
    const images = new Map([
      [50, "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe"],
      [60, TYPELESS],
    ]);
    const { api } = fakeDesktop(windows, images);
    const probe = makeTypelessOverlayProbe(api, () => 0);

    assert.equal(probe.sample(), "collapsed");
    windows.set(3n, { ...windows.get(3n)!, width: 938, height: 625 });
    assert.equal(probe.sample(), "expanded");
    windows.set(3n, { ...windows.get(3n)!, visible: false });
    assert.equal(probe.sample(), "collapsed");
  });

  it("reports missing without rescanning on every sample, and finds a restarted Typeless", () => {
    const windows = new Map<bigint, FakeWindow>();
    const images = new Map([[70, TYPELESS]]);
    const { api, scans } = fakeDesktop(windows, images);
    let now = 0;
    const probe = makeTypelessOverlayProbe(api, () => now);

    assert.equal(probe.sample(), "missing");
    now = 500;
    assert.equal(probe.sample(), "missing");
    assert.equal(scans(), 1);

    windows.set(9n, { exStyle: PANEL_EX_STYLE, processId: 70, width: 750, height: 500 });
    now = 2_500;
    assert.equal(probe.sample(), "expanded");

    // Typeless restarts: the old window goes away and a new one appears under a new handle.
    windows.delete(9n);
    windows.set(10n, { exStyle: PANEL_EX_STYLE, processId: 71, width: 36, height: 47 });
    images.set(71, TYPELESS);
    now = 6_000;
    assert.equal(probe.sample(), "collapsed");
  });
});

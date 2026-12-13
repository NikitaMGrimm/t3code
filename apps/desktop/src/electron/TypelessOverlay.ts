import type { TypelessOverlay } from "./TypelessVoiceState.ts";
import type { WindowsForegroundApi } from "./WindowsForeground.ts";

export type TypelessOverlayApi = Pick<
  WindowsForegroundApi,
  | "findTopLevelWindow"
  | "isWindow"
  | "isWindowVisible"
  | "getWindowExStyle"
  | "getWindowRect"
  | "getWindowThreadAndProcessId"
  | "getProcessImagePath"
>;

const OVERLAY_CLASS = "Chrome_WidgetWin_1";
// Typeless's panel windows: topmost, no-activate, transparent (no redirection bitmap).
const OVERLAY_EX_STYLE = 0x0000_0008 | 0x0800_0000 | 0x0020_0000;
// Collapsed is 1x1 DIP, which Windows grows to its minimum (about 36x47 px); expanded is 750x500 DIP.
const EXPANDED_MIN_PX = 200;
const RESCAN_INTERVAL_MS = 2_000;
const MAX_SCANNED_WINDOWS = 1_024;

export function isTypelessImagePath(path: string): boolean {
  return /(?:^|[\\/])typeless\.exe$/i.test(path);
}

/**
 * Finds Typeless's floating panels by process and window style rather than by title, which
 * Typeless translates, and samples whether any of them is expanded.
 */
export function makeTypelessOverlayProbe(
  api: TypelessOverlayApi,
  now: () => number = Date.now,
): { readonly sample: () => Exclude<TypelessOverlay, "unknown"> } {
  let panels: { readonly handle: bigint; readonly processId: number }[] = [];
  let lastScanAt = Number.NEGATIVE_INFINITY;
  const typelessProcesses = new Map<number, boolean>();

  const isTypelessProcess = (processId: number) => {
    let known = typelessProcesses.get(processId);
    if (known === undefined) {
      known = isTypelessImagePath(api.getProcessImagePath(processId));
      if (typelessProcesses.size > 256) typelessProcesses.clear();
      typelessProcesses.set(processId, known);
    }
    return known;
  };

  const scan = () => {
    lastScanAt = now();
    panels = [];
    let handle = 0n;
    for (let index = 0; index < MAX_SCANNED_WINDOWS; index++) {
      handle = api.findTopLevelWindow(handle, OVERLAY_CLASS);
      if (handle === 0n) break;
      if ((api.getWindowExStyle(handle) & OVERLAY_EX_STYLE) !== OVERLAY_EX_STYLE) continue;
      const { processId } = api.getWindowThreadAndProcessId(handle);
      if (processId !== 0 && isTypelessProcess(processId)) panels.push({ handle, processId });
    }
  };

  const alive = () =>
    panels.length > 0 &&
    panels.every(
      ({ handle, processId }) =>
        api.isWindow(handle) && api.getWindowThreadAndProcessId(handle).processId === processId,
    );

  return {
    sample: () => {
      if (!alive()) {
        // Process ids are reused, so a restarted Typeless is checked again.
        if (panels.length > 0) typelessProcesses.clear();
        if (now() - lastScanAt < RESCAN_INTERVAL_MS) {
          panels = [];
          return "missing";
        }
        scan();
        if (panels.length === 0) return "missing";
      }
      return panels.some(({ handle }) => {
        if (!api.isWindowVisible(handle)) return false;
        const rect = api.getWindowRect(handle);
        return (
          rect !== undefined && rect.width >= EXPANDED_MIN_PX && rect.height >= EXPANDED_MIN_PX
        );
      })
        ? "expanded"
        : "collapsed";
    },
  };
}

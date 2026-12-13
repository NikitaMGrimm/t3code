// oxlint-disable effecttsgo/node-builtin-import -- This desktop-only adapter reads the installed Typeless settings file.
// oxlint-disable effecttsgo/global-timers, effecttsgo/global-date -- Shortcut taps and the Typeless watcher run on plain timers beside IPC promises.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";
import type { TypelessVoiceActivity } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { TYPELESS_VOICE_ACTIVITY_CHANNEL } from "../ipc/channels.ts";
import { makeTypelessOverlayProbe } from "./TypelessOverlay.ts";
import { tapKeys, typelessShortcutKeys, VK_ESCAPE } from "./TypelessShortcut.ts";
import {
  initialTypelessVoiceMachine,
  stepTypelessVoice,
  typelessVoiceActivity,
  typelessVoiceBusy,
  type TypelessVoiceInput,
} from "./TypelessVoiceState.ts";
import { loadWindowsForegroundApi, type WindowsForegroundApi } from "./WindowsForeground.ts";

const DEFAULT_SHORTCUT = "LeftCtrl+LeftWin";
// Polling runs only while a T3 Code window is focused or Typeless is busy: about 7 cheap reads a second.
const IDLE_POLL_MS = 150;
// Fast enough to see a ~100 ms shortcut or Escape tap through GetAsyncKeyState.
const BUSY_POLL_MS = 50;
const BLUR_GRACE_MS = 1_000;
// Keys T3 Code pressed itself stay "held" this long, so its own taps never read as the user's.
const OWN_TAP_SETTLE_MS = 150;

export type TypelessVoiceState = {
  /** Typeless's settings file exists on this Windows account. */
  readonly installed: boolean;
  /** Installed, and its dictation shortcut is one T3 Code can press. */
  readonly available: boolean;
  readonly shortcut: string | null;
};

let machine = initialTypelessVoiceMachine;
let published = typelessVoiceActivity(machine);
let shortcutKeys: readonly number[] | null = null;
let windowsApi: WindowsForegroundApi | null = null;
let overlayProbe: ReturnType<typeof makeTypelessOverlayProbe> | null = null;
let watcherBroken = false;
let timer: ReturnType<typeof setTimeout> | null = null;
let ticking = false;
let keepPollingUntil = 0;
let ownKeysUntil = 0;
let focusListenersInstalled = false;
let queue: Promise<unknown> = Promise.resolve();
const watchers = new Map<number, Electron.WebContents>();
const trackedWebContents = new WeakSet<Electron.WebContents>();

function readShortcut(): string | null {
  if (HostProcess.Platform.defaultValue() !== "win32") return null;

  try {
    const settingsPath = NodePath.join(
      Electron.app.getPath("appData"),
      "Typeless.exe",
      "app-settings.json",
    );
    const settings = JSON.parse(NodeFS.readFileSync(settingsPath, "utf8")) as {
      featureShortcutBindings?: { dictationMode?: unknown };
    };
    const configured = settings.featureShortcutBindings?.dictationMode;
    if (Array.isArray(configured) && typeof configured[0] === "string") {
      return configured[0];
    }
  } catch {
    // The settings file is the installation signal. Without it, the renderer
    // should hide the control instead of claiming a shortcut will work.
    return null;
  }

  return DEFAULT_SHORTCUT;
}

function dictationKeys(): readonly number[] | null {
  const shortcut = readShortcut();
  shortcutKeys = shortcut === null ? null : typelessShortcutKeys(shortcut);
  return shortcutKeys;
}

export function getTypelessVoiceState(): TypelessVoiceState {
  const shortcut = readShortcut();
  shortcutKeys = shortcut === null ? null : typelessShortcutKeys(shortcut);
  return { installed: shortcut !== null, available: shortcutKeys !== null, shortcut };
}

function sameActivity(left: TypelessVoiceActivity, right: TypelessVoiceActivity): boolean {
  return (
    left.phase === right.phase &&
    left.sessionId === right.sessionId &&
    left.origin === right.origin &&
    left.ended?.sessionId === right.ended?.sessionId &&
    left.ended?.reason === right.ended?.reason
  );
}

function dispatch(input: TypelessVoiceInput) {
  const step = stepTypelessVoice(machine, input);
  machine = step.machine;
  const next = typelessVoiceActivity(machine);
  if (!sameActivity(next, published)) {
    published = next;
    for (const webContents of watchers.values()) {
      if (!webContents.isDestroyed()) webContents.send(TYPELESS_VOICE_ACTIVITY_CHANNEL, next);
    }
  }
  return step.effect;
}

function schedule() {
  if (ticking) return;
  if (timer !== null) clearTimeout(timer);
  timer = null;
  const busy = typelessVoiceBusy(machine);
  const wanted =
    !watcherBroken &&
    watchers.size > 0 &&
    (busy || Electron.BrowserWindow.getFocusedWindow() !== null || Date.now() < keepPollingUntil);
  if (!wanted) {
    if (machine.overlay !== "unknown") dispatch({ type: "pause" });
    return;
  }
  timer = setTimeout(() => void tick(), busy ? BUSY_POLL_MS : IDLE_POLL_MS);
}

async function tick() {
  timer = null;
  ticking = true;
  try {
    windowsApi ??= await loadWindowsForegroundApi();
    const api = windowsApi;
    overlayProbe ??= makeTypelessOverlayProbe(api);
    const now = Date.now();
    const ownKeys = now < ownKeysUntil;
    const keys = shortcutKeys;
    dispatch({
      type: "sample",
      now,
      overlay: overlayProbe.sample(),
      appFocused: Electron.BrowserWindow.getFocusedWindow() !== null,
      shortcutDown: ownKeys || (keys !== null && keys.every((key) => api.isKeyDown(key))),
      escapeDown: ownKeys || api.isKeyDown(VK_ESCAPE),
    });
  } catch {
    // Without user32 there is nothing to watch; the explicit taps still work.
    watcherBroken = true;
  } finally {
    ticking = false;
  }
  schedule();
}

function installFocusListeners() {
  if (focusListenersInstalled) return;
  focusListenersInstalled = true;
  Electron.app.on("browser-window-focus", schedule);
  Electron.app.on("browser-window-blur", () => {
    keepPollingUntil = Date.now() + BLUR_GRACE_MS;
    schedule();
  });
}

/** Sends `webContents` Typeless's live state while `watching`; polling stops when nobody watches. */
export function watchTypelessVoice(
  webContents: Electron.WebContents,
  watching: boolean,
): TypelessVoiceActivity {
  if (HostProcess.Platform.defaultValue() !== "win32") return published;
  if (watching) {
    watchers.set(webContents.id, webContents);
    if (!trackedWebContents.has(webContents)) {
      trackedWebContents.add(webContents);
      webContents.once("destroyed", () => {
        watchers.delete(webContents.id);
        schedule();
      });
    }
    dictationKeys();
    installFocusListeners();
  } else {
    watchers.delete(webContents.id);
  }
  schedule();
  return published;
}

export function getTypelessVoiceActivity(): TypelessVoiceActivity {
  return published;
}

function serialize<A>(operation: () => Promise<A>): Promise<A> {
  const run = queue.then(operation, operation);
  queue = run.catch(() => undefined);
  return run;
}

async function tap(keys: readonly number[]): Promise<boolean> {
  const api = await loadWindowsForegroundApi();
  windowsApi ??= api;
  ownKeysUntil = Number.POSITIVE_INFINITY;
  try {
    return await tapKeys(
      api,
      keys,
      (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    );
  } finally {
    ownKeysUntil = Date.now() + OWN_TAP_SETTLE_MS;
  }
}

/** Taps the shortcut to start hands-free dictation, or joins the one Typeless is already running. */
export function startTypelessVoice(): Promise<TypelessVoiceActivity | null> {
  return serialize(async () => {
    const keys = dictationKeys();
    if (!keys) return null;
    if (dispatch({ type: "start", now: Date.now() }) === "tap-shortcut" && !(await tap(keys))) {
      dispatch({ type: "cancel", heardEscape: true });
      return null;
    }
    schedule();
    return published;
  });
}

/** Taps again only while Typeless still records; once it stopped on its own, a tap would restart it. */
export function stopTypelessVoice(): Promise<boolean> {
  return serialize(async () => {
    if (dispatch({ type: "stop" }) !== "tap-shortcut") return true;
    const keys = dictationKeys();
    const tapped = keys !== null && (await tap(keys));
    schedule();
    return tapped;
  });
}

/** Escape discards the dictation; `heardEscape` means Typeless already got one from the user. */
export function cancelTypelessVoice(heardEscape = false): Promise<boolean> {
  return serialize(async () => {
    if (dispatch({ type: "cancel", heardEscape }) !== "tap-escape") return true;
    const tapped = await tap([VK_ESCAPE]);
    schedule();
    return tapped;
  });
}

Electron.app.once("will-quit", () => {
  if (timer !== null) clearTimeout(timer);
  timer = null;
  watchers.clear();
  const { session } = machine;
  const send = windowsApi?.sendKeyboardInput;
  if (!session || session.origin !== "app" || session.phase === "finishing" || !send) return;
  send(VK_ESCAPE, false);
  send(VK_ESCAPE, true);
});

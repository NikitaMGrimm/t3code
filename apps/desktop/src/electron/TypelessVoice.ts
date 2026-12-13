// oxlint-disable effecttsgo/node-builtin-import -- This desktop-only adapter reads the installed Typeless settings file.
// oxlint-disable effecttsgo/global-timers -- A shortcut tap holds its keys briefly inside a plain IPC promise.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { type KeyboardApi, tapKeys, typelessShortcutKeys, VK_ESCAPE } from "./TypelessShortcut.ts";
import { loadWindowsForegroundApi } from "./WindowsForeground.ts";

const DEFAULT_SHORTCUT = "LeftCtrl+LeftWin";

export type TypelessVoiceState = {
  /** Typeless's settings file exists on this Windows account. */
  readonly installed: boolean;
  /** Installed, and its dictation shortcut is one T3 Code can press. */
  readonly available: boolean;
  readonly shortcut: string | null;
};

let recording = false;
let activeApi: KeyboardApi | null = null;
let queue: Promise<unknown> = Promise.resolve();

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

export function getTypelessVoiceState(): TypelessVoiceState {
  const shortcut = readShortcut();
  return {
    installed: shortcut !== null,
    available: shortcut !== null && typelessShortcutKeys(shortcut) !== null,
    shortcut,
  };
}

function serialize<A>(operation: () => Promise<A>): Promise<A> {
  const run = queue.then(operation, operation);
  queue = run.catch(() => undefined);
  return run;
}

async function tap(keys: readonly number[]): Promise<boolean> {
  const api = await loadWindowsForegroundApi();
  activeApi = api;
  return tapKeys(
    api,
    keys,
    (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  );
}

function dictationKeys(): readonly number[] | null {
  const shortcut = readShortcut();
  return shortcut === null ? null : typelessShortcutKeys(shortcut);
}

/** One tap starts Typeless's hands-free dictation. The renderer decides when, so this always taps. */
export function startTypelessVoice(): Promise<boolean> {
  return serialize(async () => {
    const keys = dictationKeys();
    if (!keys) return false;
    recording = await tap(keys);
    return recording;
  });
}

/** A second tap finishes the dictation and Typeless inserts the transcript. */
export function stopTypelessVoice(): Promise<boolean> {
  return serialize(async () => {
    if (!recording) return true;
    const keys = dictationKeys();
    if (!keys) return false;
    recording = false;
    return tap(keys);
  });
}

/** Escape discards the dictation without inserting anything. */
export function cancelTypelessVoice(): Promise<boolean> {
  return serialize(async () => {
    if (!recording) return true;
    recording = false;
    return tap([VK_ESCAPE]);
  });
}

Electron.app.once("will-quit", () => {
  const send = activeApi?.sendKeyboardInput;
  if (!recording || !send) return;
  recording = false;
  send(VK_ESCAPE, false);
  send(VK_ESCAPE, true);
});

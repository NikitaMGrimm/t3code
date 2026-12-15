// oxlint-disable effecttsgo/node-builtin-import -- This desktop-only adapter reads the installed Typeless settings file.
// oxlint-disable effecttsgo/global-timers -- Shortcut taps run on a short plain timer beside IPC promises.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { tapKeys, typelessShortcutKeys } from "./TypelessShortcut.ts";
import { loadWindowsForegroundApi } from "./WindowsForeground.ts";

const DEFAULT_SHORTCUT = "LeftCtrl+LeftWin";

export type TypelessVoiceState = {
  /** Typeless's settings file exists on this Windows account. */
  readonly installed: boolean;
  /** Installed, and its dictation shortcut is one T3 Code can press. */
  readonly available: boolean;
  readonly shortcut: string | null;
};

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
  const keys = shortcut === null ? null : typelessShortcutKeys(shortcut);
  return { installed: shortcut !== null, available: keys !== null, shortcut };
}

function serialize<A>(operation: () => Promise<A>): Promise<A> {
  const run = queue.then(operation, operation);
  queue = run.catch(() => undefined);
  return run;
}

/** Taps Typeless's dictation shortcut once to start or finish hands-free dictation. */
export function toggleTypelessVoice(): Promise<boolean> {
  return serialize(async () => {
    const shortcut = readShortcut();
    const keys = shortcut === null ? null : typelessShortcutKeys(shortcut);
    if (!keys) return false;
    const api = await loadWindowsForegroundApi();
    return tapKeys(
      api,
      keys,
      (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
    );
  });
}

// oxlint-disable effecttsgo/node-builtin-import -- This desktop-only adapter reads the installed Typeless settings file.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Electron from "electron";
import * as HostProcess from "@t3tools/shared/HostProcess";

import { loadWindowsForegroundApi, type WindowsForegroundApi } from "./WindowsForeground.ts";

const LEFT_CONTROL = 0xa2;
const LEFT_WINDOWS = 0x5b;
const DEFAULT_SHORTCUT = "LeftCtrl+LeftWin";

export type TypelessVoiceState = {
  readonly available: boolean;
  readonly shortcut: string | null;
};

let shortcutPressed = false;
let pressedKeys: readonly number[] | null = null;
let activeApi: WindowsForegroundApi | null = null;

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

function shortcutKeys(shortcut: string): readonly number[] | null {
  const keys = new Set(shortcut.split("+").map((key) => key.trim()));
  if (keys.size !== 2 || !keys.has("LeftCtrl") || !keys.has("LeftWin")) return null;
  return [LEFT_CONTROL, LEFT_WINDOWS];
}

export function getTypelessVoiceState(): TypelessVoiceState {
  const shortcut = readShortcut();
  return { available: shortcut !== null && shortcutKeys(shortcut) !== null, shortcut };
}

async function sendShortcut(keyUp: boolean): Promise<boolean> {
  const shortcut = readShortcut();
  const keys = shortcut === null ? null : shortcutKeys(shortcut);
  if (!keys) return false;

  const api = await loadWindowsForegroundApi();
  if (!api.sendKeyboardInput) return false;
  activeApi = api;
  const keysToRelease = pressedKeys ?? keys;
  const orderedKeys = keyUp ? [...keysToRelease].toReversed() : [...keys];
  for (const key of orderedKeys) {
    if (!api.sendKeyboardInput(key, keyUp)) {
      for (const pressedKey of [...keysToRelease].toReversed())
        api.sendKeyboardInput(pressedKey, true);
      shortcutPressed = false;
      pressedKeys = null;
      return false;
    }
  }
  shortcutPressed = !keyUp;
  pressedKeys = keyUp ? null : keys;
  return true;
}

export async function startTypelessVoice(): Promise<boolean> {
  if (shortcutPressed) return true;
  return sendShortcut(false);
}

export async function stopTypelessVoice(): Promise<boolean> {
  if (!shortcutPressed) return true;
  return sendShortcut(true);
}

export async function cancelTypelessVoice(): Promise<boolean> {
  if (!shortcutPressed) return true;
  return sendShortcut(true);
}

Electron.app.once("will-quit", () => {
  if (!shortcutPressed || !pressedKeys || !activeApi?.sendKeyboardInput) return;
  for (const key of [...pressedKeys].toReversed()) activeApi.sendKeyboardInput(key, true);
  shortcutPressed = false;
  pressedKeys = null;
});

import type { WindowsForegroundApi } from "./WindowsForeground.ts";

export const VK_ESCAPE = 0x1b;
// Typeless treats a held shortcut as push-to-talk misuse and aborts, so each press is a short tap.
const TAP_HOLD_MS = 50;

const NAMED_VIRTUAL_KEYS: Readonly<Record<string, number>> = {
  LeftCtrl: 0xa2,
  RightCtrl: 0xa3,
  Ctrl: 0x11,
  LeftShift: 0xa0,
  RightShift: 0xa1,
  Shift: 0x10,
  LeftAlt: 0xa4,
  RightAlt: 0xa5,
  Alt: 0x12,
  LeftWin: 0x5b,
  RightWin: 0x5c,
  Win: 0x5b,
  Space: 0x20,
  Enter: 0x0d,
  Tab: 0x09,
  Escape: VK_ESCAPE,
  Backspace: 0x08,
  CapsLock: 0x14,
  Pause: 0x13,
  PrintScreen: 0x2c,
  ScrollLock: 0x91,
  NumLock: 0x90,
  Insert: 0x2d,
  Delete: 0x2e,
  Home: 0x24,
  End: 0x23,
  PageUp: 0x21,
  PageDown: 0x22,
  ArrowLeft: 0x25,
  ArrowUp: 0x26,
  ArrowRight: 0x27,
  ArrowDown: 0x28,
  Left: 0x25,
  Up: 0x26,
  Right: 0x27,
  Down: 0x28,
  ContextMenu: 0x5d,
  NumpadAdd: 0x6b,
  KeypadAdd: 0x6b,
  NumpadSubtract: 0x6d,
  NumpadMultiply: 0x6a,
  NumpadDivide: 0x6f,
  NumpadDecimal: 0x6e,
  Semicolon: 0xba,
  Equal: 0xbb,
  Comma: 0xbc,
  Minus: 0xbd,
  Period: 0xbe,
  Slash: 0xbf,
  Backquote: 0xc0,
  BracketLeft: 0xdb,
  Backslash: 0xdc,
  BracketRight: 0xdd,
  Quote: 0xde,
};

export type KeyboardApi = Pick<WindowsForegroundApi, "sendKeyboardInput">;

function virtualKey(token: string): number | null {
  const named = NAMED_VIRTUAL_KEYS[token];
  if (named !== undefined) return named;
  if (/^[A-Za-z0-9]$/.test(token)) return token.toUpperCase().charCodeAt(0);
  const functionKey = /^F([1-9]|1\d|2[0-4])$/.exec(token);
  if (functionKey) return 0x6f + Number(functionKey[1]);
  const numpadDigit = /^(?:Numpad|Keypad)(\d)$/.exec(token);
  if (numpadDigit) return 0x60 + Number(numpadDigit[1]);
  return null;
}

// Modifiers go down first and come up last, so no lone Win or Alt release reaches the shell.
function pressOrder(key: number): number {
  if ((key >= 0x10 && key <= 0x12) || (key >= 0xa0 && key <= 0xa5)) return 0;
  if (key === 0x5b || key === 0x5c) return 1;
  return 2;
}

/** Virtual keys for a Typeless shortcut such as `LeftCtrl+LeftWin`, or null when one can't be sent (e.g. `Fn`). */
export function typelessShortcutKeys(shortcut: string): readonly number[] | null {
  const keys: number[] = [];
  for (const token of shortcut.split("+")) {
    const key = virtualKey(token.trim());
    if (key === null) return null;
    if (!keys.includes(key)) keys.push(key);
  }
  return keys.toSorted((a, b) => pressOrder(a) - pressOrder(b));
}

/** Presses `keys` in order, holds them briefly, and always releases what went down in reverse. */
export async function tapKeys(
  api: KeyboardApi,
  keys: readonly number[],
  wait: (milliseconds: number) => Promise<void>,
): Promise<boolean> {
  const send = api.sendKeyboardInput;
  if (!send || keys.length === 0) return false;
  const pressed: number[] = [];
  let released = true;
  try {
    for (const key of keys) {
      if (!send(key, false)) break;
      pressed.push(key);
    }
    if (pressed.length === keys.length) await wait(TAP_HOLD_MS);
  } finally {
    for (const key of pressed.toReversed()) released = send(key, true) && released;
  }
  return pressed.length === keys.length && released;
}

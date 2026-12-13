import type { DesktopBridge } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

export type TypelessVoiceBridge = NonNullable<DesktopBridge["typelessVoice"]>;
export type TypelessInstall = Awaited<ReturnType<TypelessVoiceBridge["getState"]>>;

/** A product name, shown untranslated. */
export const TYPELESS_LABEL = "Typeless";

const NOT_INSTALLED: TypelessInstall = { installed: false, available: false, shortcut: null };

let install: TypelessInstall | null = null;
let probe: Promise<void> | null = null;
const listeners = new Set<() => void>();

export function typelessVoiceBridge(): TypelessVoiceBridge | null {
  if (typeof window === "undefined") return null;
  return window.desktopBridge?.typelessVoice ?? null;
}

function publish(next: TypelessInstall) {
  install = next;
  for (const listener of listeners) listener();
}

/** Asks the desktop app whether Typeless is installed; every reader shares one answer. */
export function refreshTypelessInstall(): void {
  const bridge = typelessVoiceBridge();
  if (!bridge || probe) return;
  probe = bridge
    .getState()
    .then(publish, () => publish(NOT_INSTALLED))
    .finally(() => {
      probe = null;
    });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (install === null) refreshTypelessInstall();
  return () => listeners.delete(listener);
}

/** Typeless on this computer: not installed outside the Windows desktop app, null until it answers. */
export function useTypelessInstall(): TypelessInstall | null {
  return useSyncExternalStore(
    subscribe,
    () => (typelessVoiceBridge() ? install : NOT_INSTALLED),
    () => NOT_INSTALLED,
  );
}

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

export type TypelessActivity = Awaited<ReturnType<TypelessVoiceBridge["getActivity"]>>;

/** Typeless's live dictation plus the composer it belongs to: the one that started it, or the focused one. */
export type TypelessVoiceSnapshot = {
  readonly activity: TypelessActivity;
  readonly owner: string | null;
  readonly endedOwner: string | null;
};

const IDLE_SNAPSHOT: TypelessVoiceSnapshot = {
  activity: { phase: "idle", sessionId: null, origin: null, ended: null },
  owner: null,
  endedOwner: null,
};

let snapshot = IDLE_SNAPSHOT;
const snapshotListeners = new Set<() => void>();
let stopFollowing: (() => void) | null = null;
const composers = new Map<string, { readonly hasFocus: () => boolean; readonly order: number }>();
let composerOrder = 0;
const claims = new Map<number, string>();

function setSnapshot(next: TypelessVoiceSnapshot) {
  snapshot = next;
  for (const listener of snapshotListeners) listener();
}

function pickComposer(): string | null {
  let latest: [string, number] | null = null;
  for (const [key, composer] of composers) {
    if (composer.hasFocus()) return key;
    if (latest === null || composer.order > latest[1]) latest = [key, composer.order];
  }
  return latest?.[0] ?? null;
}

function receiveActivity(activity: TypelessActivity) {
  const previous = snapshot;
  const owner =
    activity.sessionId === null
      ? null
      : activity.sessionId === previous.activity.sessionId
        ? previous.owner
        : (claims.get(activity.sessionId) ?? pickComposer());
  for (const sessionId of claims.keys()) {
    if (sessionId !== activity.sessionId) claims.delete(sessionId);
  }
  const endedOwner =
    activity.ended === null
      ? null
      : activity.ended.sessionId === previous.activity.ended?.sessionId
        ? previous.endedOwner
        : activity.ended.sessionId === previous.activity.sessionId
          ? previous.owner
          : null;
  setSnapshot({ activity, owner, endedOwner });
}

/** Follows Typeless through the desktop bridge while anyone listens. */
export function subscribeTypelessVoice(listener: () => void): () => void {
  snapshotListeners.add(listener);
  const bridge = typelessVoiceBridge();
  if (bridge && stopFollowing === null) {
    stopFollowing = bridge.onActivity(receiveActivity);
    void bridge.getActivity().then(receiveActivity, () => undefined);
  }
  return () => {
    snapshotListeners.delete(listener);
    if (snapshotListeners.size > 0 || stopFollowing === null) return;
    stopFollowing();
    stopFollowing = null;
    setSnapshot(IDLE_SNAPSHOT);
  };
}

const ignoreActivity = () => () => undefined;

/** Follows Typeless only while `watching`, so the desktop app polls nothing when it isn't the voice choice. */
export function useTypelessVoiceSnapshot(watching: boolean): TypelessVoiceSnapshot {
  return useSyncExternalStore(
    watching ? subscribeTypelessVoice : ignoreActivity,
    () => (watching ? snapshot : IDLE_SNAPSHOT),
    () => IDLE_SNAPSHOT,
  );
}

export function currentTypelessVoiceSnapshot(): TypelessVoiceSnapshot {
  return snapshot;
}

/** Offers a composer to dictation started from Typeless's own shortcut; the focused one wins. */
export function registerTypelessComposer(key: string, hasFocus: () => boolean): () => void {
  composers.set(key, { hasFocus, order: ++composerOrder });
  return () => {
    if (composers.get(key)?.hasFocus === hasFocus) composers.delete(key);
  };
}

/** Gives a session to the composer that started it, whichever composer had focus when it appeared. */
export function claimTypelessSession(sessionId: number, key: string): void {
  if (sessionId > (snapshot.activity.sessionId ?? 0)) claims.set(sessionId, key);
  if (snapshot.activity.sessionId === sessionId && snapshot.owner !== key) {
    setSnapshot({ ...snapshot, owner: key });
  }
}

export function resetTypelessVoiceForTests(): void {
  stopFollowing?.();
  stopFollowing = null;
  snapshotListeners.clear();
  composers.clear();
  claims.clear();
  snapshot = IDLE_SNAPSHOT;
}

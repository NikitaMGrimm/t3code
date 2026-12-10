// @effect-diagnostics nodeBuiltinImport:off globalTimers:off -- Drives a Playwright service worker outside the Effect runtime.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { BrowserContext, Worker } from "playwright-core";

/**
 * The extension only moves messages. Chrome hands every WebAuthn request of the whole browser
 * to whichever extension called `webAuthenticationProxy.attach()`, so it attaches only on the
 * server's word and the server decides every answer.
 */
const MANIFEST = {
  manifest_version: 3,
  name: "T3 Code passkey relay",
  version: "1.0.0",
  description: "Hands this browser's passkey requests to the T3 Code server that runs it.",
  permissions: ["webAuthenticationProxy"],
  background: { service_worker: "relay.js" },
};

// Events wait in the worker until the server takes them, so none is lost between two polls.
const WORKER = `const proxy = chrome.webAuthenticationProxy;
const queue = [];
let wake = null;
const emit = (event) => {
  queue.push(event);
  if (wake) wake();
};
proxy.onGetRequest.addListener((request) =>
  emit({ type: "get", requestId: request.requestId, details: request.requestDetailsJson }),
);
proxy.onCreateRequest.addListener((request) => emit({ type: "create", requestId: request.requestId }));
proxy.onIsUvpaaRequest.addListener((request) => emit({ type: "isUvpaa", requestId: request.requestId }));
proxy.onRequestCanceled.addListener((requestId) => emit({ type: "canceled", requestId }));
globalThis.t3PasskeyRelay = {
  next: (waitMs) =>
    new Promise((resolve) => {
      const take = () => {
        wake = null;
        clearTimeout(timer);
        resolve(queue.splice(0));
      };
      const timer = setTimeout(take, waitMs);
      if (queue.length > 0) take();
      else wake = take;
    }),
  attach: async () => (await proxy.attach()) ?? null,
  detach: async () => (await proxy.detach()) ?? null,
  completeGet: (requestId, responseJson) => proxy.completeGetRequest({ requestId, responseJson }),
  failGet: (requestId, name, message) =>
    proxy.completeGetRequest({ requestId, error: { name, message } }),
  failCreate: (requestId, name, message) =>
    proxy.completeCreateRequest({ requestId, error: { name, message } }),
  completeIsUvpaa: (requestId, isUvpaa) => proxy.completeIsUvpaaRequest({ requestId, isUvpaa }),
};
`;

interface RelayWorkerGlobal {
  readonly t3PasskeyRelay: {
    next(waitMs: number): Promise<ReadonlyArray<PasskeyRelayEvent>>;
    attach(): Promise<string | null>;
    detach(): Promise<string | null>;
    completeGet(requestId: number, responseJson: string): Promise<void>;
    failGet(requestId: number, name: string, message: string): Promise<void>;
    failCreate(requestId: number, name: string, message: string): Promise<void>;
    completeIsUvpaa(requestId: number, isUvpaa: boolean): Promise<void>;
  };
}

export type PasskeyRelayEvent =
  | { readonly type: "get"; readonly requestId: number; readonly details: string }
  | { readonly type: "create"; readonly requestId: number }
  | { readonly type: "isUvpaa"; readonly requestId: number }
  /** Chrome sends this for an aborted or timed-out request only, never for a navigation or a closed tab. */
  | { readonly type: "canceled"; readonly requestId: number };

export interface PasskeyRelayError {
  readonly name: "NotAllowedError" | "NotSupportedError";
  readonly message: string;
}

export interface PasskeyRelay {
  /** Until `detach`, Chrome sends this browser's WebAuthn requests here and to no authenticator. */
  readonly attach: () => Promise<void>;
  /** Chrome aborts requests still pending. */
  readonly detach: () => Promise<void>;
  readonly completeGet: (requestId: number, responseJson: string) => Promise<void>;
  readonly failGet: (requestId: number, error: PasskeyRelayError) => Promise<void>;
  readonly failCreate: (requestId: number, error: PasskeyRelayError) => Promise<void>;
  readonly completeIsUvpaa: (requestId: number, available: boolean) => Promise<void>;
  readonly close: () => void;
}

export const writePasskeyRelayExtension = async (directory: string) => {
  await NodeFSP.mkdir(directory, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(directory, "manifest.json"), JSON.stringify(MANIFEST));
  await NodeFSP.writeFile(NodePath.join(directory, "relay.js"), WORKER);
};

export const passkeyRelayArguments = (directory: string) => [
  `--load-extension=${directory}`,
  `--disable-extensions-except=${directory}`,
];

const POLL_WAIT_MS = 25_000;
// A worker Chrome restarted never settles the call it was holding.
const POLL_GUARD_MS = POLL_WAIT_MS + 10_000;
const COMMAND_TIMEOUT_MS = 10_000;
const WORKER_START_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 1_000;

const isRelayWorker = (worker: Worker) => worker.url().startsWith("chrome-extension://");

const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, milliseconds).unref();
  });

const within = <A>(work: Promise<A>, milliseconds: number, what: string): Promise<A> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The passkey relay did not ${what} in time.`)),
      milliseconds,
    );
    timer.unref();
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
};

/** Connects to the relay extension of a browser launched with `passkeyRelayArguments`. */
export const connectPasskeyRelay = async (
  context: BrowserContext,
  onEvent: (event: PasskeyRelayEvent) => void,
): Promise<PasskeyRelay> => {
  // Read on every call: Chrome may restart the worker, and its state starts over with it.
  const worker = () => {
    const current = context.serviceWorkers().find(isRelayWorker);
    if (!current) throw new Error("The passkey relay extension is not running.");
    return current;
  };
  if (!context.serviceWorkers().some(isRelayWorker)) {
    await context.waitForEvent("serviceworker", {
      predicate: isRelayWorker,
      timeout: WORKER_START_TIMEOUT_MS,
    });
  }
  let closed = false;
  context.on("close", () => {
    closed = true;
  });
  void (async () => {
    while (!closed) {
      let failed = false;
      // Never abandoned: a call that outlives its guard still delivers the events it took.
      const taken = Promise.resolve()
        .then(() =>
          worker().evaluate(
            (waitMs) => (globalThis as unknown as RelayWorkerGlobal).t3PasskeyRelay.next(waitMs),
            POLL_WAIT_MS,
          ),
        )
        .then(
          (events) => {
            if (!closed) for (const event of events) onEvent(event);
          },
          () => {
            failed = true;
          },
        );
      await Promise.race([taken, delay(POLL_GUARD_MS)]);
      if (failed) await delay(RETRY_DELAY_MS);
    }
  })();
  const command = <A>(what: string, run: (relay: Worker) => Promise<A>) =>
    within(
      Promise.resolve().then(() => run(worker())),
      COMMAND_TIMEOUT_MS,
      what,
    );
  const refused = (error: string | null, what: string) => {
    if (error !== null) throw new Error(`Chrome refused to ${what} the passkey relay: ${error}`);
  };
  return {
    attach: async () =>
      refused(
        await command("attach", (relay) =>
          relay.evaluate(() =>
            (globalThis as unknown as RelayWorkerGlobal).t3PasskeyRelay.attach(),
          ),
        ),
        "attach",
      ),
    detach: async () =>
      refused(
        await command("detach", (relay) =>
          relay.evaluate(() =>
            (globalThis as unknown as RelayWorkerGlobal).t3PasskeyRelay.detach(),
          ),
        ),
        "detach",
      ),
    completeGet: (requestId, responseJson) =>
      command("answer", (relay) =>
        relay.evaluate(
          ([id, json]) =>
            (globalThis as unknown as RelayWorkerGlobal).t3PasskeyRelay.completeGet(id, json),
          [requestId, responseJson] as const,
        ),
      ),
    failGet: (requestId, error) =>
      command("answer", (relay) =>
        relay.evaluate(
          ([id, name, message]) =>
            (globalThis as unknown as RelayWorkerGlobal).t3PasskeyRelay.failGet(id, name, message),
          [requestId, error.name, error.message] as const,
        ),
      ),
    failCreate: (requestId, error) =>
      command("answer", (relay) =>
        relay.evaluate(
          ([id, name, message]) =>
            (globalThis as unknown as RelayWorkerGlobal).t3PasskeyRelay.failCreate(
              id,
              name,
              message,
            ),
          [requestId, error.name, error.message] as const,
        ),
      ),
    completeIsUvpaa: (requestId, available) =>
      command("answer", (relay) =>
        relay.evaluate(
          ([id, isUvpaa]) =>
            (globalThis as unknown as RelayWorkerGlobal).t3PasskeyRelay.completeIsUvpaa(
              id,
              isUvpaa,
            ),
          [requestId, available] as const,
        ),
      ),
    close: () => {
      closed = true;
    },
  };
};

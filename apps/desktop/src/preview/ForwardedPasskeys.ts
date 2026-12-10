// @effect-diagnostics globalTimers:off - A ceremony waits on a native dialog and a native call, outside an Effect runtime.
import type {
  PreviewPasskeyAssertion,
  PreviewPasskeyRequest,
  PreviewPasskeyResult,
} from "@t3tools/contracts";
import {
  base64UrlToBytes,
  bytesToBase64Url,
  forwardablePasskeyOrigin,
  passkeyAssertionProblem,
  passkeyClientDataJson,
  passkeyRpIdMatchesOrigin,
} from "@t3tools/shared/passkeyForwarding";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { getPublicSuffix } from "tldts";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { nativeWindowHandle } from "../electron/WindowsForeground.ts";
import { m } from "../i18n/messages.ts";
import { loadWindowsWebAuthn, type WindowsWebAuthn } from "./WindowsWebAuthn.ts";

/**
 * Answers a passkey sign-in that a page in an environment's browser asked for, with this
 * computer's Windows Hello. The request arrives from that environment, so nothing in it is
 * taken on trust: it is checked again here, shown to the person, and signed only after they
 * agree in a dialog the environment cannot reach.
 */
export class ForwardedPasskeys extends Context.Service<
  ForwardedPasskeys,
  {
    readonly get: (request: PreviewPasskeyRequest) => Effect.Effect<PreviewPasskeyResult>;
    /** Closes the dialog or the Windows prompt of that request, if it is the one open. */
    readonly cancel: (requestId: string) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/preview/ForwardedPasskeys") {}

const MAX_REQUEST_MS = 2 * 60 * 1000;
// NTE_USER_CANCELLED: the person closed the Windows prompt.
const USER_CANCELLED = 0x80090036 | 0;

const refused = (reason: "declined" | "failed" | "unsupported"): PreviewPasskeyResult => ({
  outcome: "refused",
  reason,
});

export interface ForwardedPasskeyBrokerOptions {
  /** Absent where this computer has no authenticator this feature can use. */
  readonly authenticator: (() => Promise<WindowsWebAuthn>) | undefined;
  /**
   * Asks the person. Resolves to the handle of the app window they agreed in, or `undefined`
   * when they did not agree. Aborting `signal` closes the question unanswered.
   */
  readonly confirm: (
    request: Pick<PreviewPasskeyRequest, "origin" | "rpId">,
    signal: AbortSignal,
  ) => Promise<bigint | undefined>;
  readonly publicSuffix: (domain: string) => string | null;
  /** Returns a function that cancels the timer. */
  readonly schedule: (milliseconds: number, run: () => void) => () => void;
  readonly log: (message: string, detail?: Record<string, unknown>) => void;
}

export const makeForwardedPasskeyBroker = (options: ForwardedPasskeyBrokerOptions) => {
  // One at a time, so requests cannot stack dialogs.
  let open: { readonly requestId: string; readonly abort: AbortController } | undefined;

  const get = async (request: PreviewPasskeyRequest): Promise<PreviewPasskeyResult> => {
    if (options.authenticator === undefined) return refused("unsupported");
    const origin = forwardablePasskeyOrigin(request.origin);
    const allowCredentialIds = request.allowCredentials.flatMap((id) => {
      const bytes = base64UrlToBytes(id);
      return bytes ? [bytes] : [];
    });
    if (
      !origin ||
      !passkeyRpIdMatchesOrigin(origin, request.rpId, options.publicSuffix) ||
      !base64UrlToBytes(request.challenge) ||
      allowCredentialIds.length !== request.allowCredentials.length
    ) {
      options.log("Refused a forwarded passkey request that names no site this app can vouch for.");
      return refused("failed");
    }
    if (open !== undefined) return refused("failed");

    const abort = new AbortController();
    open = { requestId: request.requestId, abort };
    const timeoutMs = Math.min(request.timeoutMs, MAX_REQUEST_MS);
    const stopClock = options.schedule(timeoutMs, () => abort.abort());
    try {
      const windowHandle = await options.confirm(request, abort.signal);
      if (windowHandle === undefined || abort.signal.aborted) return refused("declined");

      // The signature covers these bytes, so they are built here and never accepted from afar.
      const clientDataJson = passkeyClientDataJson(request);
      const webauthn = await options.authenticator();
      const result = await webauthn.getAssertion(
        { windowHandle, rpId: request.rpId, clientDataJson, allowCredentialIds, timeoutMs },
        abort.signal,
      );
      if (abort.signal.aborted) return refused("declined");
      if (!result.ok) {
        options.log("Windows did not sign a forwarded passkey request.", {
          hresult: `0x${(result.hresult >>> 0).toString(16)}`,
        });
        return refused(result.hresult === USER_CANCELLED ? "declined" : "failed");
      }
      const assertion: PreviewPasskeyAssertion = {
        credentialId: bytesToBase64Url(result.assertion.credentialId),
        clientDataJSON: bytesToBase64Url(clientDataJson),
        authenticatorData: bytesToBase64Url(result.assertion.authenticatorData),
        signature: bytesToBase64Url(result.assertion.signature),
        ...(result.assertion.userHandle === undefined
          ? {}
          : { userHandle: bytesToBase64Url(result.assertion.userHandle) }),
      };
      // Windows was told to verify the person whatever the site asked for.
      const problem = await passkeyAssertionProblem(
        { ...request, userVerification: "required" },
        assertion,
      );
      if (problem !== null) {
        options.log("Discarded a Windows passkey answer.", { problem });
        return refused("failed");
      }
      return { outcome: "assertion", assertion };
    } catch (cause) {
      options.log("A forwarded passkey request failed.", { cause });
      return refused("failed");
    } finally {
      stopClock();
      open = undefined;
    }
  };

  return {
    get,
    cancel: (requestId: string) => {
      if (open?.requestId === requestId) open.abort.abort();
    },
  };
};

// WebAuthn rejects public suffix RP IDs, including private registries such as github.io.
const publicSuffix = (domain: string) => getPublicSuffix(domain, { allowPrivateDomains: true });

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const electronDialog = yield* ElectronDialog.ElectronDialog;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const runFork = Effect.runForkWith(context);

  const confirm: ForwardedPasskeyBrokerOptions["confirm"] = ({ origin, rpId }, signal) =>
    runPromise(
      Effect.gen(function* () {
        const main = yield* electronWindow.main;
        if (Option.isNone(main)) return undefined;
        const { response } = yield* electronDialog.showMessageBox(
          {
            type: "question",
            signal,
            buttons: [m(msg("Use Passkey")), m(msg("Cancel"))],
            // Default to cancel so an Enter typed into the app cannot approve a sign-in.
            defaultId: 1,
            cancelId: 1,
            noLink: true,
            message: m(msg("Sign in with a passkey from this PC?")),
            detail: [
              m(msg`Site: ${{ origin }}`),
              m(msg`Passkey for: ${{ rpId }}`),
              "",
              m(
                msg(
                  "A browser tab you control in T3 Code is asking. Continue only if you started this sign-in.",
                ),
              ),
            ].join("\n"),
          },
          main.value,
        );
        if (response !== 0 || main.value.isDestroyed()) return undefined;
        return nativeWindowHandle(main.value.getNativeWindowHandle());
      }).pipe(Effect.orElseSucceed(() => undefined)),
    );

  const broker = makeForwardedPasskeyBroker({
    authenticator: environment.platform === "win32" ? loadWindowsWebAuthn : undefined,
    confirm,
    publicSuffix,
    schedule: (milliseconds, run) => {
      const timer = setTimeout(run, milliseconds);
      return () => clearTimeout(timer);
    },
    log: (message, detail) => void runFork(Effect.logWarning(message, detail ?? {})),
  });

  return ForwardedPasskeys.of({
    get: Effect.fn("ForwardedPasskeys.get")((request) => Effect.promise(() => broker.get(request))),
    cancel: Effect.fn("ForwardedPasskeys.cancel")((requestId) =>
      Effect.sync(() => broker.cancel(requestId)),
    ),
  });
}).pipe(Effect.withSpan("ForwardedPasskeys.make"));

export const layer = Layer.effect(ForwardedPasskeys, make);

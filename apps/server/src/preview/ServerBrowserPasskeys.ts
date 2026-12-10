import {
  PREVIEW_PASSKEY_MAX_ALLOWED_CREDENTIALS,
  PreviewPasskeyUserVerification,
  type PreviewPasskeyRequest,
  type PreviewStreamPasskeyResponse,
} from "@t3tools/contracts";
import {
  base64UrlToBytes,
  forwardablePasskeyOrigin,
  passkeyAssertionProblem,
  passkeyCredentialJson,
  passkeyRpIdMatchesOrigin,
} from "@t3tools/shared/passkeyForwarding";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import type { PasskeyRelay, PasskeyRelayEvent } from "./ServerBrowserPasskeyRelay.ts";

/** What forwarding reads from a tab, each time it decides. Nothing here is cached. */
export interface PasskeyTab {
  readonly threadId: string;
  readonly tabId: string;
  readonly controller: () => string | null;
  readonly generation: () => number;
  /**
   * Chrome's events name no tab, so a request is this tab's only while this tab's page is the
   * only page its browser has. An `about:blank` popup would otherwise ask under its opener's
   * origin while reporting none of its own.
   */
  readonly exclusive: () => boolean;
  /** The main frame's committed origin and document, read from the browser. */
  readonly document: () => Promise<{
    readonly origin: string;
    readonly documentId: string;
  } | null>;
}

export interface PasskeyViewer {
  readonly id: string;
  readonly offer: (request: PreviewPasskeyRequest) => void;
  /** The offer ended without this viewer's answer. */
  readonly withdraw: (requestId: string) => void;
}

interface Armed {
  readonly tab: PasskeyTab;
  readonly viewer: PasskeyViewer;
  readonly generation: number;
}

interface Pending {
  readonly armed: Armed;
  readonly relayRequestId: number;
  readonly documentId: string;
  readonly deadline: number;
  readonly request: PreviewPasskeyRequest;
  readonly cancelTimer: () => void;
}

export interface PasskeyForwardingOptions {
  readonly environmentId: string;
  readonly relay: PasskeyRelay;
  /** tldts' `getPublicSuffix` with private domains allowed. */
  readonly publicSuffix: (domain: string) => string | null;
  readonly now: () => number;
  /** Runs `run` once after `milliseconds` unless the returned function is called first. */
  readonly schedule: (run: () => void, milliseconds: number) => () => void;
  readonly newRequestId: () => string;
  /** The armed state changed; viewers show it. */
  readonly onChange: () => void;
}

/** Sites ask for minutes; the offer a person has to notice and answer is shorter. */
const MAX_REQUEST_MS = 2 * 60_000;

const RequestDetails = Schema.fromJsonString(
  Schema.Struct({
    rpId: Schema.String,
    challenge: Schema.String,
    timeout: Schema.optional(Schema.Number),
    userVerification: Schema.optional(PreviewPasskeyUserVerification),
    allowCredentials: Schema.optional(
      Schema.Array(Schema.Struct({ id: Schema.String, type: Schema.String })),
    ),
    extensions: Schema.Struct({
      remoteDesktopClientOverride: Schema.Struct({
        origin: Schema.String,
        sameOriginWithAncestors: Schema.Boolean,
      }),
    }),
  }),
);
const decodeRequestDetails = Schema.decodeUnknownOption(RequestDetails);

const refusal = (message: string) => ({ name: "NotAllowedError" as const, message });

/**
 * Passkey forwarding for one full-Chrome browser, which is one named profile. While armed,
 * that browser's `navigator.credentials.get()` calls are offered to the viewer who armed it.
 * Every other request is refused here, before any viewer hears of it.
 */
export class PasskeyForwarding {
  private readonly options: PasskeyForwardingOptions;
  private armed: Armed | null = null;
  private pending: Pending | null = null;
  // Decisions read the browser in between, so they run one at a time.
  private tail: Promise<unknown> = Promise.resolve();

  constructor(options: PasskeyForwardingOptions) {
    this.options = options;
  }

  private enqueue<A>(run: () => Promise<A>): Promise<A> {
    const result = this.tail.then(run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  isArmedFor(tab: PasskeyTab, viewerId: string) {
    return this.armed?.tab === tab && this.armed.viewer.id === viewerId && this.holds(this.armed);
  }

  private holds(armed: Armed) {
    return (
      armed.tab.controller() === armed.viewer.id &&
      armed.tab.generation() === armed.generation &&
      armed.tab.exclusive()
    );
  }

  /** The viewer's own act. Resolves to whether forwarding is now armed for it. */
  arm(tab: PasskeyTab, viewer: PasskeyViewer): Promise<boolean> {
    return this.enqueue(async () => {
      if (tab.controller() !== viewer.id || !tab.exclusive()) return false;
      if (this.armed) await this.disarmNow();
      const armed: Armed = { tab, viewer, generation: tab.generation() };
      try {
        await this.options.relay.attach();
      } catch {
        return false;
      }
      // Control can move while Chrome attaches.
      if (!this.holds(armed)) {
        await this.options.relay.detach().catch(() => undefined);
        return false;
      }
      this.armed = armed;
      this.options.onChange();
      return true;
    });
  }

  disarm(tab: PasskeyTab, viewerId: string): Promise<void> {
    return this.enqueue(async () => {
      if (this.armed?.tab === tab && this.armed.viewer.id === viewerId) await this.disarmNow();
    });
  }

  /** Call after control changes hands, a viewer leaves, or the browser gains or loses a page. */
  revalidate(): Promise<void> {
    return this.enqueue(async () => {
      if (this.armed && !this.holds(this.armed)) await this.disarmNow();
    });
  }

  /** The tab's main frame committed another document; a request the old one made is void. */
  navigated(tab: PasskeyTab): Promise<void> {
    return this.enqueue(async () => {
      if (this.pending?.armed.tab === tab) await this.closePending(true);
    });
  }

  handle(event: PasskeyRelayEvent): Promise<void> {
    return this.enqueue(async () => {
      const { relay } = this.options;
      switch (event.type) {
        case "get":
          return this.offer(event.requestId, event.details);
        case "create":
          return relay
            .failCreate(event.requestId, {
              name: "NotSupportedError",
              message: "This browser forwards passkey sign-in only, not passkey creation.",
            })
            .catch(() => undefined);
        case "isUvpaa":
          return relay
            .completeIsUvpaa(event.requestId, this.armed !== null && this.holds(this.armed))
            .catch(() => undefined);
        case "canceled":
          // Chrome already ended it, so there is nothing left to refuse.
          if (this.pending?.relayRequestId === event.requestId) await this.closePending(false);
          return;
      }
    });
  }

  private async offer(relayRequestId: number, details: string) {
    const refuse = (message: string) =>
      this.options.relay.failGet(relayRequestId, refusal(message)).catch(() => undefined);
    const armed = this.armed;
    if (!armed) return refuse("Passkey forwarding is not armed.");
    if (!this.holds(armed)) {
      await this.disarmNow();
      return refuse("Passkey forwarding is not armed.");
    }
    if (this.pending) return refuse("Another passkey request is waiting for an answer.");
    const decoded = decodeRequestDetails(details);
    if (Option.isNone(decoded)) return refuse("The passkey request could not be read.");
    const { rpId, challenge, timeout, userVerification, allowCredentials, extensions } =
      decoded.value;
    const claimed = extensions.remoteDesktopClientOverride;
    if (!claimed.sameOriginWithAncestors) {
      return refuse("Passkeys are not forwarded to a frame embedded by another site.");
    }
    const origin = forwardablePasskeyOrigin(claimed.origin);
    if (!origin) return refuse("Passkeys are forwarded for HTTPS sites only.");
    // The extension's word for the origin counts only when the tab's own document agrees.
    const document = await armed.tab.document();
    if (this.armed !== armed || !this.holds(armed)) {
      return refuse("Passkey forwarding is not armed.");
    }
    if (!document || document.origin !== origin.origin) {
      return refuse("The passkey request does not come from the controlled tab's page.");
    }
    if (!passkeyRpIdMatchesOrigin(origin, rpId, this.options.publicSuffix)) {
      return refuse("The relying party is not this site.");
    }
    const credentials = (allowCredentials ?? [])
      .filter((credential) => credential.type === "public-key")
      .map((credential) => credential.id);
    if (
      !base64UrlToBytes(challenge) ||
      credentials.length > PREVIEW_PASSKEY_MAX_ALLOWED_CREDENTIALS ||
      credentials.some((id) => !base64UrlToBytes(id))
    ) {
      return refuse("The passkey request could not be read.");
    }
    const timeoutMs = Math.round(
      Math.min(timeout !== undefined && timeout > 0 ? timeout : MAX_REQUEST_MS, MAX_REQUEST_MS),
    );
    const request: PreviewPasskeyRequest = {
      requestId: this.options.newRequestId(),
      environmentId: this.options.environmentId,
      threadId: armed.tab.threadId,
      tabId: armed.tab.tabId,
      origin: origin.origin,
      rpId,
      challenge,
      allowCredentials: credentials,
      userVerification: userVerification ?? "preferred",
      timeoutMs: Math.max(1, timeoutMs),
    };
    const pending: Pending = {
      armed,
      relayRequestId,
      documentId: document.documentId,
      deadline: this.options.now() + timeoutMs,
      request,
      cancelTimer: this.options.schedule(() => {
        void this.enqueue(async () => {
          if (this.pending === pending) await this.closePending(true);
        });
      }, timeoutMs),
    };
    this.pending = pending;
    armed.viewer.offer(request);
  }

  /** An answer from a viewer. One that names no open request, or comes from another viewer, changes nothing. */
  respond(viewerId: string, response: PreviewStreamPasskeyResponse): Promise<void> {
    return this.enqueue(async () => {
      const pending = this.pending;
      if (
        !pending ||
        response.requestId !== pending.request.requestId ||
        viewerId !== pending.armed.viewer.id
      ) {
        return;
      }
      // Spent from here on, whatever the answer turns out to be.
      this.pending = null;
      pending.cancelTimer();
      const { relay } = this.options;
      const refuse = (message: string) =>
        relay.failGet(pending.relayRequestId, refusal(message)).catch(() => undefined);
      const { request } = pending;
      if (
        response.environmentId !== request.environmentId ||
        response.threadId !== request.threadId ||
        response.tabId !== request.tabId
      ) {
        return refuse("The answer names another request.");
      }
      if (response.result.outcome !== "assertion") {
        return refuse("The passkey request was declined.");
      }
      if (this.options.now() >= pending.deadline) return refuse("The passkey request expired.");
      const stillBound = () => this.armed === pending.armed && this.holds(pending.armed);
      if (!stillBound()) return refuse("Passkey forwarding is no longer armed.");
      const problem = await passkeyAssertionProblem(request, response.result.assertion);
      if (problem !== null) return refuse(problem);
      // Read last: a navigation the server has not heard of yet still shows in the browser.
      const document = await pending.armed.tab.document();
      if (
        !stillBound() ||
        !document ||
        document.documentId !== pending.documentId ||
        document.origin !== request.origin
      ) {
        return refuse("The page that asked is gone.");
      }
      await relay
        .completeGet(pending.relayRequestId, passkeyCredentialJson(response.result.assertion))
        .catch(() => undefined);
    });
  }

  private async closePending(refuse: boolean) {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    pending.cancelTimer();
    pending.armed.viewer.withdraw(pending.request.requestId);
    if (refuse) {
      await this.options.relay
        .failGet(pending.relayRequestId, refusal("The passkey request was canceled."))
        .catch(() => undefined);
    }
  }

  private async disarmNow() {
    await this.closePending(true);
    this.armed = null;
    // Detaching returns the browser's passkey requests to Chrome and aborts any still pending.
    await this.options.relay.detach().catch(() => undefined);
    this.options.onChange();
  }
}

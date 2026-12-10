// @effect-diagnostics nodeBuiltinImport:off - The fake authenticator and site sign and verify with real P-256 keys.
import * as NodeCrypto from "node:crypto";

import type { PreviewPasskeyAssertion, PreviewPasskeyRequest } from "@t3tools/contracts";
import { passkeyClientDataJson } from "@t3tools/shared/passkeyForwarding";
import { getPublicSuffix } from "tldts";
import { describe, expect, it } from "vite-plus/test";

import type { PasskeyRelay } from "./ServerBrowserPasskeyRelay.ts";
import { PasskeyForwarding, type PasskeyTab, type PasskeyViewer } from "./ServerBrowserPasskeys.ts";

const ORIGIN = "https://login.example.com";
const RP_ID = "example.com";

const sha256 = (data: Uint8Array | string) => NodeCrypto.createHash("sha256").update(data).digest();

/** Stands in for Windows Hello on the viewer's computer: one P-256 passkey, held in memory. */
const makeBroker = () => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const credentialId = NodeCrypto.randomBytes(16).toString("base64url");
  return {
    credentialId,
    publicKey,
    /** `signedFor` lets a test sign client data for a request other than the one it answers. */
    assert: (
      request: PreviewPasskeyRequest,
      signedFor: Pick<PreviewPasskeyRequest, "origin" | "challenge"> = request,
    ): PreviewPasskeyAssertion => {
      const clientDataJSON = passkeyClientDataJson(signedFor);
      // rpIdHash, flags (user present and verified), signature counter.
      const authenticatorData = Buffer.concat([sha256(request.rpId), Buffer.from([5, 0, 0, 0, 1])]);
      const signature = NodeCrypto.sign(
        "sha256",
        Buffer.concat([authenticatorData, sha256(clientDataJSON)]),
        privateKey,
      );
      return {
        credentialId,
        clientDataJSON: Buffer.from(clientDataJSON).toString("base64url"),
        authenticatorData: authenticatorData.toString("base64url"),
        signature: signature.toString("base64url"),
      };
    },
  };
};

/** The relying party: issues challenges and verifies what Chrome would hand its page. */
const makeSite = (credential: {
  readonly credentialId: string;
  readonly publicKey: NodeCrypto.KeyObject;
}) => {
  const challenges = new Set<string>();
  return {
    /** What Chrome 158 reports for a `navigator.credentials.get()` on this site. */
    request: (override: Record<string, unknown> = {}, origin = ORIGIN, ancestors = true) => {
      const challenge = NodeCrypto.randomBytes(32).toString("base64url");
      challenges.add(challenge);
      return JSON.stringify({
        rpId: RP_ID,
        challenge,
        timeout: 60_000,
        userVerification: "required",
        allowCredentials: [
          { id: credential.credentialId, transports: ["hybrid", "internal"], type: "public-key" },
        ],
        extensions: {
          remoteDesktopClientOverride: { origin, sameOriginWithAncestors: ancestors },
        },
        ...override,
      });
    },
    verifies: (credentialJson: string) => {
      const { id, response } = JSON.parse(credentialJson) as {
        readonly id: string;
        readonly response: Record<"clientDataJSON" | "authenticatorData" | "signature", string>;
      };
      const clientDataJSON = Buffer.from(response.clientDataJSON, "base64url");
      const authenticatorData = Buffer.from(response.authenticatorData, "base64url");
      const clientData = JSON.parse(clientDataJSON.toString()) as Record<string, unknown>;
      return (
        id === credential.credentialId &&
        clientData.type === "webauthn.get" &&
        clientData.origin === ORIGIN &&
        // Each challenge verifies once.
        challenges.delete(String(clientData.challenge)) &&
        authenticatorData.subarray(0, 32).equals(sha256(RP_ID)) &&
        (authenticatorData[32]! & 5) === 5 &&
        NodeCrypto.verify(
          "sha256",
          Buffer.concat([authenticatorData, sha256(clientDataJSON)]),
          credential.publicKey,
          Buffer.from(response.signature, "base64url"),
        )
      );
    },
  };
};

const setup = () => {
  const broker = makeBroker();
  const site = makeSite(broker);
  let now = 0;
  const timers: Array<{ readonly at: number; readonly run: () => void; cancelled: boolean }> = [];
  const page = {
    controller: "viewer-1" as string | null,
    generation: 1,
    exclusive: true,
    document: { origin: ORIGIN, documentId: "document-1" } as {
      origin: string;
      documentId: string;
    } | null,
  };
  const tab: PasskeyTab = {
    threadId: "thread-1",
    tabId: "tab-1",
    controller: () => page.controller,
    generation: () => page.generation,
    exclusive: () => page.exclusive,
    document: async () => page.document,
  };
  // Like Chrome, the relay settles each request once and rejects a second answer.
  const settled = new Map<number, { readonly credential?: string; readonly error?: string }>();
  const settle = (requestId: number, outcome: { credential?: string; error?: string }) => {
    if (settled.has(requestId)) throw new Error("Invalid requestId");
    settled.set(requestId, outcome);
  };
  const relayState = { attached: false, attaches: 0, uvpaa: [] as Array<boolean> };
  const relay: PasskeyRelay = {
    attach: async () => {
      relayState.attached = true;
      relayState.attaches += 1;
    },
    detach: async () => {
      relayState.attached = false;
    },
    completeGet: async (requestId, credential) => settle(requestId, { credential }),
    failGet: async (requestId, error) => settle(requestId, { error: error.name }),
    failCreate: async (requestId, error) => settle(requestId, { error: error.name }),
    completeIsUvpaa: async (_requestId, available) => void relayState.uvpaa.push(available),
    close: () => {},
  };
  const offers: Array<PreviewPasskeyRequest> = [];
  const withdrawn: Array<string> = [];
  const viewer: PasskeyViewer = {
    id: "viewer-1",
    offer: (request) => void offers.push(request),
    withdraw: (requestId) => void withdrawn.push(requestId),
  };
  let ids = 0;
  let changes = 0;
  const forwarding = new PasskeyForwarding({
    environmentId: "environment-1",
    relay,
    publicSuffix: (domain) => getPublicSuffix(domain, { allowPrivateDomains: true }),
    now: () => now,
    schedule: (run, milliseconds) => {
      const timer = { at: now + milliseconds, run, cancelled: false };
      timers.push(timer);
      return () => {
        timer.cancelled = true;
      };
    },
    newRequestId: () => `offer-${++ids}`,
    onChange: () => void changes++,
  });
  let relayRequests = 0;
  return {
    broker,
    site,
    page,
    tab,
    viewer,
    forwarding,
    relayState,
    offers,
    withdrawn,
    settled,
    changes: () => changes,
    /** The page calls `navigator.credentials.get()`; resolves to Chrome's id for the request. */
    get: async (details: string) => {
      const requestId = ++relayRequests;
      await forwarding.handle({ type: "get", requestId, details });
      return requestId;
    },
    respond: (
      request: PreviewPasskeyRequest,
      assertion: PreviewPasskeyAssertion,
      viewerId = viewer.id,
    ) =>
      forwarding.respond(viewerId, {
        type: "passkeyResponse",
        requestId: request.requestId,
        environmentId: request.environmentId,
        threadId: request.threadId,
        tabId: request.tabId,
        result: { outcome: "assertion", assertion },
      }),
    advance: async (milliseconds: number) => {
      now += milliseconds;
      for (const timer of timers.splice(0)) {
        if (timer.cancelled) continue;
        if (timer.at <= now) timer.run();
        else timers.push(timer);
      }
      // A fired timer queues its work behind whatever the forwarding is doing.
      await forwarding.revalidate();
    },
  };
};

describe("PasskeyForwarding", () => {
  it("offers an armed tab's sign-in to its viewer and hands the page an assertion the site verifies", async () => {
    const t = setup();
    expect(await t.forwarding.arm(t.tab, t.viewer)).toBe(true);
    expect(t.relayState.attached).toBe(true);
    expect(t.forwarding.isArmedFor(t.tab, t.viewer.id)).toBe(true);

    const requestId = await t.get(t.site.request());

    const [offer] = t.offers;
    expect(offer).toMatchObject({
      environmentId: "environment-1",
      threadId: "thread-1",
      tabId: "tab-1",
      origin: ORIGIN,
      rpId: RP_ID,
      allowCredentials: [t.broker.credentialId],
      userVerification: "required",
      timeoutMs: 60_000,
    });
    await t.respond(offer!, t.broker.assert(offer!));

    expect(t.site.verifies(t.settled.get(requestId)!.credential!)).toBe(true);
    // The same answer again is not a second sign-in: the request id is spent.
    await t.respond(offer!, t.broker.assert(offer!));
    expect(t.settled.size).toBe(1);

    // An assertion signed for another origin never reaches the page.
    const second = await t.get(t.site.request());
    const next = t.offers[1]!;
    await t.respond(next, t.broker.assert(next, { ...next, origin: "https://evil.example" }));
    expect(t.settled.get(second)).toEqual({ error: "NotAllowedError" });

    // Most sites send a challenge alone. Chrome then names no credential and no timeout, and
    // the site learns the account from the user handle.
    const bare = await t.get(
      t.site.request({ allowCredentials: [], userVerification: "preferred", timeout: undefined }),
    );
    const usernameless = t.offers[2]!;
    expect(usernameless).toMatchObject({
      allowCredentials: [],
      userVerification: "preferred",
      timeoutMs: 120_000,
    });
    await t.respond(usernameless, { ...t.broker.assert(usernameless), userHandle: "dXNlci0x" });
    const credential = t.settled.get(bare)!.credential!;
    expect(t.site.verifies(credential)).toBe(true);
    expect(JSON.parse(credential)).toMatchObject({ response: { userHandle: "dXNlci0x" } });
  });

  it.each<{
    readonly name: string;
    readonly arrange?: (t: ReturnType<typeof setup>) => void | Promise<unknown>;
    readonly details: (t: ReturnType<typeof setup>) => string;
  }>([
    {
      name: "a second tab or popup open in the profile",
      arrange: (t) => {
        t.page.exclusive = false;
      },
      details: (t) => t.site.request(),
    },
    {
      name: "a page other than the controlled tab's, such as a popup on another site",
      details: (t) => t.site.request({ rpId: "other.example" }, "https://other.example"),
    },
    {
      name: "a frame embedded by another site",
      details: (t) => t.site.request({}, ORIGIN, false),
    },
    {
      name: "a relying party that is not the page's site",
      details: (t) => t.site.request({ rpId: "bank.example" }),
    },
    {
      name: "a public suffix as the relying party",
      details: (t) => t.site.request({ rpId: "com" }),
    },
    {
      name: "a plain HTTP site",
      arrange: (t) => {
        t.page.document = { origin: "http://login.example.com", documentId: "document-1" };
      },
      details: (t) => t.site.request({}, "http://login.example.com"),
    },
    {
      name: "a tab whose control moved to another viewer",
      arrange: (t) => {
        t.page.controller = "viewer-2";
        t.page.generation += 1;
      },
      details: (t) => t.site.request(),
    },
    {
      name: "a request while another one waits",
      arrange: (t) => t.get(t.site.request()),
      details: (t) => t.site.request(),
    },
  ])("refuses $name without asking the viewer's computer", async ({ arrange, details }) => {
    const t = setup();
    await t.forwarding.arm(t.tab, t.viewer);
    await arrange?.(t);
    const offered = t.offers.length;

    const requestId = await t.get(details(t));

    expect(t.settled.get(requestId)).toEqual({ error: "NotAllowedError" });
    // An offer is the only thing that makes the viewer's computer prompt.
    expect(t.offers).toHaveLength(offered);
  });

  it("is armed only by the controlling viewer of a tab alone in its browser, and never by control itself", async () => {
    const t = setup();

    // Nothing armed: the proxy is not attached, and a request that still arrives is refused.
    expect(t.relayState.attaches).toBe(0);
    expect(t.settled.get(await t.get(t.site.request()))).toEqual({ error: "NotAllowedError" });

    const stranger: PasskeyViewer = { ...t.viewer, id: "viewer-2" };
    expect(await t.forwarding.arm(t.tab, stranger)).toBe(false);
    t.page.exclusive = false;
    expect(await t.forwarding.arm(t.tab, t.viewer)).toBe(false);
    expect(t.relayState.attaches).toBe(0);

    t.page.exclusive = true;
    expect(await t.forwarding.arm(t.tab, t.viewer)).toBe(true);
    await t.forwarding.handle({ type: "isUvpaa", requestId: 90 });
    await t.forwarding.handle({ type: "create", requestId: 91 });
    expect(t.relayState.uvpaa).toEqual([true]);
    expect(t.settled.get(91)).toEqual({ error: "NotSupportedError" });
    expect(t.offers).toEqual([]);
  });

  it("ignores another viewer's answer and still takes the armed viewer's", async () => {
    const t = setup();
    await t.forwarding.arm(t.tab, t.viewer);
    const requestId = await t.get(t.site.request());
    const offer = t.offers[0]!;

    await t.respond(offer, t.broker.assert(offer), "viewer-2");
    expect(t.settled.has(requestId)).toBe(false);

    await t.respond(offer, t.broker.assert(offer));
    expect(t.site.verifies(t.settled.get(requestId)!.credential!)).toBe(true);
  });

  it.each<{
    readonly name: string;
    readonly interrupt: (t: ReturnType<typeof setup>, requestId: number) => Promise<void>;
    readonly disarms: boolean;
    /** Chrome ended the request itself, so the server has nothing to refuse. */
    readonly endedByChrome?: boolean;
  }>([
    {
      name: "control passes to another viewer",
      interrupt: async (t) => {
        t.page.controller = "viewer-2";
        t.page.generation += 1;
        await t.forwarding.revalidate();
      },
      disarms: true,
    },
    {
      name: "the viewer disconnects",
      interrupt: async (t) => {
        t.page.controller = null;
        t.page.generation += 1;
        await t.forwarding.revalidate();
      },
      disarms: true,
    },
    {
      name: "the viewer releases and retakes control",
      interrupt: async (t) => {
        t.page.generation += 2;
        await t.forwarding.revalidate();
      },
      disarms: true,
    },
    {
      name: "a popup opens",
      interrupt: async (t) => {
        t.page.exclusive = false;
        await t.forwarding.revalidate();
      },
      disarms: true,
    },
    {
      name: "the viewer turns forwarding off",
      interrupt: (t) => t.forwarding.disarm(t.tab, t.viewer.id),
      disarms: true,
    },
    {
      name: "the tab navigates",
      interrupt: async (t) => {
        t.page.document = { origin: ORIGIN, documentId: "document-2" };
        await t.forwarding.navigated(t.tab);
      },
      disarms: false,
    },
    {
      name: "the page aborts the request",
      interrupt: (t, requestId) => t.forwarding.handle({ type: "canceled", requestId }),
      disarms: false,
      endedByChrome: true,
    },
    {
      name: "the request times out",
      interrupt: (t) => t.advance(60_000),
      disarms: false,
    },
  ])(
    "withdraws a waiting request when $name and discards a late answer",
    async ({ interrupt, disarms, endedByChrome }) => {
      const t = setup();
      await t.forwarding.arm(t.tab, t.viewer);
      const requestId = await t.get(t.site.request());
      const offer = t.offers[0]!;

      await interrupt(t, requestId);

      expect(t.withdrawn).toEqual([offer.requestId]);
      expect(t.settled.get(requestId)).toEqual(
        endedByChrome ? undefined : { error: "NotAllowedError" },
      );
      expect(t.relayState.attached).toBe(!disarms);
      expect(t.forwarding.isArmedFor(t.tab, t.viewer.id)).toBe(!disarms);

      // The viewer's computer finishes anyway; nothing reaches the page.
      await t.respond(offer, t.broker.assert(offer));
      expect(t.settled.get(requestId)?.credential).toBeUndefined();
    },
  );

  it("refuses an answer for a document the browser has already replaced", async () => {
    const t = setup();
    await t.forwarding.arm(t.tab, t.viewer);
    const requestId = await t.get(t.site.request());
    const offer = t.offers[0]!;

    // The navigation has committed in Chrome but its event has not reached the server.
    t.page.document = { origin: ORIGIN, documentId: "document-2" };
    await t.respond(offer, t.broker.assert(offer));

    expect(t.settled.get(requestId)).toEqual({ error: "NotAllowedError" });
  });
});

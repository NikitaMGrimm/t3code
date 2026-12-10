// @effect-diagnostics nodeBuiltinImport:off - The fake Windows authenticator and site sign and verify with real P-256 keys.
import * as NodeCrypto from "node:crypto";

import type { PreviewPasskeyRequest, PreviewPasskeyResult } from "@t3tools/contracts";
import { getPublicSuffix } from "tldts";
import { describe, expect, it } from "vite-plus/test";

import { makeForwardedPasskeyBroker } from "./ForwardedPasskeys.ts";
import { makeWindowsWebAuthn, type WindowsWebAuthnCalls } from "./WindowsWebAuthn.ts";

const ORIGIN = "https://login.example.com";
const RP_ID = "example.com";
const WINDOW = 0xabcdn;
const USER_CANCELLED = 0x80090036 | 0;

const sha256 = (data: Uint8Array | string) => NodeCrypto.createHash("sha256").update(data).digest();

/**
 * Stands in for webauthn.dll and the process heap. It reads its arguments out of memory by
 * address, at the offsets webauthn.h gives, as Windows would.
 */
const makeWindows = () => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const credentialId = NodeCrypto.randomBytes(16);
  const blocks = new Map<bigint, Buffer>();
  /** Blocks the module under test allocated, as opposed to the ones Windows returns. */
  const callerBlocks = new Set<bigint>();
  const assertions = new Map<bigint, Array<bigint>>();
  let nextAddress = 0x10000n;
  const alloc = (bytes: number) => {
    const address = nextAddress;
    nextAddress += 0x10000n;
    blocks.set(address, Buffer.alloc(bytes));
    return address;
  };
  const at = (address: bigint, bytes: number) => {
    for (const [base, block] of blocks) {
      const offset = Number(address - base);
      if (offset >= 0 && offset + bytes <= block.length) {
        return block.subarray(offset, offset + bytes);
      }
    }
    throw new Error(`Read outside allocated memory at ${address}.`);
  };
  const wideString = (address: bigint) => {
    let text = "";
    for (let offset = 0n; ; offset += 2n) {
      const unit = at(address + offset, 2).readUInt16LE();
      if (unit === 0) return text;
      text += String.fromCharCode(unit);
    }
  };

  const prompted = Promise.withResolvers<void>();
  const state = {
    /** Resolves once the Windows prompt is open. */
    prompted: prompted.promise,
    seen: [] as Array<Record<string, unknown>>,
    cancelled: [] as Array<bigint>,
    freedAssertions: 0,
    /** What the next ceremony does once the Windows prompt is open. */
    answer: "sign" as "sign" | "wait" | "other-rp" | "unverified" | "dismiss",
    release: undefined as ((hresult: number) => void) | undefined,
  };

  const sign = (rpId: string, clientDataJson: Buffer, flags: number) => {
    const authenticatorData = Buffer.concat([sha256(rpId), Buffer.from([flags, 0, 0, 0, 1])]);
    const signature = NodeCrypto.sign(
      "sha256",
      Buffer.concat([authenticatorData, sha256(clientDataJson)]),
      privateKey,
    );
    const parts: Array<bigint> = [];
    const place = (bytes: Buffer) => {
      const address = alloc(bytes.length);
      at(address, bytes.length).set(bytes);
      parts.push(address);
      return address;
    };
    // WEBAUTHN_ASSERTION, version 1.
    const assertion = alloc(72);
    const struct = at(assertion, 72);
    struct.writeUInt32LE(1, 0);
    struct.writeUInt32LE(authenticatorData.length, 4);
    struct.writeBigUInt64LE(place(authenticatorData), 8);
    struct.writeUInt32LE(signature.length, 16);
    struct.writeBigUInt64LE(place(signature), 24);
    struct.writeUInt32LE(1, 32);
    struct.writeUInt32LE(credentialId.length, 36);
    struct.writeBigUInt64LE(place(credentialId), 40);
    assertions.set(assertion, parts);
    return assertion;
  };

  const calls: WindowsWebAuthnCalls = {
    memory: {
      alloc: (bytes) => {
        const address = alloc(bytes);
        callerBlocks.add(address);
        return address;
      },
      write: (address, bytes) => void at(address, bytes.byteLength).set(bytes),
      read: (address, bytes) => Buffer.from(at(address, bytes)),
      free: (address) => {
        blocks.delete(address);
        callerBlocks.delete(address);
      },
    },
    apiVersion: () => 9,
    getCancellationId: (guid) => {
      at(guid, 16).fill(7);
      return 0;
    },
    cancelCurrentOperation: (guid) => {
      state.cancelled.push(guid);
      state.release?.(USER_CANCELLED);
      return 0;
    },
    getAssertion: async (windowHandle, rpIdAddress, clientData, options, assertionPointer) => {
      const clientDataStruct = at(clientData, 24);
      const clientDataJson = Buffer.from(
        at(clientDataStruct.readBigUInt64LE(8), clientDataStruct.readUInt32LE(4)),
      );
      const optionsStruct = at(options, 80);
      const credentials = optionsStruct.readBigUInt64LE(16);
      const allowed = Array.from({ length: optionsStruct.readUInt32LE(8) }, (_, index) => {
        const credential = at(credentials + BigInt(index * 24), 24);
        return {
          id: Buffer.from(at(credential.readBigUInt64LE(8), credential.readUInt32LE(4))).toString(
            "base64url",
          ),
          type: wideString(credential.readBigUInt64LE(16)),
        };
      });
      const rpId = wideString(rpIdAddress);
      state.seen.push({
        windowHandle,
        rpId,
        clientDataVersion: clientDataStruct.readUInt32LE(0),
        hashAlgorithm: wideString(clientDataStruct.readBigUInt64LE(16)),
        optionsVersion: optionsStruct.readUInt32LE(0),
        timeoutMs: optionsStruct.readUInt32LE(4),
        allowed,
        attachment: optionsStruct.readUInt32LE(40),
        userVerification: optionsStruct.readUInt32LE(44),
        cancellationId: Buffer.from(at(optionsStruct.readBigUInt64LE(72), 16)).toString("hex"),
      });
      prompted.resolve();
      if (state.answer === "dismiss") return USER_CANCELLED;
      if (state.answer === "wait") {
        return new Promise<number>((resolve) => {
          state.release = resolve;
        });
      }
      const assertion = sign(
        state.answer === "other-rp" ? "evil.example" : rpId,
        clientDataJson,
        state.answer === "unverified" ? 1 : 5,
      );
      at(assertionPointer, 8).writeBigUInt64LE(assertion);
      return 0;
    },
    freeAssertion: (assertion) => {
      state.freedAssertions += 1;
      for (const part of [assertion, ...(assertions.get(assertion) ?? [])]) blocks.delete(part);
      assertions.delete(assertion);
    },
  };

  return {
    state,
    calls,
    credentialId: credentialId.toString("base64url"),
    publicKey,
    /** Memory still allocated: the caller's own blocks and assertions it never handed back. */
    leaked: () => callerBlocks.size + assertions.size,
  };
};

const setup = (platform: "win32" | "linux" = "win32") => {
  const windows = makeWindows();
  const prompts: Array<{ readonly origin: string; readonly rpId: string }> = [];
  const asked = Promise.withResolvers<void>();
  const dialog = {
    answer: "agree" as "agree" | "wait",
    signal: undefined as AbortSignal | undefined,
    /** Resolves once the question is on screen. */
    asked: asked.promise,
  };
  const timers: Array<{ readonly milliseconds: number; readonly run: () => void }> = [];
  const broker = makeForwardedPasskeyBroker({
    authenticator:
      platform === "win32" ? async () => makeWindowsWebAuthn(windows.calls) : undefined,
    confirm: ({ origin, rpId }, signal) => {
      prompts.push({ origin, rpId });
      dialog.signal = signal;
      asked.resolve();
      if (dialog.answer === "agree") return Promise.resolve(WINDOW);
      // Like Electron's message box, an aborted dialog closes as if cancelled.
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(undefined), { once: true });
      });
    },
    publicSuffix: (domain) => getPublicSuffix(domain, { allowPrivateDomains: true }),
    schedule: (milliseconds, run) => {
      timers.push({ milliseconds, run });
      return () => {};
    },
    log: () => {},
  });
  const challenge = NodeCrypto.randomBytes(32).toString("base64url");
  const request = (override: Partial<PreviewPasskeyRequest> = {}): PreviewPasskeyRequest => ({
    requestId: "request-1",
    environmentId: "environment-1",
    threadId: "thread-1",
    tabId: "tab-1",
    origin: ORIGIN,
    rpId: RP_ID,
    challenge,
    allowCredentials: [windows.credentialId],
    userVerification: "preferred",
    timeoutMs: 60_000,
    ...override,
  });
  /** The relying party's check of what it would receive. */
  const siteAccepts = (result: PreviewPasskeyResult) => {
    if (result.outcome !== "assertion") return false;
    const clientDataJSON = Buffer.from(result.assertion.clientDataJSON, "base64url");
    const authenticatorData = Buffer.from(result.assertion.authenticatorData, "base64url");
    const clientData = JSON.parse(clientDataJSON.toString()) as Record<string, unknown>;
    return (
      result.assertion.credentialId === windows.credentialId &&
      clientData.type === "webauthn.get" &&
      clientData.origin === ORIGIN &&
      clientData.challenge === challenge &&
      authenticatorData.subarray(0, 32).equals(sha256(RP_ID)) &&
      NodeCrypto.verify(
        "sha256",
        Buffer.concat([authenticatorData, sha256(clientDataJSON)]),
        windows.publicKey,
        Buffer.from(result.assertion.signature, "base64url"),
      )
    );
  };
  return { windows, prompts, dialog, timers, broker, request, siteAccepts };
};

describe("forwarded passkeys on Windows", () => {
  it("asks the person, then signs with the app window and this computer's verified passkey", async () => {
    const { windows, prompts, broker, request, siteAccepts } = setup();

    const result = await broker.get(request());

    expect(siteAccepts(result)).toBe(true);
    expect(prompts).toEqual([{ origin: ORIGIN, rpId: RP_ID }]);
    expect(windows.state.seen).toEqual([
      {
        windowHandle: WINDOW,
        rpId: RP_ID,
        clientDataVersion: 1,
        hashAlgorithm: "SHA-256",
        optionsVersion: 3,
        timeoutMs: 60_000,
        allowed: [{ id: windows.credentialId, type: "public-key" }],
        // Platform authenticator, verification required although the site only preferred it.
        attachment: 1,
        userVerification: 1,
        cancellationId: "07".repeat(16),
      },
    ]);
    expect(windows.state.freedAssertions).toBe(1);
    expect(windows.leaked()).toBe(0);
  });

  it.each([
    ["a plain HTTP site", { origin: "http://login.example.com" }],
    ["an origin with a path", { origin: `${ORIGIN}/login` }],
    ["a relying party the site is not part of", { rpId: "example.org" }],
    ["a public suffix as relying party", { origin: "https://user.github.io", rpId: "github.io" }],
    ["a malformed challenge", { challenge: "not base64!" }],
    ["a malformed credential id", { allowCredentials: ["a"] }],
  ] satisfies ReadonlyArray<readonly [string, Partial<PreviewPasskeyRequest>]>)(
    "refuses %s without asking the person or Windows",
    async (_name, override) => {
      const { windows, prompts, broker, request } = setup();

      expect(await broker.get(request(override))).toEqual({ outcome: "refused", reason: "failed" });
      expect(prompts).toEqual([]);
      expect(windows.state.seen).toEqual([]);
    },
  );

  it("reports other platforms as unsupported without asking", async () => {
    const { prompts, broker, request } = setup("linux");

    expect(await broker.get(request())).toEqual({ outcome: "refused", reason: "unsupported" });
    expect(prompts).toEqual([]);
  });

  it("does not reach Windows when the person declines, and takes one request at a time", async () => {
    const { windows, prompts, dialog, broker, request } = setup();
    dialog.answer = "wait";

    const first = broker.get(request());
    await dialog.asked;
    expect(await broker.get(request({ requestId: "request-2" }))).toEqual({
      outcome: "refused",
      reason: "failed",
    });
    // Another request's id closes nothing.
    broker.cancel("request-2");
    expect(dialog.signal?.aborted).toBe(false);
    broker.cancel("request-1");

    expect(await first).toEqual({ outcome: "refused", reason: "declined" });
    expect(prompts).toHaveLength(1);
    expect(windows.state.seen).toEqual([]);
  });

  it.each([
    ["the request is withdrawn", "cancel"],
    ["the request runs out of time", "timeout"],
  ] as const)("closes the Windows prompt when %s", async (_name, how) => {
    const { windows, timers, broker, request } = setup();
    windows.state.answer = "wait";

    // The app's own clock is capped below a site's longer timeout.
    const pending = broker.get(request({ timeoutMs: 600_000 }));
    await windows.state.prompted;
    expect(windows.state.seen).toHaveLength(1);
    expect(timers.map((timer) => timer.milliseconds)).toEqual([120_000]);
    if (how === "cancel") broker.cancel("request-1");
    else timers[0]!.run();

    expect(await pending).toEqual({ outcome: "refused", reason: "declined" });
    expect(windows.state.cancelled).toHaveLength(1);
    expect(windows.leaked()).toBe(0);
  });

  it.each([
    ["the person dismisses the Windows prompt", "dismiss", "declined"],
    ["Windows answers for another relying party", "other-rp", "failed"],
    ["Windows did not verify the person", "unverified", "failed"],
  ] as const)("returns no assertion when %s", async (_name, answer, reason) => {
    const { windows, broker, request } = setup();
    windows.state.answer = answer;

    expect(await broker.get(request())).toEqual({ outcome: "refused", reason });
    expect(windows.leaked()).toBe(0);
  });
});

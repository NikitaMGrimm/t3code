import type { PreviewPasskeyAssertion, PreviewPasskeyRequest } from "@t3tools/contracts";

/**
 * The checks every party to a forwarded passkey sign-in makes for itself: the server before it
 * offers a request and before it hands an answer to the page, and the viewer's computer before
 * it asks the authenticator. Neither side takes the other's word for them.
 */

export const base64UrlToBytes = (value: string): Uint8Array<ArrayBuffer> | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(value) || value.length % 4 === 1) return null;
  return Uint8Array.from(atob(value.replaceAll("-", "+").replaceAll("_", "/")), (character) =>
    character.charCodeAt(0),
  );
};

export const bytesToBase64Url = (bytes: Uint8Array) =>
  btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");

/** HTTPS only, plus `http://localhost` for local test sites. Must be a bare serialized origin. */
export const forwardablePasskeyOrigin = (origin: string): URL | null => {
  if (!URL.canParse(origin)) return null;
  const url = new URL(origin);
  if (url.origin !== origin) return null;
  if (url.protocol === "https:") return url;
  return url.protocol === "http:" && url.hostname === "localhost" ? url : null;
};

const isIpAddress = (host: string) => host.startsWith("[") || /^[\d.]+$/.test(host);

/**
 * WebAuthn's rule: the RP ID is the origin's host or a registrable suffix of it. `publicSuffix`
 * is tldts' `getPublicSuffix` with private domains allowed, so `github.io` is no RP ID.
 * Related origins (`/.well-known/webauthn`) are not followed.
 */
export const passkeyRpIdMatchesOrigin = (
  origin: URL,
  rpId: string,
  publicSuffix: (domain: string) => string | null,
): boolean => {
  const host = origin.hostname;
  if (isIpAddress(host) || rpId.length === 0 || rpId !== rpId.toLowerCase()) return false;
  if (host === "localhost") return rpId === "localhost";
  if (rpId !== host && !host.endsWith(`.${rpId}`)) return false;
  return publicSuffix(rpId) !== rpId;
};

/** The exact bytes the authenticator signs over, in WebAuthn's serialization. */
export const passkeyClientDataJson = (
  request: Pick<PreviewPasskeyRequest, "origin" | "challenge">,
) =>
  new TextEncoder().encode(
    JSON.stringify({
      type: "webauthn.get",
      challenge: request.challenge,
      origin: request.origin,
      crossOrigin: false,
    }),
  );

const sameBytes = (left: Uint8Array, right: Uint8Array) =>
  left.length === right.length && left.every((byte, index) => byte === right[index]);

const USER_PRESENT = 0x01;
const USER_VERIFIED = 0x04;

/**
 * Says why an assertion does not answer this request, or `null` when it does. It cannot check
 * the signature, which only the site can, but it does check everything the signature covers.
 */
export const passkeyAssertionProblem = async (
  request: Pick<
    PreviewPasskeyRequest,
    "origin" | "rpId" | "challenge" | "allowCredentials" | "userVerification"
  >,
  assertion: PreviewPasskeyAssertion,
): Promise<string | null> => {
  const clientData = base64UrlToBytes(assertion.clientDataJSON);
  if (!clientData || !sameBytes(clientData, passkeyClientDataJson(request))) {
    return "The client data does not name this request's origin and challenge.";
  }
  const authenticatorData = base64UrlToBytes(assertion.authenticatorData);
  if (!authenticatorData || authenticatorData.length < 37) {
    return "The authenticator data is malformed.";
  }
  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(request.rpId)),
  );
  if (!sameBytes(authenticatorData.subarray(0, 32), rpIdHash)) {
    return "The authenticator answered for another relying party.";
  }
  const flags = authenticatorData[32] ?? 0;
  if ((flags & USER_PRESENT) === 0) return "The authenticator did not confirm a person.";
  if (request.userVerification === "required" && (flags & USER_VERIFIED) === 0) {
    return "The authenticator did not verify the person.";
  }
  if (
    request.allowCredentials.length > 0 &&
    !request.allowCredentials.includes(assertion.credentialId)
  ) {
    return "The site did not ask for this credential.";
  }
  if (!base64UrlToBytes(assertion.signature)) return "The signature is malformed.";
  if (assertion.userHandle !== undefined && !base64UrlToBytes(assertion.userHandle)) {
    return "The user handle is malformed.";
  }
  return null;
};

/** The `PublicKeyCredential` JSON Chrome hands to the page. */
export const passkeyCredentialJson = (assertion: PreviewPasskeyAssertion) =>
  JSON.stringify({
    id: assertion.credentialId,
    rawId: assertion.credentialId,
    type: "public-key",
    authenticatorAttachment: "platform",
    response: {
      clientDataJSON: assertion.clientDataJSON,
      authenticatorData: assertion.authenticatorData,
      signature: assertion.signature,
      ...(assertion.userHandle === undefined ? {} : { userHandle: assertion.userHandle }),
    },
    clientExtensionResults: {},
  });

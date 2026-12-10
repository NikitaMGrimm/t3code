import { Schema } from "effect";
import { PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Passkey forwarding: a page in the server's browser asks to sign in with a passkey, and the
 * viewer controlling that tab answers from its own computer's authenticator. The messages ride
 * the preview stream, which is already bound to one authenticated viewer of one tab.
 */

export const PREVIEW_PASSKEY_MAX_ALLOWED_CREDENTIALS = 64;

// Unpadded base64url, as WebAuthn's JSON forms use. Credential ids are at most 1023 bytes.
const Base64Url = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(4_096),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
);

const RequestId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));

export const PreviewPasskeyUserVerification = Schema.Literals([
  "required",
  "preferred",
  "discouraged",
]);
export type PreviewPasskeyUserVerification = typeof PreviewPasskeyUserVerification.Type;

/** One sign-in request, already validated by the server against the tab that made it. */
export const PreviewPasskeyRequest = Schema.Struct({
  /** Good for one answer, from the viewer it was sent to, within `timeoutMs`. */
  requestId: RequestId,
  environmentId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
  /** The committed origin of the tab's document, read from the browser and never from the page. */
  origin: Schema.String.check(Schema.isMaxLength(512)),
  rpId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(253)),
  challenge: Base64Url,
  /** Credential ids the site accepts; empty when any passkey for `rpId` may answer. */
  allowCredentials: Schema.Array(Base64Url).check(
    Schema.isMaxLength(PREVIEW_PASSKEY_MAX_ALLOWED_CREDENTIALS),
  ),
  userVerification: PreviewPasskeyUserVerification,
  /** A duration, since the server's clock and the viewer's need not agree. */
  timeoutMs: PositiveInt,
});
export type PreviewPasskeyRequest = typeof PreviewPasskeyRequest.Type;

/**
 * `clientDataJSON` is built where the key is, from the request's origin and challenge, because
 * the signature covers its exact bytes.
 */
export const PreviewPasskeyAssertion = Schema.Struct({
  credentialId: Base64Url,
  clientDataJSON: Base64Url,
  authenticatorData: Base64Url,
  signature: Base64Url,
  userHandle: Schema.optional(Base64Url),
});
export type PreviewPasskeyAssertion = typeof PreviewPasskeyAssertion.Type;

export const PreviewPasskeyResult = Schema.Union([
  Schema.Struct({ outcome: Schema.Literal("assertion"), assertion: PreviewPasskeyAssertion }),
  Schema.Struct({
    outcome: Schema.Literal("refused"),
    reason: Schema.Literals(["declined", "failed", "unsupported"]),
  }),
]);
export type PreviewPasskeyResult = typeof PreviewPasskeyResult.Type;

/** Part of the stream's `control` message, and only for a tab that can forward passkeys. */
export const PreviewStreamPasskeyState = Schema.Struct({
  /** This viewer armed forwarding and still holds control. */
  armed: Schema.Boolean,
  /** False while the tab's profile has another tab open; forwarding cannot be armed then. */
  exclusive: Schema.Boolean,
});
export type PreviewStreamPasskeyState = typeof PreviewStreamPasskeyState.Type;

/** Server to the viewer that armed forwarding. */
export const PreviewStreamPasskeyRequest = Schema.Struct({
  type: Schema.Literal("passkeyRequest"),
  ...PreviewPasskeyRequest.fields,
});
export type PreviewStreamPasskeyRequest = typeof PreviewStreamPasskeyRequest.Type;

/** The request ended without this viewer's answer, or before it arrived. */
export const PreviewStreamPasskeyRequestClosed = Schema.Struct({
  type: Schema.Literal("passkeyRequestClosed"),
  requestId: RequestId,
});
export type PreviewStreamPasskeyRequestClosed = typeof PreviewStreamPasskeyRequestClosed.Type;

/** Viewer to server. Arming is its own act: holding control, which can be granted unasked, is not enough. */
export const PreviewStreamArmPasskeys = Schema.Struct({
  type: Schema.Literal("armPasskeys"),
  armed: Schema.Boolean,
});
export type PreviewStreamArmPasskeys = typeof PreviewStreamArmPasskeys.Type;

/** Viewer to server. Echoes what the request named so the server can check it answers that request. */
export const PreviewStreamPasskeyResponse = Schema.Struct({
  type: Schema.Literal("passkeyResponse"),
  requestId: RequestId,
  environmentId: TrimmedNonEmptyString,
  threadId: TrimmedNonEmptyString,
  tabId: TrimmedNonEmptyString,
  result: PreviewPasskeyResult,
});
export type PreviewStreamPasskeyResponse = typeof PreviewStreamPasskeyResponse.Type;

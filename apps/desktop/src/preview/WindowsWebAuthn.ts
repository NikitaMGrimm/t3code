/**
 * `WebAuthNAuthenticatorGetAssertion` from Windows' webauthn.dll, the API Windows Hello answers.
 * Structures follow https://github.com/microsoft/webauthn/blob/master/webauthn.h for 64-bit
 * Windows. The call blocks until the person answers, so it runs on another thread; its
 * arguments therefore live in memory this module allocates, written and read by address.
 */

/** Native memory by address, so a test can stand in for the process heap. */
export interface WindowsWebAuthnMemory {
  /** Zero-filled. */
  readonly alloc: (bytes: number) => bigint;
  readonly write: (address: bigint, bytes: Uint8Array) => void;
  readonly read: (address: bigint, bytes: number) => Buffer;
  readonly free: (address: bigint) => void;
}

export interface WindowsGetAssertionInput {
  readonly windowHandle: bigint;
  readonly rpId: string;
  readonly clientDataJson: Uint8Array;
  /** Empty when any of this computer's passkeys for the relying party may answer. */
  readonly allowCredentialIds: ReadonlyArray<Uint8Array>;
  readonly timeoutMs: number;
}

export interface WindowsAssertion {
  readonly authenticatorData: Buffer;
  readonly signature: Buffer;
  readonly credentialId: Buffer;
  readonly userHandle: Buffer | undefined;
}

export type WindowsGetAssertionResult =
  | { readonly ok: true; readonly assertion: WindowsAssertion }
  | { readonly ok: false; readonly hresult: number };

export interface WindowsWebAuthn {
  readonly apiVersion: number;
  /** Aborting `signal` cancels the Windows prompt; the result is then a failed HRESULT. */
  readonly getAssertion: (
    input: WindowsGetAssertionInput,
    signal: AbortSignal,
  ) => Promise<WindowsGetAssertionResult>;
}

const CLIENT_DATA_VERSION = 1;
const CREDENTIAL_VERSION = 1;
// Version 3 is the first with a cancellation id, and nothing later is needed here.
const GET_ASSERTION_OPTIONS_VERSION = 3;
const AUTHENTICATOR_ATTACHMENT_PLATFORM = 1;
const USER_VERIFICATION_REQUIRED = 1;

const CLIENT_DATA_SIZE = 24;
const CREDENTIAL_SIZE = 24;
const GET_ASSERTION_OPTIONS_SIZE = 80;
const ASSERTION_SIZE = 72;
const GUID_SIZE = 16;
const POINTER_SIZE = 8;
/** Authenticator data and signatures are a few hundred bytes; refuse to read a wild length. */
const MAX_FIELD_BYTES = 64 * 1024;

const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");

export interface GetAssertionBlock {
  readonly image: Buffer;
  /** Offsets into the block of each argument. */
  readonly rpId: number;
  readonly clientData: number;
  readonly options: number;
  readonly assertionPointer: number;
  readonly cancellationId: number;
}

/** Lays out every argument of one call in one block that will sit at `base`. */
export const encodeGetAssertion = (input: WindowsGetAssertionInput, base: bigint) => {
  const parts: Array<{ readonly offset: number; readonly bytes: Uint8Array }> = [];
  let size = 0;
  const reserve = (bytes: number) => {
    const offset = size;
    size += Math.ceil(bytes / 8) * 8;
    return offset;
  };
  const place = (bytes: Uint8Array) => {
    const offset = reserve(bytes.byteLength);
    parts.push({ offset, bytes });
    return offset;
  };
  const clientData = reserve(CLIENT_DATA_SIZE);
  const options = reserve(GET_ASSERTION_OPTIONS_SIZE);
  const assertionPointer = reserve(POINTER_SIZE);
  const cancellationId = reserve(GUID_SIZE);
  const rpId = place(wide(input.rpId));
  const hashAlgorithm = place(wide("SHA-256"));
  const credentialType = place(wide("public-key"));
  const clientDataJson = place(input.clientDataJson);
  const credentials = reserve(CREDENTIAL_SIZE * input.allowCredentialIds.length);
  const credentialIds = input.allowCredentialIds.map((id) => place(id));

  const image = Buffer.alloc(size);
  for (const part of parts) image.set(part.bytes, part.offset);
  const address = (offset: number) => base + BigInt(offset);

  // WEBAUTHN_CLIENT_DATA
  image.writeUInt32LE(CLIENT_DATA_VERSION, clientData);
  image.writeUInt32LE(input.clientDataJson.byteLength, clientData + 4);
  image.writeBigUInt64LE(address(clientDataJson), clientData + 8);
  image.writeBigUInt64LE(address(hashAlgorithm), clientData + 16);

  // WEBAUTHN_CREDENTIAL[]
  for (const [index, id] of input.allowCredentialIds.entries()) {
    const credential = credentials + index * CREDENTIAL_SIZE;
    image.writeUInt32LE(CREDENTIAL_VERSION, credential);
    image.writeUInt32LE(id.byteLength, credential + 4);
    image.writeBigUInt64LE(address(credentialIds[index]!), credential + 8);
    image.writeBigUInt64LE(address(credentialType), credential + 16);
  }

  // WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS
  image.writeUInt32LE(GET_ASSERTION_OPTIONS_VERSION, options);
  image.writeUInt32LE(input.timeoutMs, options + 4);
  // CredentialList: count, then pointer.
  image.writeUInt32LE(input.allowCredentialIds.length, options + 8);
  if (input.allowCredentialIds.length > 0) {
    image.writeBigUInt64LE(address(credentials), options + 16);
  }
  // Extensions at 24 stay empty. Only this computer's own authenticator, and always verified.
  image.writeUInt32LE(AUTHENTICATOR_ATTACHMENT_PLATFORM, options + 40);
  image.writeUInt32LE(USER_VERIFICATION_REQUIRED, options + 44);
  // dwFlags, pwszU2fAppId and pbU2fAppId at 48, 56 and 64 stay zero.
  image.writeBigUInt64LE(address(cancellationId), options + 72);

  return {
    image,
    rpId,
    clientData,
    options,
    assertionPointer,
    cancellationId,
  } satisfies GetAssertionBlock;
};

/** Copies a WEBAUTHN_ASSERTION out of memory Windows owns. */
export const decodeAssertion = (
  memory: Pick<WindowsWebAuthnMemory, "read">,
  assertion: bigint,
): WindowsAssertion | null => {
  const struct = memory.read(assertion, ASSERTION_SIZE);
  const field = (lengthOffset: number, pointerOffset: number) => {
    const length = struct.readUInt32LE(lengthOffset);
    const pointer = struct.readBigUInt64LE(pointerOffset);
    if (length === 0) return Buffer.alloc(0);
    if (length > MAX_FIELD_BYTES || pointer === 0n) return null;
    return memory.read(pointer, length);
  };
  const authenticatorData = field(4, 8);
  const signature = field(16, 24);
  // The WEBAUTHN_CREDENTIAL that answered sits inline at 32.
  const credentialId = field(36, 40);
  const userHandle = field(56, 64);
  if (!authenticatorData || !signature || !credentialId || !userHandle) return null;
  if (authenticatorData.length === 0 || signature.length === 0 || credentialId.length === 0) {
    return null;
  }
  return {
    authenticatorData,
    signature,
    credentialId,
    userHandle: userHandle.length === 0 ? undefined : userHandle,
  };
};

export interface WindowsWebAuthnCalls {
  readonly memory: WindowsWebAuthnMemory;
  readonly apiVersion: () => number;
  /** Fills the GUID at `guid`; returns an HRESULT. */
  readonly getCancellationId: (guid: bigint) => number;
  readonly cancelCurrentOperation: (guid: bigint) => number;
  /** Blocks on another thread until Windows answers; resolves to an HRESULT. */
  readonly getAssertion: (
    windowHandle: bigint,
    rpId: bigint,
    clientData: bigint,
    options: bigint,
    assertionPointer: bigint,
  ) => Promise<number>;
  readonly freeAssertion: (assertion: bigint) => void;
}

const E_FAIL = 0x80004005 | 0;

export const makeWindowsWebAuthn = (calls: WindowsWebAuthnCalls): WindowsWebAuthn => ({
  apiVersion: calls.apiVersion(),
  getAssertion: async (input, signal) => {
    const { memory } = calls;
    const size = encodeGetAssertion(input, 0n).image.byteLength;
    const base = memory.alloc(size);
    if (base === 0n) return { ok: false, hresult: E_FAIL };
    const block = encodeGetAssertion(input, base);
    const address = (offset: number) => base + BigInt(offset);
    try {
      memory.write(base, block.image);
      const cancellationId = address(block.cancellationId);
      const idResult = calls.getCancellationId(cancellationId);
      if (idResult !== 0) return { ok: false, hresult: idResult };
      const cancel = () => void calls.cancelCurrentOperation(cancellationId);
      if (signal.aborted) return { ok: false, hresult: E_FAIL };
      signal.addEventListener("abort", cancel, { once: true });
      let hresult: number;
      try {
        hresult = await calls.getAssertion(
          input.windowHandle,
          address(block.rpId),
          address(block.clientData),
          address(block.options),
          address(block.assertionPointer),
        );
      } finally {
        signal.removeEventListener("abort", cancel);
      }
      const assertion = memory
        .read(address(block.assertionPointer), POINTER_SIZE)
        .readBigUInt64LE();
      if (assertion === 0n) return { ok: false, hresult: hresult === 0 ? E_FAIL : hresult };
      try {
        if (hresult !== 0) return { ok: false, hresult };
        const decoded = decodeAssertion(memory, assertion);
        return decoded ? { ok: true, assertion: decoded } : { ok: false, hresult: E_FAIL };
      } finally {
        calls.freeAssertion(assertion);
      }
    } finally {
      memory.free(base);
    }
  },
});

let loading: Promise<WindowsWebAuthn> | undefined;

/** Loads on first use: the library exists on Windows alone. */
export const loadWindowsWebAuthn = (): Promise<WindowsWebAuthn> =>
  (loading ??= import("ffi-rs").then(({ DataType, load, open }) => {
    const kernel32 = "t3-webauthn-kernel32";
    const webauthn = "t3-webauthn";
    open({ library: kernel32, path: "kernel32.dll" });
    open({ library: webauthn, path: "webauthn.dll" });
    const LMEM_ZEROINIT = 0x40;
    const move = (
      destination: bigint | Uint8Array,
      source: bigint | Uint8Array,
      bytes: number,
    ): void =>
      void load({
        library: kernel32,
        funcName: "RtlMoveMemory",
        retType: DataType.Void,
        paramsType: [
          typeof destination === "bigint" ? DataType.BigInt : DataType.U8Array,
          typeof source === "bigint" ? DataType.BigInt : DataType.U8Array,
          DataType.U64,
        ],
        paramsValue: [destination, source, bytes],
      });
    const hresult = (funcName: string, guid: bigint) =>
      load({
        library: webauthn,
        funcName,
        retType: DataType.I32,
        paramsType: [DataType.BigInt],
        paramsValue: [guid],
      });
    return makeWindowsWebAuthn({
      memory: {
        alloc: (bytes) =>
          load({
            library: kernel32,
            funcName: "LocalAlloc",
            retType: DataType.BigInt,
            paramsType: [DataType.U32, DataType.U64],
            paramsValue: [LMEM_ZEROINIT, bytes],
          }) as bigint,
        write: (address, bytes) => move(address, bytes, bytes.byteLength),
        read: (address, bytes) => {
          const copy = Buffer.alloc(bytes);
          move(copy, address, bytes);
          return copy;
        },
        free: (address) =>
          void load({
            library: kernel32,
            funcName: "LocalFree",
            retType: DataType.BigInt,
            paramsType: [DataType.BigInt],
            paramsValue: [address],
          }),
      },
      apiVersion: () =>
        load({
          library: webauthn,
          funcName: "WebAuthNGetApiVersionNumber",
          retType: DataType.U32,
          paramsType: [],
          paramsValue: [],
        }),
      getCancellationId: (guid) => hresult("WebAuthNGetCancellationId", guid),
      cancelCurrentOperation: (guid) => hresult("WebAuthNCancelCurrentOperation", guid),
      getAssertion: (windowHandle, rpId, clientData, options, assertionPointer) =>
        load({
          library: webauthn,
          funcName: "WebAuthNAuthenticatorGetAssertion",
          retType: DataType.I32,
          paramsType: [
            DataType.BigInt,
            DataType.BigInt,
            DataType.BigInt,
            DataType.BigInt,
            DataType.BigInt,
          ],
          paramsValue: [windowHandle, rpId, clientData, options, assertionPointer],
          runInNewThread: true,
        }),
      freeAssertion: (assertion) =>
        void load({
          library: webauthn,
          funcName: "WebAuthNFreeAssertion",
          retType: DataType.Void,
          paramsType: [DataType.BigInt],
          paramsValue: [assertion],
        }),
    });
  }));

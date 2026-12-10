import { PreviewPasskeyRequest, PreviewPasskeyResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as ForwardedPasskeys from "../../preview/ForwardedPasskeys.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

export const getForwardedPasskey = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FORWARDED_PASSKEY_GET_CHANNEL,
  payload: PreviewPasskeyRequest,
  result: PreviewPasskeyResult,
  handler: Effect.fn("desktop.ipc.forwardedPasskeys.get")(function* (request) {
    return yield* (yield* ForwardedPasskeys.ForwardedPasskeys).get(request);
  }),
});

export const cancelForwardedPasskey = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.FORWARDED_PASSKEY_CANCEL_CHANNEL,
  payload: Schema.String.check(Schema.isMaxLength(64)),
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.forwardedPasskeys.cancel")(function* (requestId) {
    yield* (yield* ForwardedPasskeys.ForwardedPasskeys).cancel(requestId);
  }),
});

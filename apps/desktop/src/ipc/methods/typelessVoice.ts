import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as TypelessVoice from "../../electron/TypelessVoice.ts";
import { makeIpcMethod } from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

export const getTypelessVoiceState = makeIpcMethod({
  channel: IpcChannels.TYPELESS_VOICE_GET_STATE_CHANNEL,
  payload: Schema.Void,
  result: Schema.Struct({
    installed: Schema.Boolean,
    available: Schema.Boolean,
    shortcut: Schema.NullOr(Schema.String),
  }),
  handler: () => Effect.sync(() => TypelessVoice.getTypelessVoiceState()),
});

export const startTypelessVoice = makeIpcMethod({
  channel: IpcChannels.TYPELESS_VOICE_START_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: () => Effect.promise(() => TypelessVoice.startTypelessVoice()),
});

export const stopTypelessVoice = makeIpcMethod({
  channel: IpcChannels.TYPELESS_VOICE_STOP_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: () => Effect.promise(() => TypelessVoice.stopTypelessVoice()),
});

export const cancelTypelessVoice = makeIpcMethod({
  channel: IpcChannels.TYPELESS_VOICE_CANCEL_CHANNEL,
  payload: Schema.Void,
  result: Schema.Boolean,
  handler: () => Effect.promise(() => TypelessVoice.cancelTypelessVoice()),
});

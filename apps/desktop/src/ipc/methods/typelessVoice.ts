import { TypelessVoiceActivitySchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Electron from "electron";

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
  result: Schema.NullOr(TypelessVoiceActivitySchema),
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
  payload: Schema.UndefinedOr(Schema.Struct({ heardEscape: Schema.optional(Schema.Boolean) })),
  result: Schema.Boolean,
  handler: (options) =>
    Effect.promise(() => TypelessVoice.cancelTypelessVoice(options?.heardEscape === true)),
});

export const getTypelessVoiceActivity = makeIpcMethod({
  channel: IpcChannels.TYPELESS_VOICE_GET_ACTIVITY_CHANNEL,
  payload: Schema.Void,
  result: TypelessVoiceActivitySchema,
  handler: () => Effect.sync(() => TypelessVoice.getTypelessVoiceActivity()),
});

export const watchTypelessVoice = makeIpcMethod({
  channel: IpcChannels.TYPELESS_VOICE_WATCH_CHANNEL,
  payload: Schema.Boolean,
  result: TypelessVoiceActivitySchema,
  handler: (watching, event) =>
    Effect.sync(() => {
      const renderer =
        event === undefined ? undefined : Electron.webContents.fromId(event.sender.id);
      return renderer === undefined
        ? TypelessVoice.getTypelessVoiceActivity()
        : TypelessVoice.watchTypelessVoice(renderer, watching);
    }),
});

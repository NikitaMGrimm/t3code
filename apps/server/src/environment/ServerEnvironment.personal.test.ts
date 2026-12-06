import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  ExecutionEnvironmentCapabilities,
  ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ServerEnvironment from "./ServerEnvironment.ts";

const layerEmptySecretStore = Layer.succeed(
  ServerSecretStore.ServerSecretStore,
  ServerSecretStore.ServerSecretStore.of({
    get: () => Effect.succeedNone,
    set: () => Effect.void,
    create: () => Effect.void,
    getOrCreateRandom: () => Effect.succeed(new Uint8Array()),
    remove: () => Effect.void,
  }),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("ServerEnvironmentLive", (it) => {
  it.effect("keeps externally managed servers decodable by official mobile clients", () =>
    Effect.gen(function* () {
      const descriptor = yield* Effect.gen(function* () {
        const environment = yield* ServerEnvironment.ServerEnvironment;
        return yield* environment.getDescriptor;
      }).pipe(
        Effect.provide(
          ServerEnvironment.layer.pipe(
            Layer.provide(layerEmptySecretStore),
            Layer.provide(ServerSettings.layerTest()),
            Layer.provide(
              ServerConfig.layerTest(process.cwd(), { prefix: "t3-server-environment-personal-" }),
            ),
            Layer.provide(
              ConfigProvider.layer(
                ConfigProvider.fromEnv({
                  env: { T3CODE_SELF_UPDATE_COMMAND: "/usr/local/bin/t3-update" },
                }),
              ),
            ),
          ),
        ),
        Effect.provideService(HostProcess.Arguments, ["node", "bin.mjs"]),
        Effect.provideService(HostProcess.IsExecutable, false),
        Effect.provideService(HostProcess.Platform, "linux"),
        Effect.provideService(HostProcess.Environment, {}),
      );
      // Official protocol-2 clients shipped before this fork accept only these update paths.
      const officialDescriptor = Schema.Struct({
        ...ExecutionEnvironmentDescriptor.fields,
        capabilities: Schema.Struct({
          ...ExecutionEnvironmentCapabilities.fields,
          serverSelfUpdate: Schema.optionalKey(
            Schema.Literals(["boot-service", "respawn", "desktop-managed"]),
          ),
        }),
      });
      const decoded = yield* Schema.decodeEffect(officialDescriptor)(descriptor);
      expect(decoded.capabilities.serverSelfUpdate).toBe("respawn");
      expect(decoded.capabilities.serverSelfUpdateProgress).toBeUndefined();
      expect(decoded.capabilities.serverUpdateThreadContinuation).toBeUndefined();
    }),
  );
});

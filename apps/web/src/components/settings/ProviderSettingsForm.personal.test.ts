import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { providerClients } from "./providerDriverMeta";
import { deriveProviderSettingsFields } from "./ProviderSettingsForm";

describe("ProviderSettingsForm helpers", () => {
  it("derives Antigravity gateway fields from the sign-in method", () => {
    const antigravity = providerClients.get(ProviderDriverKind.make("antigravity"));
    expect(antigravity).toBeDefined();
    const keysFor = (value?: unknown) =>
      deriveProviderSettingsFields(antigravity!, value).map((field) => field.key);

    expect(keysFor({ authMethod: "gateway" })).toEqual([
      "authMethod",
      "apiKey",
      "gatewayUrl",
      "binaryPath",
    ]);
    expect(keysFor()).toEqual([
      "authMethod",
      "apiKey",
      "gatewayUrl",
      "gcpProject",
      "gcpLocation",
      "binaryPath",
    ]);
  });
});

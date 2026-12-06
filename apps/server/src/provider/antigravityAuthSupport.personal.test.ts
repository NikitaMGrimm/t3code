import { describe, expect, it } from "@effect/vitest";

import {
  type AntigravityAuthConfig,
  type AntigravityProfile,
  buildAntigravityAcpSpawnInput,
} from "./antigravityAuthSupport.ts";

describe("Antigravity process environment", () => {
  const profile: AntigravityProfile = {
    platform: "linux",
    geminiHome: "/t3/userdata/providers/antigravity/profile",
    acpDirectory: "/t3/userdata/providers/antigravity/profile/antigravity-acp",
    tokenPath: "/t3/userdata/providers/antigravity/profile/antigravity-acp/acp_token.json",
    browserCommand: "managed-browser-helper",
  };

  it("passes the configured gateway and drops ambient gateway credentials", () => {
    const baseEnv = {
      PATH: "/usr/bin",
      AGY_ACP_ENABLE_GATEWAY_AUTH: "1",
      AGY_LLM_GATEWAY_URL: "https://ambient.example.com",
      AGY_LLM_GATEWAY_API_KEY: "ambient-key",
      AGY_GATEWAY_URL: "https://legacy.example.com",
      AGY_GATEWAY_API_KEY: "legacy-key",
      agy_llm_gateway_headers: '{"Authorization":"Bearer ambient"}',
      AGY_LLM_GATEWAY_CLIENT_CERT: "/ambient-cert.pem",
      AGY_LLM_GATEWAY_CLIENT_KEY: "/ambient-key.pem",
      AGY_LLM_GATEWAY_CA_CERT: "/ambient-ca.pem",
      AGY_LLM_GATEWAY_PROXY_URL: "http://proxy.example.com",
      AGY_LLM_GATEWAY_MODELS: "gemini-pro",
      AGY_LLM_GATEWAY_WIRE_PROTOCOL: "genai",
    };
    const spawnFor = (auth: AntigravityAuthConfig) =>
      buildAntigravityAcpSpawnInput({
        installation: { executablePath: "/release/acp" },
        profile,
        cwd: "/project",
        baseEnv,
        auth,
      }).env ?? {};
    const gateway = {
      authMethod: "gateway",
      apiKey: "gateway-secret",
      gcpProject: "",
      gcpLocation: "",
      gatewayUrl: "https://gateway.example.com",
    } as const;

    const withKey = spawnFor(gateway);
    expect(withKey.AGY_ACP_ENABLE_GATEWAY_AUTH).toBe("1");
    expect(withKey.AGY_LLM_GATEWAY_URL).toBe("https://gateway.example.com");
    expect(withKey.AGY_LLM_GATEWAY_API_KEY).toBe("gateway-secret");
    expect(withKey.AGY_GATEWAY_URL).toBeUndefined();
    expect(withKey.AGY_GATEWAY_API_KEY).toBeUndefined();
    expect(withKey.agy_llm_gateway_headers).toBeUndefined();
    expect(withKey.AGY_LLM_GATEWAY_CLIENT_CERT).toBeUndefined();
    expect(withKey.AGY_LLM_GATEWAY_CLIENT_KEY).toBeUndefined();
    expect(withKey.AGY_LLM_GATEWAY_CA_CERT).toBeUndefined();
    expect(withKey.AGY_LLM_GATEWAY_PROXY_URL).toBeUndefined();
    expect(withKey.AGY_LLM_GATEWAY_MODELS).toBe("gemini-pro");
    expect(withKey.AGY_LLM_GATEWAY_WIRE_PROTOCOL).toBe("genai");
    expect(withKey.GEMINI_API_KEY).toBeUndefined();

    const withoutKey = spawnFor({ ...gateway, apiKey: "" });
    expect(withoutKey.AGY_LLM_GATEWAY_URL).toBe("https://gateway.example.com");
    expect(withoutKey.AGY_LLM_GATEWAY_API_KEY).toBeUndefined();

    const otherMethod = spawnFor({ ...gateway, authMethod: "oauth-personal" });
    expect(otherMethod.AGY_ACP_ENABLE_GATEWAY_AUTH).toBeUndefined();
    expect(otherMethod.AGY_LLM_GATEWAY_URL).toBeUndefined();
    expect(otherMethod.AGY_LLM_GATEWAY_API_KEY).toBeUndefined();
  });
});

import { describe, expect, it } from "@effect/vitest";

import { matchesServerUpdateReadyEvent } from "./server.ts";

describe("server state projection", () => {
  it("requires external updates to reconnect on the requested version", () => {
    const result = { targetVersion: "0.0.31", method: "respawn" as const };
    const ready = (serverVersion: string) =>
      ({
        version: 1 as const,
        sequence: 1,
        type: "ready" as const,
        payload: { at: "2026-10-07T00:00:00.000Z", environment: { serverVersion } },
      }) as Parameters<typeof matchesServerUpdateReadyEvent>[1];
    expect(matchesServerUpdateReadyEvent(result, ready("0.0.30"))).toBe(false);
    expect(matchesServerUpdateReadyEvent(result, ready("0.0.31"))).toBe(true);
  });
});

import { EnvironmentId, type ServerSelfUpdateCapability } from "@t3tools/contracts";
import type { PersonalUpdateStatus } from "@t3tools/shared/personalUpdate";
import { describe, expect, it } from "vite-plus/test";

import {
  collectChannelSwitchTargets,
  collectPublishedPersonalServerUpdateTargets,
  isPublishedPersonalServerUpdateTarget,
  resolvePersonalUpdateTargetVersion,
  type UpdateEverythingMachine,
} from "./updateEverything.logic";

function machine(
  id: string,
  serverVersion: string,
  selfUpdate: ServerSelfUpdateCapability | undefined,
  overrides: Partial<UpdateEverythingMachine> = {},
): UpdateEverythingMachine {
  return {
    environmentId: EnvironmentId.make(id),
    label: id,
    serverConfig: {
      environment: {
        environmentId: EnvironmentId.make(id),
        label: id,
        platform: { os: "linux", arch: "x64" },
        serverVersion,
        capabilities: {
          repositoryIdentity: true,
          ...(selfUpdate ? { serverSelfUpdate: selfUpdate } : {}),
          ...(selfUpdate === "desktop-managed"
            ? { desktopAppUpdate: true, desktopAppChannelSwitch: true }
            : {}),
        },
      },
      settings: { continueThreadsAfterServerUpdate: false },
    },
    connected: true,
    hostedByThisApp: false,
    canMaintain: true,
    updateState: { status: "idle" },
    ...overrides,
  };
}

describe("personal track switches", () => {
  it("moves servers only to a release the personal feed published", () => {
    const nightly = {
      channel: "nightly" as const,
      version: "0.1.4-nightly.20261027.3796",
      databaseMigration: 72,
    };
    const { targets } = collectChannelSwitchTargets(
      ["service", "managed-vps", "other-desktop"].map((id, index) => {
        const base = machine(
          id,
          "0.1.2",
          (["boot-service", "respawn", "desktop-managed"] as const)[index],
        );
        return {
          ...base,
          serverConfig: {
            ...base.serverConfig!,
            environment: { ...base.serverConfig!.environment, databaseMigration: 70 },
          },
        };
      }),
      nightly,
    );
    const feed = (releasedVersion: string | null): PersonalUpdateStatus => ({
      schema: 1,
      phase: "ready",
      upstreamTag: "v0.1.4-nightly.20261027.1",
      conflicts: [],
      runUrl: "https://github.com/NikitaMGrimm/t3code/actions/runs/123",
      releasedVersion,
    });
    const moved = (status: PersonalUpdateStatus | null) =>
      targets
        .filter((target) => isPublishedPersonalServerUpdateTarget(target, status))
        .map((target) => target.serverLabel);

    expect(targets.map((target) => target.serverLabel)).toEqual([
      "service",
      "managed-vps",
      "other-desktop",
    ]);
    // npm's official release is absent from the fork; only the desktop app feed can move.
    expect(moved(null)).toEqual(["other-desktop"]);
    expect(moved(feed("0.1.4-nightly.20261027.3800"))).toEqual(["other-desktop"]);
    expect(moved(feed(nightly.version))).toEqual(["service", "managed-vps", "other-desktop"]);
  });
});

describe("personal Update everything releases", () => {
  const current = "0.0.46-nightly.20261008.100";
  const published = "0.0.46-nightly.20261012.200";
  const status: PersonalUpdateStatus = {
    schema: 1,
    phase: "ready",
    upstreamTag: "v0.0.46-nightly.20261012.1",
    conflicts: [],
    runUrl: "https://github.com/NikitaMGrimm/t3code/actions/runs/123",
    releasedVersion: published,
  };

  it("uses the latest published personal release on web and keeps the local desktop target", () => {
    expect(resolvePersonalUpdateTargetVersion(null, current, status)).toBe(published);
    expect(resolvePersonalUpdateTargetVersion(current, current, status)).toBe(current);
    expect(resolvePersonalUpdateTargetVersion(null, current, null)).toBe(current);
  });

  it.each(["ready", "building", "conflict", "failed"] as const)(
    "offers the previous published release during %s without requiring npm publication",
    (phase) => {
      const feed = { ...status, phase };
      const target = resolvePersonalUpdateTargetVersion(null, current, feed);
      const servers = collectPublishedPersonalServerUpdateTargets(
        [
          machine("service", current, "boot-service"),
          machine("managed-vps", current, "respawn"),
          machine("other-desktop", current, "desktop-managed"),
          machine("local-wsl", current, "desktop-managed", { hostedByThisApp: true }),
          machine("stable-service", "0.0.45", "boot-service"),
          machine("manual-npm", current, undefined),
        ],
        target,
        feed,
      );
      expect(servers.map((server) => server.serverLabel)).toEqual([
        "service",
        "managed-vps",
        "other-desktop",
      ]);
      expect(servers.every((server) => server.targetVersion === published)).toBe(true);
    },
  );

  it("does not offer unpublished server archives while desktop targets keep their own feed", () => {
    const machines = [
      machine("service", current, "boot-service"),
      machine("managed-vps", current, "respawn"),
      machine("other-desktop", current, "desktop-managed"),
    ];
    for (const feed of [null, { ...status, releasedVersion: null }, status]) {
      expect(
        collectPublishedPersonalServerUpdateTargets(
          machines,
          "0.0.46-nightly.20261012.300",
          feed,
        ).map((server) => server.serverLabel),
      ).toEqual(["other-desktop"]);
    }
  });
});

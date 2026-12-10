// @effect-diagnostics nodeBuiltinImport:off globalTimers:off - Hands a real file on disk to a real desktop browser; a fake timer holds a profile removal open.
import * as NodeEvents from "node:events";
import * as NodePath from "node:path";

import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";
import { chromium, type Browser, type BrowserContext, type BrowserType } from "playwright-core";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { ServerBrowserContexts } from "./ServerBrowserContexts.ts";

const launches = vi.hoisted(() => ({
  launch: vi.fn<BrowserType["launch"]>(),
  persistent: vi.fn<BrowserType["launchPersistentContext"]>(),
  mkdir: vi.fn().mockResolvedValue(undefined),
  rm: vi.fn().mockResolvedValue(undefined),
  readFile: vi.fn<(path: string) => Promise<string>>(),
  writeFile: vi.fn().mockResolvedValue(undefined),
}));
vi.spyOn(chromium, "launch").mockImplementation(launches.launch);
vi.spyOn(chromium, "launchPersistentContext").mockImplementation(launches.persistent);
vi.mock("node:fs/promises", () => ({
  mkdir: launches.mkdir,
  rm: launches.rm,
  readFile: launches.readFile,
  writeFile: launches.writeFile,
}));

const makeContext = () => {
  const events = new NodeEvents.EventEmitter();
  let closed = false;
  return {
    on: vi.fn((event: string, listener: () => void) => events.on(event, listener)),
    pages: vi.fn(() => []),
    newPage: vi.fn(async () => ({ once: vi.fn() })),
    isClosed: () => closed,
    close: vi.fn(async () => {
      if (!closed) {
        closed = true;
        events.emit("close");
      }
    }),
  };
};

const makeBrowser = () => {
  const events = new NodeEvents.EventEmitter();
  const contexts: ReturnType<typeof makeContext>[] = [];
  return {
    created: contexts,
    contexts: () => contexts.filter((context) => !context.isClosed()),
    on: vi.fn((event: string, listener: () => void) => events.on(event, listener)),
    newContext: vi.fn(async () => {
      const context = makeContext();
      contexts.push(context);
      return context as unknown as BrowserContext;
    }),
    close: vi.fn(async () => {
      for (const context of contexts) await context.close();
      events.emit("disconnected");
    }),
  };
};

const options = () => ({
  profilesDir: "/test/profiles",
  executable: vi.fn(async () => "/test/chromium"),
  env: {},
  chrome: { version: "157.0.8103.78", platform: "linux" as NodeJS.Platform },
});

const withLauncher = () => {
  const release = vi.fn(async () => {});
  return {
    release,
    configuration: {
      ...options(),
      launcher: vi.fn(async (executable: string) => ({ path: `${executable}-launcher`, release })),
    },
  };
};

beforeEach(() => {
  launches.launch.mockReset();
  launches.persistent.mockReset();
  launches.mkdir.mockClear();
  launches.rm.mockClear();
  launches.readFile.mockReset();
  launches.readFile.mockRejectedValue(Object.assign(new Error("missing"), { code: "ENOENT" }));
});

describe("ServerBrowserContexts", () => {
  it("closes the shared browser only after it holds no context for the idle period", async () => {
    vi.useFakeTimers();
    try {
      const first = makeBrowser();
      const second = makeBrowser();
      launches.launch
        .mockResolvedValueOnce(first as unknown as Browser)
        .mockResolvedValueOnce(second as unknown as Browser);
      const pool = new ServerBrowserContexts({ ...options(), idleBrowserMs: 10 });
      const agent = await pool.contextFor("default", "agent");
      await pool.scratchPage();
      await agent.close();
      await vi.advanceTimersByTimeAsync(10);
      expect(first.close).not.toHaveBeenCalled();
      await first.created[1]!.close();
      await vi.advanceTimersByTimeAsync(9);
      const next = await pool.contextFor("default", "next");
      await vi.advanceTimersByTimeAsync(10);
      expect(first.close).not.toHaveBeenCalled();
      await next.close();
      await vi.advanceTimersByTimeAsync(10);
      expect(first.close).toHaveBeenCalledOnce();
      await pool.contextFor("default", "later");
      expect(launches.launch).toHaveBeenCalledTimes(2);
      expect(second.newContext).toHaveBeenCalledOnce();
      await pool.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("lazily shares one browser across concurrent isolated sessions and reuses each context", async () => {
    const browser = makeBrowser();
    const launch = Promise.withResolvers<Browser>();
    const started = Promise.withResolvers<void>();
    launches.launch.mockImplementation(() => {
      started.resolve();
      return launch.promise;
    });
    const { configuration, release } = withLauncher();
    const pool = new ServerBrowserContexts(configuration);
    expect(configuration.executable).not.toHaveBeenCalled();
    const first = pool.contextFor("default", "agent-a");
    const again = pool.contextFor("default", "agent-a");
    const second = pool.contextFor("default", "agent-b");
    const incognito = pool.contextFor(INCOGNITO_BROWSER_PROFILE_ID);
    await started.promise;
    // Playwright may retry the same path until the launch settles.
    expect(release).not.toHaveBeenCalled();
    launch.resolve(browser as unknown as Browser);
    const [a, reused, b, privateContext] = await Promise.all([first, again, second, incognito]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(a).toBe(reused);
    expect(new Set([a, b, privateContext]).size).toBe(3);
    expect(launches.launch).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ executablePath: "/test/chromium-launcher" }),
    );
    expect(launches.persistent).not.toHaveBeenCalled();
    expect(browser.newContext).toHaveBeenCalledWith({
      viewport: { width: 1280, height: 800 },
      deviceScaleFactor: 2,
    });
    await pool.close();
    expect(browser.close).toHaveBeenCalledTimes(1);
    for (const context of browser.created) expect(context.close).toHaveBeenCalled();
  });

  it("keeps human profiles persistent without sharing their storage with agents", async () => {
    const human = makeContext();
    const browser = makeBrowser();
    launches.persistent.mockResolvedValue(human as unknown as BrowserContext);
    launches.launch.mockResolvedValue(browser as unknown as Browser);
    const { configuration, release } = withLauncher();
    const pool = new ServerBrowserContexts(configuration);
    const persistent = await pool.contextFor("work/team");
    expect(await pool.contextFor("work/team")).toBe(persistent);
    expect(await pool.contextFor("work/team", "agent")).not.toBe(persistent);
    expect(launches.persistent).toHaveBeenCalledExactlyOnceWith(
      "/test/profiles/work%2Fteam",
      expect.objectContaining({ chromiumSandbox: true, executablePath: "/test/chromium-launcher" }),
    );
    expect(release).toHaveBeenCalledTimes(2);
    expect(launches.mkdir).toHaveBeenCalledWith("/test/profiles/work%2Fteam", { recursive: true });
    await pool.close();
    expect(human.close).toHaveBeenCalledTimes(1);
  });

  it("clears a profile by closing its open context before deleting its storage", async () => {
    const human = makeContext();
    const browser = makeBrowser();
    launches.persistent.mockResolvedValue(human as unknown as BrowserContext);
    launches.launch.mockResolvedValue(browser as unknown as Browser);
    const onContextClose = vi.fn();
    const pool = new ServerBrowserContexts({ ...options(), onContextClose });
    const persistent = await pool.contextFor("work/team");
    const agent = await pool.contextFor("work/team", "agent");
    launches.rm.mockImplementationOnce(async () => {
      expect(human.close).toHaveBeenCalledTimes(1);
    });
    await pool.clearProfile("work/team");
    expect(onContextClose).toHaveBeenCalledExactlyOnceWith(persistent);
    expect(launches.rm).toHaveBeenCalledExactlyOnceWith("/test/profiles/work%2Fteam", {
      recursive: true,
      force: true,
    });
    expect(await pool.contextFor("work/team", "agent")).toBe(agent);
    expect(browser.created[0]?.close).not.toHaveBeenCalled();
    launches.persistent.mockResolvedValue(makeContext() as unknown as BrowserContext);
    expect(await pool.contextFor("work/team")).not.toBe(persistent);
    await pool.clearProfile("never-opened");
    expect(launches.rm).toHaveBeenLastCalledWith("/test/profiles/never-opened", {
      recursive: true,
      force: true,
    });
    await pool.close();
  });

  it("close waits for an in-flight profile clear to finish", async () => {
    vi.useFakeTimers();
    try {
      launches.persistent.mockResolvedValue(makeContext() as unknown as BrowserContext);
      const pool = new ServerBrowserContexts(options());
      await pool.contextFor("work-team");
      const order: string[] = [];
      launches.rm.mockImplementationOnce(async () => {
        // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- fake timer, advanced below; lets close() settle first if it does not wait for the clear
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push("removed");
      });
      const clearing = pool.clearProfile("work-team");
      const closing = pool.close().then(() => order.push("closed"));
      await vi.advanceTimersByTimeAsync(10);
      await Promise.all([clearing, closing]);
      expect(order).toEqual(["removed", "closed"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never launches a profile queued behind a clear once the pool is closing", async () => {
    launches.persistent.mockResolvedValue(makeContext() as unknown as BrowserContext);
    const configuration = options();
    const pool = new ServerBrowserContexts(configuration);
    await pool.contextFor("work-team");
    const clearing = pool.clearProfile("work-team");
    const reopening = pool.contextFor("work-team");
    const closing = pool.close();
    await expect(reopening).rejects.toThrow("The preview browser is closed.");
    await Promise.all([clearing, closing]);
    expect(configuration.executable).toHaveBeenCalledOnce();
    expect(launches.mkdir).toHaveBeenCalledOnce();
    expect(launches.persistent).toHaveBeenCalledOnce();
  });

  it("launches full Chrome only for a named profile whose engine file asks for it", async () => {
    launches.persistent.mockImplementation(async () => makeContext() as unknown as BrowserContext);
    launches.readFile.mockImplementation(async (path) => {
      if (path === NodePath.join("/test/engines", "work%2Fteam.json")) return '{"engine":"chrome"}';
      if (path === NodePath.join("/test/engines", "broken.json")) return '{"engine":"firefox"}';
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });
    const executable = vi.fn(async (engine: string) => `/test/${engine}`);
    const pool = new ServerBrowserContexts({
      ...options(),
      executable,
      profileEnginesDir: "/test/engines",
      passkeyRelayDir: "/test/relay",
    });
    await pool.contextFor("work/team");
    await pool.contextFor("personal");
    await pool.contextFor("default");
    expect(launches.persistent.mock.calls.map((call) => call[1]?.executablePath)).toEqual([
      "/test/chrome",
      "/test/chrome-headless-shell",
      "/test/chrome-headless-shell",
    ]);
    // Every engine keeps the sandbox, and only full Chrome loads the passkey relay extension.
    const relay = ["--load-extension=/test/relay", "--disable-extensions-except=/test/relay"];
    for (const [index, call] of launches.persistent.mock.calls.entries()) {
      expect(call[1]).toMatchObject({ chromiumSandbox: true });
      expect(call[1]?.args?.filter((argument) => relay.includes(argument))).toEqual(
        index === 0 ? relay : [],
      );
    }
    expect(launches.writeFile.mock.calls.map((call) => call[0])).toEqual([
      NodePath.join("/test/relay", "manifest.json"),
      NodePath.join("/test/relay", "relay.js"),
    ]);
    await expect(pool.contextFor("broken")).rejects.toThrow("Invalid browser profile engine");
    expect(launches.persistent).toHaveBeenCalledTimes(3);
    await pool.close();
  });

  it.each([undefined, "default"])(
    "never retries a failed %s launch with the sandbox disabled",
    async (profile) => {
      const launch = profile ? launches.persistent : launches.launch;
      launch.mockRejectedValue(new Error("sandbox unavailable"));
      const pool = new ServerBrowserContexts(options());
      await expect(pool.contextFor(profile ?? INCOGNITO_BROWSER_PROFILE_ID)).rejects.toThrow(
        "sandbox unavailable",
      );
      expect(launch).toHaveBeenCalledTimes(1);
      expect(
        profile ? launches.persistent.mock.calls[0]?.[1] : launches.launch.mock.calls[0]?.[0],
      ).toMatchObject({ chromiumSandbox: true });
      await pool.close();
    },
  );

  it("retries a failed startup on a later request with sandboxing still enabled", async () => {
    const browser = makeBrowser();
    launches.launch
      .mockRejectedValueOnce(new Error("executable unavailable"))
      .mockResolvedValue(browser as unknown as Browser);
    const pool = new ServerBrowserContexts(options());
    await expect(pool.contextFor("default", "agent")).rejects.toThrow("executable unavailable");
    await pool.contextFor("default", "agent");
    expect(launches.launch).toHaveBeenCalledTimes(2);
    expect(launches.launch).toHaveBeenLastCalledWith(
      expect.objectContaining({ chromiumSandbox: true }),
    );
    await pool.close();
  });
  it("routes only a named profile's listed hosts and domains through its proxy and refuses an invalid route", async () => {
    const routes: Record<string, string> = {
      "uni.json": JSON.stringify({
        hosts: ["campus.example.edu"],
        domains: ["uni-heidelberg.de"],
        socksPort: 1080,
      }),
      "broken.json": JSON.stringify({ hosts: ["*.example.edu"], socksPort: 1080 }),
    };
    launches.readFile.mockImplementation(async (file: string) => {
      const route = Object.entries(routes).find(([name]) => file.endsWith(name));
      if (route) return route[1];
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });
    launches.persistent.mockImplementation(async () => makeContext() as unknown as BrowserContext);
    const pool = new ServerBrowserContexts({ ...options(), profileRoutesDir: "/test/routes" });
    await pool.contextFor("uni");
    await pool.contextFor("social");
    await expect(pool.contextFor("broken")).rejects.toThrow("Invalid browser profile route");
    expect(launches.persistent).toHaveBeenCalledTimes(2);
    const pacArguments = launches.persistent.mock.calls.map(([, launch]) =>
      launch?.args?.find((argument) => argument.startsWith("--proxy-pac-url=")),
    );
    expect(pacArguments[1]).toBeUndefined();
    const pac = Buffer.from(pacArguments[0]!.split("base64,")[1]!, "base64").toString();
    const findProxy = new Function(`${pac}; return FindProxyForURL;`)() as (
      url: string,
      host: string,
    ) => string;
    const route = (host: string) => findProxy(`https://${host}/`, host);
    expect(route("campus.example.edu")).toBe("SOCKS5 127.0.0.1:1080");
    expect(route("CAMPUS.example.edu.")).toBe("SOCKS5 127.0.0.1:1080");
    expect(route("other.campus.example.edu")).toBe("DIRECT");
    expect(route("uni-heidelberg.de")).toBe("SOCKS5 127.0.0.1:1080");
    expect(route("m365.urz.uni-heidelberg.de")).toBe("SOCKS5 127.0.0.1:1080");
    expect(route("evil-uni-heidelberg.de")).toBe("DIRECT");
    expect(route("uni-heidelberg.de.example.com")).toBe("DIRECT");
    await pool.close();
  });

  it("gives a named profile with both a route and full Chrome its proxy and the passkey relay", async () => {
    launches.readFile.mockImplementation(async (file: string) => {
      if (file === NodePath.join("/test/routes", "uni.json")) {
        return JSON.stringify({ hosts: ["campus.example.edu"], socksPort: 1080 });
      }
      if (file === NodePath.join("/test/engines", "uni.json")) return '{"engine":"chrome"}';
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    });
    launches.persistent.mockImplementation(async () => makeContext() as unknown as BrowserContext);
    const pool = new ServerBrowserContexts({
      ...options(),
      executable: vi.fn(async (engine: string) => `/test/${engine}`),
      profileRoutesDir: "/test/routes",
      profileEnginesDir: "/test/engines",
      passkeyRelayDir: "/test/relay",
    });
    await pool.contextFor("uni");
    const launch = launches.persistent.mock.calls[0]?.[1];
    expect(launch?.executablePath).toBe("/test/chrome");
    expect(launch?.args).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^--proxy-pac-url=/),
        "--load-extension=/test/relay",
        "--disable-extensions-except=/test/relay",
      ]),
    );
    await pool.close();
  });
});

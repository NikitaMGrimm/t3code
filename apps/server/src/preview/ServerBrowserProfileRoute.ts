import { DEFAULT_BROWSER_PROFILE_ID, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";

const dnsName =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

const names = (value: unknown, key: string): readonly string[] => {
  const list = value === undefined ? [] : value;
  if (
    !Array.isArray(list) ||
    list.length > 64 ||
    list.some((name) => typeof name !== "string" || !dnsName.test(name))
  ) {
    throw new Error(`Invalid browser profile route ${key}. Use lowercase DNS names.`);
  }
  return list;
};

/**
 * Builds the Chromium argument that sends a named profile's listed hosts and domains through a
 * local SOCKS5 proxy, such as one that tunnels into a University network, and leaves all other
 * hosts direct. `hosts` match exactly; `domains` match the name and all of its subdomains.
 */
export function profileRouteArgument(profileId: string, value: unknown): string {
  if (profileId === DEFAULT_BROWSER_PROFILE_ID || profileId === INCOGNITO_BROWSER_PROFILE_ID) {
    throw new Error("Browser profile routes require a named profile.");
  }
  if (!value || typeof value !== "object" || !("socksPort" in value)) {
    throw new Error("Browser profile routes require a local SOCKS port.");
  }
  const route = value as { hosts?: unknown; domains?: unknown; socksPort: unknown };
  const hosts = names(route.hosts, "hosts");
  const domains = names(route.domains, "domains");
  const { socksPort } = route;
  if (hosts.length + domains.length === 0) {
    throw new Error("Browser profile routes require at least one host or domain.");
  }
  if (
    typeof socksPort !== "number" ||
    !Number.isInteger(socksPort) ||
    socksPort < 1 ||
    socksPort > 65535
  ) {
    throw new Error("Invalid browser profile route port.");
  }

  // Matched names have no DIRECT fallback, so they fail instead of leaving through the ordinary
  // network when the proxy is down. The PAC only steers this profile's browser. The proxy itself
  // must restrict where it connects.
  const pac = `function FindProxyForURL(url, host) {
    var name = host.toLowerCase().replace(/\\.$/, "");
    var hosts = ${JSON.stringify(hosts)};
    var domains = ${JSON.stringify(domains)};
    var routed = hosts.indexOf(name) >= 0;
    for (var i = 0; !routed && i < domains.length; i++) {
      var domain = domains[i];
      routed = name === domain || name.slice(-domain.length - 1) === "." + domain;
    }
    return routed ? "SOCKS5 127.0.0.1:${socksPort}" : "DIRECT";
  }`;
  return `--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(pac).toString("base64")}`;
}

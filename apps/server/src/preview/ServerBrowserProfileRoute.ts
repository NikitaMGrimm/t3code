import { DEFAULT_BROWSER_PROFILE_ID, INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts";

const dnsName =
  /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Builds the Chromium argument that sends a named profile's listed hosts through a local SOCKS5
 * proxy, such as one that tunnels into a University network, and leaves all other hosts direct.
 */
export function profileRouteArgument(profileId: string, value: unknown): string {
  if (profileId === DEFAULT_BROWSER_PROFILE_ID || profileId === INCOGNITO_BROWSER_PROFILE_ID) {
    throw new Error("Browser profile routes require a named profile.");
  }
  if (!value || typeof value !== "object" || !("hosts" in value) || !("socksPort" in value)) {
    throw new Error("Browser profile routes require hosts and a local SOCKS port.");
  }
  const { hosts, socksPort } = value;
  if (
    !Array.isArray(hosts) ||
    hosts.length === 0 ||
    hosts.length > 64 ||
    hosts.some((host) => typeof host !== "string" || !dnsName.test(host)) ||
    typeof socksPort !== "number" ||
    !Number.isInteger(socksPort) ||
    socksPort < 1 ||
    socksPort > 65535
  ) {
    throw new Error(
      "Invalid browser profile route. Use exact lowercase DNS names and a valid port.",
    );
  }

  // Listed hosts have no DIRECT fallback, so they fail instead of leaving through the ordinary
  // network when the proxy is down. Matching is exact; subdomains need their own entries. The
  // PAC only steers this profile's browser. The proxy itself must restrict where it connects.
  const pac = `function FindProxyForURL(url, host) {
    return ${JSON.stringify(hosts)}.indexOf(host.toLowerCase().replace(/\\.$/, "")) >= 0
      ? "SOCKS5 127.0.0.1:${socksPort}" : "DIRECT";
  }`;
  return `--proxy-pac-url=data:application/x-ns-proxy-autoconfig;base64,${Buffer.from(pac).toString("base64")}`;
}

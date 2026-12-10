import { isBuiltInBrowserProfileId } from "@t3tools/contracts";

import type { PreviewBrowserEngine } from "./PreviewBrowser.ts";

/**
 * Reads a named profile's engine file, `{"engine":"chrome"}`. Full Chrome loads extensions,
 * which passkey forwarding needs and the headless shell cannot do.
 */
export function profileEngine(profileId: string, value: unknown): PreviewBrowserEngine {
  if (isBuiltInBrowserProfileId(profileId)) {
    throw new Error("Browser profile engines require a named profile.");
  }
  if (!value || typeof value !== "object" || !("engine" in value) || value.engine !== "chrome") {
    throw new Error('Invalid browser profile engine. The only engine to choose is "chrome".');
  }
  return "chrome";
}

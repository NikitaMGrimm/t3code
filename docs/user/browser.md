# Built-in browser

T3 Code includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Sign in with a passkey from your PC

In the Windows desktop app, a tab that streams from a remote host can sign in to a site with a passkey kept in Windows Hello on your PC. The passkey never leaves your PC; only the signed answer goes back to the tab.

1. On the host, give a named browser profile the full Chrome engine: create `userdata/server-browser/profile-engines/<profile id>.json` in the host's T3 home containing `{"engine":"chrome"}`. The profile id is the profile's folder name under `userdata/server-browser/profiles`. Restart T3 Code on the host; the profile's next tab downloads full Chrome (~210 MB). On Ubuntu 23.10+, run `sudo t3 browser setup` once more, which also installs what full Chrome needs.
2. Open one tab in that profile, click **Take control**, then **Use passkeys from this PC**.
3. Start the passkey sign-in on the page. T3 Code shows the site and the passkey's site name; choose **Use Passkey**, then confirm in Windows Hello.

- It works for signing in with an existing passkey only. Creating a passkey and passkey autofill are not forwarded.
- The profile may have only that one tab open. A sign-in that opens a popup window is not forwarded.
- It turns off when you release or lose control, when another tab opens in the profile, and when the stream disconnects.
- The default and incognito profiles, macOS and Linux desktop apps, the web app, and mobile cannot use it.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using T3 Code's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts).
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.

# Cargo 🚂🚋🚋

A browser with almost no UI. Keyboard first, only the features you use, and a chat that branches into threads.

```bash
npm install
npm start          # build and open
npm run dev        # rebuild and reload while you work
npm test           # unit tests, then the real app against a local website
npm run bench      # speed of the core logic
npm run bench:app  # start time, memory and idle CPU of the running app
npm run engine     # move to the newest browser engine, if all tests pass on it
npm run bridge     # build the program that connects Claude (needs Rust)
npm run build:mac  # or build:win32, build:all
```

Tap `alt` for the menu. All shortcuts are listed on the About page (`⌘⇧A`).

The first start walks you through setup: bookmarks and history from another browser, the look, chat and the default browser. Open it again in Settings (`⌘,`). Passwords are not imported. Cargo can only be the default browser once it is built as an app.

### Make it yours

Settings has a color for each profile, a compact toolbar, which buttons show, a picture for new tabs, and your own CSS. Every shortcut can be changed. Your CSS never applies to Settings itself, so a mistake is easy to undo.

### Small touches

Point at a tab for a picture of it, or at a link to see where it leads. Double-click a tab to rename it. While you close tabs with the pointer, the next close button stays under it. A playing video pops out when you switch tabs, and two fingers sideways go back and forward (macOS). Settings → Tabs turns the bigger ones off.

### Privacy

Cargo blocks trackers with [EasyPrivacy](https://easylist.to), and ads with EasyList if you want, by the address of the server. It also takes tracking tags out of links and sends Global Privacy Control. You can turn on encrypted websites only, encrypted address lookups, blocking cookies of other websites, and clearing data when Cargo closes. The shield in the toolbar shows what was stopped and turns blocking off for one website.

Chromium lets either the browser or its extensions watch the network. While an extension such as an ad blocker does, Cargo leaves it to that extension and says so in Settings.

### Developer tools

| | |
| --- | --- |
| Inspector, pick an element | `⌘⌥I`, `⌘⌥C` |
| Console, debugger, network | `⌘⌥K`, `⌘⌥Z`, `⌘⌥E` |
| Device mode | `⌘⌥M` |
| Picture of the full page | `⌘⌥S` |
| Source | `⌘⌥U` |

The Develop menu also has rulers, a measuring tool, outlines, a color picker, and simulated color blindness, themes and slow networks. JSON opens as a tree. In Settings you can dock the inspector, trust your own certificates on localhost, and run an extension from the folder you write it in.

### Engine and security updates

Settings → General shows which Chromium Cargo runs on. Once a week Cargo asks the npm registry whether that Electron is still current, and tells you if not. Builds cannot be used to run other Node.js code, and only start from an unchanged `app.asar`.

`.github/workflows` has the pipeline. `test.yml` runs all tests on macOS and Linux and looks for known holes in dependencies, also every Monday. `engine.yml` looks for a new engine every day and opens a pull request if the tests pass on it. `release.yml` turns a tag such as `v0.2.0` into a draft release with attested builds. The builds are not signed yet, which needs an Apple Developer certificate. For the pull requests, allow GitHub Actions to create them in the settings of the repository.

### Chat

Chat talks to Claude (`claude-opus-5-6`) and is billed to your own Claude Console account.

```bash
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
```

You can also paste an API key in Settings, where it is stored encrypted by your system. OpenAI, Gemini, OpenRouter, Groq, Mistral, Ollama and any other service that speaks the OpenAI format work too, each with its own key. Web search is only available with Claude. The text of the current page is sent along with your message unless you remove it. Chats are saved on your computer, never from incognito windows.

### Extensions

Open an extension in the Chrome Web Store or in Firefox Add-ons and choose **Add to Cargo** in the toolbar, or paste its address in Extensions (`⌘⇧X`). Cargo checks the signature or checksum, tells you what the extension can do, and asks first. Updates are looked for once a day.

Firefox extensions are translated while they are installed. Not everything works: Cargo has no `sidebarAction`, `commands` or container tabs, and extensions cannot tell which tab a blocked request came from, so their per-page counters stay at zero. Themes are not supported.

### Claude in the browser

Turn on **Let Claude use Cargo** in Settings and run the command shown there once. Claude Code can then read and use your tabs, with your sign-ins, but never incognito windows. The toolbar shows when it does, with a Stop button.

Claude starts `bridge/`, a small Rust program, which talks to Cargo over a socket only your user can open. One call can hold many steps, and only what changed on the page is sent back. macOS and Linux only.

### Where things are

- `src/main/extensions.js`, `src/main/packages.js`: running extensions, and opening their packages
- `src/main/claude.js`, `src/main/reader.js`: the tools Claude has, and how it sees a page
- `src/main/privacy.js`, `src/utils/trackers.js`: what is blocked, and what counts as a tracker
- `src/main/develop.js`, `src/main/overlays.js`: the inspector, device mode, and what is drawn on a page
- `src/main/engine.js`, `scripts/engine.js`: how current the engine is, and moving to the next one
- `src/view/touches.js`: tab pictures, link targets, swiping, videos that pop out
- `src/main/import.js`: reading other browsers
- `src/view/settings.js`, `src/view/onboarding.js`, `src/view/custom.js`: settings, setup, and applying your changes
- `src/main`: windows, downloads, permissions, and everything that touches the API key
- `src/view`: the interface, one small `(emitter, state) => {}` module per part
- `src/utils/shortcuts.js`: the one list of shortcuts, used for keys, menus and the About page

---

# Daily Log: 25-12-26

- **New look:** flat, without shadows, with corners that bend like Apple's.
- **Feat:** a hand over everything you can click, tab pictures, link targets, swiping, videos that pop out, steady tabs while closing.
- **Security:** Electron 45 with Chromium 156, a check for engine updates, hardened builds, and a pipeline.
- **Feat:** setup, a settings page, and import from other browsers.
- **Feat:** developer tools: docked inspector, device mode, rulers, source, JSON.
- **Feat:** your own shortcuts, colors, buttons, new tab picture and CSS.
- **Security:** blocks trackers, cleans links, and can insist on encryption.
- **Feat:** Chrome and Firefox extensions.
- **Feat:** chat with other providers, with your own keys.
- **Feat:** Claude can use the browser, through a Rust bridge.
- **Feat:** Cargo in the macOS menu bar, and symbols in the menus.
- **New look:** pages color their tab and toolbar, tabs on top or in a sidebar, light and dark.
- **Unslopped** with [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky: neutral greys, the red of the app icon, a drawn train instead of emoji, and threads drawn as a route map.
- **Feat:** threaded chat with page, tab and file context, skills, and web search.
- **Feat:** split view, tab groups, pins, profiles, bookmarks, peek, find, focus mode, downloads, incognito, command bar.
- **Fix:** shortcuts now work while a website has focus.
- **Change:** `⌘⇧T` reopens the last closed tab. The theme switch moved to `⌘⇧L`.
- **Security:** websites have to ask for the camera, microphone, location and notifications.
- **Faster:** other tabs load when you open them, and nothing polls in the background.

# Daily Log: 19-12-25

### `package.json`
- Added dependencies to support **hot-reload**.

### `index.js`
- Integrated hot-reload configuration logic.

### `home.html`
- Updated search input to utilize **Google Search**.

### `keyboard.js`
- **Refactor:** Renamed top-level menu item from "Custom Menu" to "File".
- **Feat:** Added "Open DevTools" trigger.
- **Feat:** Added "Show About Page" trigger.
- **Feat:** Added "Show History Page" trigger.

### `webview.js`
- Updated DevTools configuration to open docked at the **bottom**.

### `titlebar.js`
- **Fix/Refactor:** Commented out logic responsible for showing the custom titlebar.
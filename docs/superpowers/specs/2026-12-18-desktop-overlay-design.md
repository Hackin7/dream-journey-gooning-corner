# Dream Journey desktop overlay — design

Date: 2026-12-18 · Status: awaiting approval

## Intent

Dream Journey sits as a small always-on-top overlay in the bottom-right corner of the Windows
desktop, like a desktop pet. Her job: **tell the user when their Paseo agent sessions are done**
(or need them), out loud in her Japanese voice with lip-sync, so they can work elsewhere and not
keep checking Paseo.

## Goals

- Transparent, frameless, always-on-top window anchored bottom-right above the taskbar.
- Only her body is clickable; every other pixel of the window passes clicks through to the desktop.
- Reacts to three Paseo events: session **finished**, **needs permission**, **failed**.
- Each reaction: short spoken Japanese line with lip-sync + matching expression + a speech bubble
  showing the session title and project folder.
- Speaks instantly (no multi-second generation wait at notification time).
- One command starts everything.

## Non-goals (for this version)

- Chatting with her / SoCLaaS replies.
- Clicking the bubble to jump to that agent in Paseo (no known external deep link; revisit later).
- Posing or editing inside the overlay (that stays in the pose studio).
- macOS / Linux.

## Anti-goals (failure even if it "works")

- Stealing keyboard focus or blocking clicks in the screen corner.
- Spamming: announcing every subagent turn, or talking over herself when several sessions end together.
- Constant heavy GPU use while nothing is happening.
- Committing model or voice assets beyond what is already in the repo.

## Constraints and facts found

- Paseo desktop **0.21.1**, daemon on `127.0.0.1:6767`. Plugins are loaded from directories listed
  in `~/.paseo/config.json`; installed with `paseo plugin install <dir> --host 127.0.0.1:6767`.
- Plugin server API (seen in `@getpaseo/plugin` 0.9.2 typings; current npm is 0.21.6):
  `server.on("agent.turn_ended", ({agent, outcome}) => …)` with `outcome.kind` =
  `completed | failed | canceled`; `server.on("agent.permission_requested", ({agent}) => …)`;
  `agent` carries `id, title, cwd, provider, parentAgentId`. **Must re-verify against the SDK
  version matching the installed Paseo before building on it.**
- Existing `spike/pose-viewer/server.py` (Python stdlib HTTP server, port 9870, GPT-SoVITS loaded
  once, `/api/tts` returns WAV, local-Host + same-Origin checks). It and `start-voice.ps1` are
  currently **uncommitted**; the build commits them first.
- Existing viewer: three.js 0.171 from CDN with `MMDLoader`, PMX model in
  `spike/pose-viewer/models/`, lip-sync from audio volume in `speech.js`, idle sway / blink in `app.js`.
- Voice generation takes seconds per line on the RTX 4060; reference transcript is still unreviewed.

## Approaches considered

| | Approach | Trade-off |
|---|---|---|
| **A (picked)** | Small Paseo server plugin pushes events → `server.py` → Electron overlay | Uses Paseo's supported hooks; Electron is a heavy runtime |
| B | Overlay polls the Paseo daemon directly, no plugin | Fewer parts, but depends on undocumented daemon protocol + auth; breaks on updates |
| C | Same as A but Tauri instead of Electron | Lighter, but needs a Rust toolchain and transparent click-through is fiddlier on Windows |

The user picked **A**.

## Design

```
Paseo daemon ──(plugin hook)──> dream-journey-notify plugin
      POST http://127.0.0.1:9870/api/notify  {kind, agentId, title, project, at}
server.py ──(Server-Sent Events /api/events)──> overlay page (in Electron window)
overlay page: play pre-generated line WAV + lip-sync + expression + bubble
```

### 1. Paseo plugin — `paseo-plugin/dream-journey-notify/`

- Server-only plugin (no UI). `paseo-plugin.json` + `package.json` + `index.server.ts`.
- `agent.turn_ended`: `completed → finished`, `failed → failed`, `canceled → ignored`.
- `agent.permission_requested → permission`; `agent.permission_resolved → resolved` (overlay
  silently clears that agent's permission bubble — my call).
- **Skip subagents** (`parentAgentId !== null`) — my call, to avoid spam.
- Payload: `kind`, `agentId`, `title` (fallback `"Untitled session"`), `project` (basename of `cwd`), `at` (ISO time).
- `fetch` with a 2 s timeout; failures are swallowed (overlay not running is normal). Never throws
  into the daemon, never blocks the hook.
- Overlay URL as a plugin setting (`registerSettings`), default `http://127.0.0.1:9870`.

### 2. `server.py` additions

- `POST /api/notify`: validates the payload (known `kind`, strings length-capped), appends to an
  in-memory queue, fans out to SSE subscribers. Same local-Host check; requests with a non-local
  `Origin` rejected (plugin's Node fetch sends none).
- `GET /api/events`: SSE stream, heartbeat comment every 15 s.
- **Pre-generated voice lines**: on voice-ready, generate any missing WAVs into
  `.voice-work/lines/<kind>-<n>.wav` (git-ignored) from a fixed line list, then serve them at
  `/api/lines/<kind>-<n>.wav`. `GET /api/lines` lists what exists. Proposed lines (my call):
  - finished: 「お疲れさま、終わったよ！」 「できたみたい。見てみて？」
  - permission: 「ねえ、ちょっと確認してほしいことがあるの」
  - failed: 「うーん、うまくいかなかったみたい…」
  - several: 「いくつか終わってるよ！」
- If voice isn't ready yet, events still flow; the overlay shows the bubble silently.

### 3. Overlay page — `?overlay=1` mode of the existing viewer + `overlay.js`

> Planning change: `app.js` is one tightly coupled module (rig, posing, VTuber idle all share
> state), so extracting shared modules would risk the studio. Instead the existing page gets an
> `?overlay=1` mode that reuses everything in place; new overlay logic lives in `overlay.js` and
> `notify-queue.js`.

- Transparent three.js canvas (`alpha: true`, clear alpha 0), waist-up framing facing the viewer,
  same toon materials as the viewer.
- Reuse model loading, helper-bone solving, blink, idle sway and audio lip-sync from the existing
  viewer by extracting them into shared modules; the pose studio and VTuber tab must keep working.
- Render loop capped at 30 fps while speaking/animating, ~10 fps when idle; paused when hidden.
- Reaction per event: play a random line of that kind with lip-sync, expression
  (finished → smile, permission → でれ/curious, failed → sad), bubble with title + project.
  Bubble stays until clicked or 15 s.
- Event queue: one reaction at a time. If 2+ events are queued, play one "several" line and show
  a stacked bubble listing them.
- Hit-testing: on mouse move, report whether the pointer is over her (raycast against the mesh or
  the bubble) to the Electron shell.

### 4. Electron shell — `overlay-app/`

- `BrowserWindow`: `transparent`, `frame: false`, `alwaysOnTop` (level `floating`),
  `skipTaskbar`, `resizable: false`, `focusable: false`, `hasShadow: false`; ~360×480, placed at
  the primary display's work-area bottom-right.
- Click-through by default (`setIgnoreMouseEvents(true, {forward: true})`); preload exposes one IPC
  call so the page turns click-through off while the pointer is over her/the bubble.
- Drag her to move; position persisted to a small JSON file in Electron `userData`.
- Tray icon: Mute voice, Hide/Show, Quit.
- Loads `http://127.0.0.1:9870/overlay.html`; retries with a small "waiting for voice server" state.
- Electron pinned to a current stable major at build time.

### 5. Launcher — `start-overlay.ps1`

Starts the voice server if port 9870 isn't already serving, waits for `/api/status`, then starts Electron.

## Testing

- Plugin: unit tests for event → payload mapping and filtering (subagent, canceled).
- `server.py`: tests for `/api/notify` validation, SSE delivery, line listing.
- Manual: `curl -X POST /api/notify` with each kind → she reacts; click-through verified on desktop;
  then one real Paseo session end-to-end.

## Left to the builder

Exact camera framing, bubble styling, hit-test technique (raycast vs. alpha readback), how much
of `app.js` to extract vs. duplicate (prefer extraction, but don't destabilize the studio).

## Risks

- Plugin SDK drift between the typings seen locally (0.9.2) and Paseo 0.21.x.
- Electron transparency + WebGL quirks on some Windows GPU drivers.
- Line quality depends on the still-unreviewed reference transcript.

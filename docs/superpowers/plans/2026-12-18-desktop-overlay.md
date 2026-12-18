# Dream Journey Desktop Overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Dream Journey sits in a transparent always-on-top window bottom-right and speaks when a Paseo session finishes, needs permission, or fails.

**Architecture:** A server-only Paseo plugin posts events to the existing local `server.py`, which fans them out over Server-Sent Events. The existing viewer page gains an `?overlay=1` mode (transparent, UI hidden, waist-up) that queues events and plays pre-generated voice lines with lip-sync. A small Electron shell hosts that page as a click-through desktop overlay.

**Tech Stack:** Paseo plugin SDK 0.21.x (TypeScript, loaded by the daemon, type-only imports), Python 3 stdlib HTTP server + existing GPT-SoVITS engine, three.js 0.171 (CDN), Electron 45.8.2, `node --test` (Node 24, native type stripping), Python `unittest`.

**Spec:** `docs/superpowers/specs/2026-12-18-desktop-overlay-design.md`

## Global Constraints

- Everything binds to `127.0.0.1`; default voice/overlay server port `9870`.
- Paseo 0.21 hook names: `agent.turn.after`, `agent.permission.before`, `agent.permission.after` via `server.addHook(name, async (payload, ctx) => {})`. Do **not** use deprecated `server.on`.
- Skip agents with `parentAgentId !== null` or `background === true`. Ignore `outcome.kind === "canceled"`.
- Notification kinds: `finished | permission | failed | resolved`. Overlay-only line kind: `several`.
- Voice lines (exact text):
  - `finished-1` 「お疲れさま、終わったよ！」, `finished-2` 「できたみたい。見てみて？」
  - `permission-1` 「ねえ、ちょっと確認してほしいことがあるの」
  - `failed-1` 「うーん、うまくいかなかったみたい…」
  - `several-1` 「いくつか終わってるよ！」
- Line WAVs live in `.voice-work/lines/` (already git-ignored via `.voice-work/`). No model/voice assets committed.
- Expressions (existing `FACES` keys): finished/several → `Smile`, permission → `Flustered`, failed → `Sad`.
- Bubble stays until clicked or 15 s. Render 30 fps while speaking or bubble visible, 10 fps idle.
- Overlay window ~360×480, bottom-right of primary display work area, never takes focus.
- Pose studio and VTuber tab behaviour must be unchanged when `?overlay` is absent.

## Review Focus

1. Overlay opened before the voice model is ready (or lines not yet generated) → bubble still shows, no audio, no errors; lines used once they exist. Pinned in Task 3 (`pickLine` with empty list) and Task 4 manual check.
2. Burst of many events (e.g. 8 sessions finish at once) → one `several` line, bubble lists at most 5 titles plus "+N more". Pinned in Task 3.
3. Titles with HTML, emoji, or 500 chars → rendered as text, truncated to 80 chars server-side. Pinned in Task 2 validation test; overlay uses `textContent`.
4. Voice server restarts while overlay is open → overlay reconnects automatically (SSE `retry: 3000`). Pinned in Task 2 (retry line in stream) and Task 6 manual check.
5. Permission resolved before her reaction plays → that queued item is dropped, no stale announcement. Pinned in Task 3.

---

### Task 1: Paseo notify plugin

**Files:**
- Create: `paseo-plugin/dream-journey-notify/paseo-plugin.json`
- Create: `paseo-plugin/dream-journey-notify/map.ts`
- Create: `paseo-plugin/dream-journey-notify/index.server.ts`
- Test: `paseo-plugin/dream-journey-notify/map.test.ts`

**Interfaces:**
- Produces (HTTP contract used by Task 2): `POST {overlayUrl}/api/notify`, JSON body
  `{ kind: "finished"|"permission"|"failed"|"resolved", agentId: string, title: string, project: string, at: string }`.
- `map.ts`: `export type Notification = {kind, agentId, title, project, at}`;
  `export function toNotification(hook: "agent.turn.after"|"agent.permission.before"|"agent.permission.after", payload: {agent: {id: string; title: string|null; cwd: string; parentAgentId: string|null; background?: boolean}; outcome?: {kind: string}}, now: Date): Notification | null`.

- [ ] **Step 1: Write failing tests** (`node:test` + `node:assert/strict`, import `./map.ts`):
  - `completed turn → finished`: agent `{id:"a1", title:"Fix login", cwd:"D:\\Github\\proj-x", parentAgentId:null}`, outcome completed → `{kind:"finished", agentId:"a1", title:"Fix login", project:"proj-x", at: now.toISOString()}`.
  - `failed turn → failed`; `canceled turn → null`.
  - `permission.before → permission`; `permission.after → resolved`.
  - `subagent → null` (`parentAgentId:"p"`); `background → null` (`background:true`).
  - `null title → "Untitled session"`; POSIX cwd `/home/u/repo/` → project `repo`.
- [ ] **Step 2: Run** `node --test paseo-plugin/dream-journey-notify/` → FAIL (module missing).
- [ ] **Step 3: Implement `toNotification`** in `map.ts` (no imports; basename by splitting on `/` and `\`, dropping empty segments).
- [ ] **Step 4: Run** `node --test paseo-plugin/dream-journey-notify/` → all PASS.
- [ ] **Step 5: Implement `index.server.ts`**: `import type { PluginServerContext } from "@getpaseo/plugin/server"`; register the three hooks via `addHook`; each handler calls `toNotification`, and if non-null `fetch(url + "/api/notify", {method:"POST", headers:{"Content-Type":"application/json"}, body, signal: AbortSignal.timeout(2000)})` inside try/catch that swallows errors; handler returns `undefined`. URL constant `http://127.0.0.1:9870` (overridable later; settings UI is YAGNI for now — note in README). Return a cleanup calling all three unsubscribers. `paseo-plugin.json`: `{ "id": "dream-journey-notify", "requirements": { "paseo": ">=0.21.0" } }` (no package.json, no build — same shape as Paseo's built-in `cloudflared-tunnel`).
- [ ] **Step 6: Commit** `feat: add Paseo plugin that forwards session events to the overlay`.

### Task 2: Notification hub, voice lines, and endpoints in `server.py`

**Files:**
- Commit first (pre-existing, untracked): `spike/pose-viewer/server.py`, `start-voice.ps1`, plus the current `index.html`/`speech.js`/`.gitignore` edits that go with them.
- Create: `spike/pose-viewer/notify_hub.py`, `spike/pose-viewer/voice_lines.py`
- Modify: `spike/pose-viewer/server.py` (`Handler.do_GET`, `Handler.do_POST`, `load_engine`)
- Test: `spike/pose-viewer/tests/test_notify.py`

**Interfaces:**
- Consumes: Task 1 HTTP contract.
- Produces (used by Task 4):
  - `GET /api/events` → `text/event-stream`; first line `retry: 3000`; each event `data: <notification JSON>\n\n`; `: ping\n\n` every 15 s.
  - `GET /api/lines` → `{"lines": ["finished-1", ...]}` (only names whose WAV exists).
  - `GET /api/lines/<name>.wav` → `audio/wav`; 404 for unknown/missing names.
- `notify_hub.py`: `validate_notification(data: object) -> dict` (raises `ValueError`; kind in the four kinds; `agentId` 1–200 chars; `title`/`project` strings truncated to 80 chars; `at` string ≤ 40 chars); `class NotifyHub: publish(n: dict) -> None; subscribe() -> queue.Queue; unsubscribe(q) -> None` (thread-safe).
- `voice_lines.py`: `LINES: dict[str, str]` (exact text from Global Constraints); `LINE_NAME_RE = r"^[a-z]+-\d$"`; `line_path(work: Path, name: str) -> Path`; `available_lines(work: Path) -> list[str]`; `missing_lines(work: Path) -> list[str]`.

- [ ] **Step 1: Commit the pre-existing voice server work** as `Add local GPT-SoVITS voice server and launcher` (inspect the diff first; exclude anything under `.voice-work/`).
- [ ] **Step 2: Write failing tests** (`unittest`; start `ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)` in a thread; set `server.WORK` to a temp dir):
  - `test_validate_truncates_title`: 500-char title → 80 chars; `<b>x</b>` kept verbatim (escaping is the renderer's job).
  - `test_validate_rejects_unknown_kind` and non-object body → `ValueError`.
  - `test_notify_then_event_stream`: open `/api/events`, POST a valid notification, read stream → contains `retry: 3000` and the JSON with matching `agentId`.
  - `test_notify_rejects_foreign_origin`: `Origin: http://evil.example` → 403.
  - `test_notify_bad_body` → 400.
  - `test_lines_listing_and_file`: write a tiny WAV to `lines/finished-1.wav` → `/api/lines` lists exactly `["finished-1"]`; `/api/lines/finished-1.wav` 200 `audio/wav`; `/api/lines/..%2Fx.wav` and `/api/lines/nope-1.wav` 404.
  - `test_missing_lines`: empty dir → all five names.
- [ ] **Step 3: Run** `python -m unittest discover -s spike/pose-viewer/tests -v` → FAIL.
- [ ] **Step 4: Implement** `notify_hub.py`, `voice_lines.py`, and the server endpoints. One module-level `HUB = NotifyHub()`. `/api/notify` is accepted regardless of voice-model state and returns `{"ok": true}`. In `load_engine`, after the engine is ready, synthesize each `missing_lines(WORK)` entry under `LOCK` using the same inputs as `/api/tts` (speed 1) and write to `line_path`; log and continue on per-line failure.
- [ ] **Step 5: Run** the tests → all PASS.
- [ ] **Step 6: Commit** `feat: add notification stream and pre-generated voice lines to voice server`.

### Task 3: Notification queue logic (pure JS)

**Files:**
- Create: `spike/pose-viewer/notify-queue.js`
- Test: `spike/pose-viewer/tests/notify-queue.test.mjs`

**Interfaces:**
- Produces (used by Task 4):
  - `createNotifyQueue()` → `{ push(n: Notification): void, next(): Reaction | null, size(): number }`. `push` with `kind:"resolved"` removes queued `permission` items with the same `agentId` and is never queued itself.
  - `Reaction = { lineKind: "finished"|"permission"|"failed"|"several", face: "Smile"|"Flustered"|"Sad", items: Notification[] }`. `next()` with one queued item → that item's kind; with 2+ → `several`/`Smile` and all items (queue emptied).
  - `pickLine(kind: string, available: string[], rand = Math.random): string | null` → random `"<kind>-<n>"` from `available`, or `null`.
  - `bubbleLines(items: Notification[]): string[]` → per item `"<title> — <project> · <Finished|Needs your OK|Failed>"`, at most 5, plus `"+N more"` when over 5.

- [ ] **Step 1: Write failing tests**: single finished → `{lineKind:"finished", face:"Smile"}`; permission → `Flustered`; failed → `Sad`; 8 pushes → one `several` reaction with 8 items, then `next()` is `null`; `bubbleLines` of 8 → 6 strings ending `"+3 more"`; push permission(a1) then resolved(a1) → `next()` null; resolved for other agent leaves it; `pickLine("finished", [])` → `null`; `pickLine("finished", ["finished-1","finished-2","failed-1"], () => 0.99)` → `"finished-2"`.
- [ ] **Step 2: Run** `node --test spike/pose-viewer/tests/` → FAIL.
- [ ] **Step 3: Implement** `notify-queue.js` (ES module, no DOM, no three.js).
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: add overlay notification queue`.

### Task 4: Overlay mode in the viewer page

**Files:**
- Create: `spike/pose-viewer/overlay.js`
- Modify: `spike/pose-viewer/app.js` (renderer creation, background/grid, animation loop, VTuber entry on load), `spike/pose-viewer/speech.js` (public `play`), `spike/pose-viewer/index.html` (overlay CSS + bubble element)

**Interfaces:**
- Consumes: Task 2 endpoints; Task 3 `createNotifyQueue`, `pickLine`, `bubbleLines`.
- `speech.js` adds `play(bytes: ArrayBuffer): Promise<void>` (resolves when playback ends or is stopped; reuses the existing analyser lip-sync path).
- `overlay.js`: `export function startOverlay(api: { play(bytes: ArrayBuffer): Promise<void>, setFace(name: string): void, isOverHer(clientX: number, clientY: number): boolean, setActive(active: boolean): void }): void`.
- Electron bridge consumed (from Task 5, optional — page must work in a normal browser without it): `window.overlayBridge?.setInteractive(on: boolean)`, `window.overlayBridge?.dragStart()`, `window.overlayBridge?.dragEnd()`.

- [ ] **Step 1: In `app.js`**, `const OVERLAY = new URLSearchParams(location.search).has('overlay')`. When set: create the renderer with `alpha: true`, `scene.background = null`, hide the grid, add `body.overlay`, start in the VTuber tab with pose `Clasped`, and frame waist-up (camera target at `上半身2`, distance chosen so head-to-waist fills the 360×480 window). `setFace` maps to the existing `setVtuberFace`. `isOverHer` raycasts against `mesh`. Throttle the animation loop: render only if `now - lastRender >= 1/fps`, fps = 30 when `speech.isActive()` or the overlay is active, else 10. Without `?overlay`, nothing changes.
- [ ] **Step 2: In `speech.js`**, add `play(bytes)` per the interface (calls `unlockAudio`, then the existing `playAudio` with a fresh generation token).
- [ ] **Step 3: In `index.html`**, overlay CSS: transparent `html, body`, hide all panels/tabs/status under `body.overlay`, canvas fills the window; add a hidden `#bubble` (rounded card above her head, English text via `textContent`).
- [ ] **Step 4: Implement `overlay.js`**: `EventSource('/api/events')` → `queue.push`; a loop that, when idle, takes `queue.next()`, sets the face, shows the bubble (`bubbleLines`), fetches `/api/lines`, `pickLine`, and plays that WAV via `api.play` (skips audio if `null` or on fetch error), then keeps the bubble until click or 15 s, then the next reaction. Pointer: on `mousemove` call `overlayBridge?.setInteractive(isOverHer || overBubble)`; mousedown on her → `dragStart`, mouseup → `dragEnd`; click bubble → dismiss. `setActive(true)` while a reaction or bubble is up.
- [ ] **Step 5: Manual verification** (start `./start-voice.ps1`, open `http://localhost:9870/?overlay=1` in a browser):
  - Page shows only her on a transparent/white backdrop with no panels; console has no errors.
  - `curl -X POST http://127.0.0.1:9870/api/notify -H "Content-Type: application/json" -d '{"kind":"finished","agentId":"t1","title":"<b>Test</b> 🎉","project":"demo","at":"x"}'` → bubble shows the literal `<b>Test</b> 🎉 — demo · Finished`, smile, line plays with mouth moving once lines exist; before the model is ready, bubble only.
  - Five quick POSTs → one `several` line, bubble lists all five.
  - `http://localhost:9870/` (no flag): pose studio and VTuber tab work as before.
- [ ] **Step 6: Commit** `feat: add overlay mode that reacts to Paseo notifications`.

### Task 5: Electron overlay shell

**Files:**
- Create: `overlay-app/package.json` (`"main": "main.js"`, devDependency `"electron": "45.8.2"`, script `"start": "electron ."`), `overlay-app/main.js`, `overlay-app/preload.js`
- Modify: `.gitignore` (`overlay-app/node_modules/`)

**Interfaces:**
- Produces: `window.overlayBridge` (via `contextBridge`) with `setInteractive(on)`, `dragStart()`, `dragEnd()` → IPC channels `overlay:interactive`, `overlay:drag-start`, `overlay:drag-end`.
- Consumes: `http://127.0.0.1:9870/?overlay=1` (Task 4). Env `OVERLAY_URL` overrides.

- [ ] **Step 1: Implement `main.js`**: single-instance lock; `BrowserWindow({ width: 360, height: 480, transparent: true, frame: false, resizable: false, skipTaskbar: true, focusable: false, hasShadow: false, alwaysOnTop: true, webPreferences: { preload, contextIsolation: true, sandbox: true, autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false } })`; `setAlwaysOnTop(true, 'floating')`; position from `userData/position.json` if it lies within a current display's work area, else primary work-area bottom-right with 12 px margin; start with `setIgnoreMouseEvents(true, { forward: true })`. IPC: interactive toggles ignore; drag-start records cursor/window offset and moves the window to `screen.getCursorScreenPoint()` every 16 ms until drag-end, then saves position. Load URL; on `did-fail-load` retry every 3 s. Tray (use a generated 16×16 nativeImage) with Mute (sends `overlay:mute` → page sets `speech` volume to 0 — add a matching `overlayBridge.onMute(cb)` and handle it in `overlay.js`), Hide/Show, Quit. Block navigation away from the overlay origin.
- [ ] **Step 2: Implement `preload.js`** exposing exactly the bridge above.
- [ ] **Step 3: `npm install` in `overlay-app/`** and **manual verification** with the voice server running: `npm start` → she appears bottom-right above the taskbar with no frame/background; clicking empty window area reaches the app behind; hovering her and dragging moves her; position survives restart; a curl notification makes her speak without the window taking focus (keep typing in another app during it); tray Mute silences the next line; Quit exits.
- [ ] **Step 4: Commit** `feat: add Electron shell for the desktop overlay`.

### Task 6: Launcher, plugin install, docs, end-to-end

**Files:**
- Create: `start-overlay.ps1`
- Modify: `spike/pose-viewer/README.md` (overlay section)

- [ ] **Step 1: `start-overlay.ps1`**: if `http://127.0.0.1:9870/api/status` doesn't answer within 1 s, start `start-voice.ps1` in a new hidden PowerShell window; wait up to 60 s for `/api/status`; run `npm install` in `overlay-app/` if `node_modules` is missing; then `npm start` there.
- [ ] **Step 2: Install the plugin**: `& "$env:LOCALAPPDATA\Programs\Paseo\resources\bin\paseo.cmd" plugin install <abs path>\paseo-plugin\dream-journey-notify --host 127.0.0.1:6767`, then `paseo plugin ls dream-journey-notify --host 127.0.0.1:6767 --json` shows it enabled. (Installing a plugin changes Paseo's config: confirm with the user before running.)
- [ ] **Step 3: End-to-end**: with the overlay running, start a tiny Paseo agent ("reply with OK") → when it finishes she says a finished line and the bubble shows its title and project. Kill and restart the voice server while the overlay runs → next notification still arrives.
- [ ] **Step 4: README**: how to start, how to install/uninstall the plugin, how to regenerate lines (delete `.voice-work/lines/`), known limits (no click-to-open-session, URL fixed to 9870).
- [ ] **Step 5: Commit** `docs: add overlay launcher and setup instructions`.

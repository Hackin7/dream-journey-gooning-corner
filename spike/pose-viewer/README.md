# VTuber viewer with local voice

From the repository root, run:

```powershell
./start-voice.ps1
```

Open **http://localhost:9870**, choose **VTuber**, and wait until the local voice status says ready. Enter Japanese text and press **Speak**. The server keeps GPT-SoVITS loaded on the GPU between requests; the browser plays the generated WAV and drives mouth openness from its audio volume. Speed is adjustable, and requests are limited to 400 characters.

The launcher uses the existing `.voice-work/venv` Python environment, downloaded GPT-SoVITS v2 models, `reference.wav`, and `reference.auto.txt`. These are local, git-ignored prerequisites; cloning the repository alone does not install them. Local setup details and dependency versions are recorded in `.voice-work/README.md` and `.voice-work/requirements.lock.txt`. Use `./start-voice.ps1 -Port 9871` if the default port is occupied.

This is reference-conditioned synthesis, not a fine-tuned voice. The reference transcript is currently automatic and unreviewed. Correct `.voice-work/reference.auto.txt` to improve alignment; the server reads it on each request. The source clip, reference and generated speech are not uploaded. Generated WAVs are returned directly to the browser rather than saved by the server.

Japanese synthesis explicitly uses the checkpoint's v2 text preprocessing and Japanese-only language mode. The pinned upstream release otherwise defaults some entry points to v1, which loses Japanese pitch markers. The server adapts those entry points without modifying the downloaded model code. It also claims the listening port exclusively on Windows to prevent duplicate instances serving different code.

**Stop** or switching tabs stops playback and discards pending results. GPU work already in progress finishes in the background; the server accepts one generation at a time. The browser times out after two minutes. Model initialization or generation errors appear in the local status/terminal. Keep the server terminal open; Ctrl+C shuts it down. The server binds only to `127.0.0.1`. It serves the viewer and the story dataset under `/voice-data/`; the rest of the private voice workspace is not exposed as static files.

Open **http://localhost:9870/voice-review.html** to review the extracted story clips. Listen, correct the Japanese text, select the speaker, and enter an emotion such as calm, cheerful, teasing, serious, or a custom label. Approve only after verifying the audio, speaker and text, then press **Save changes**. These edits stay in the git-ignored dataset folder. Nothing is trained automatically.

The VTuber **Voice emotion** picker refreshes from approved clips. Each emotion needs a verified Dream Journey reference between 3 and 10 seconds; the server selects the eligible clip closest to six seconds and uses its corrected transcript. This encourages delivery similar to the recording rather than guaranteeing an emotion. Other clip lengths remain usable as labelled voice data. See [dataset preparation and review](../../tools/voice/README.md) for exported files and rebuild instructions.

Select **Device Japanese voice** for browser/OS speech, or **Play clip** for WAV/MP3 files. Device speech has approximate procedural mouth timing; generated audio and clips use audio-driven mouth movement. None computes phoneme-specific visemes. Available device voices depend on your OS/browser, and some platform voices may use an online service.

For the pose viewer without the local model, run `python -m http.server 8765 --bind 127.0.0.1` from this folder and open http://localhost:8765. Local voice will show unavailable; device voices and imported clips still work.

The viewer uses three.js from a CDN, so first load requires internet access. Keep the PMX models and their adjacent texture directories intact. SoCLaaS conversational replies are a separate integration; no API key is needed for this speech path.

See [voice training notes](VOICE-TRAINING.md).

## Desktop overlay (Paseo notifications)

Dream Journey can sit in the bottom-right corner of your desktop and tell you when a Paseo
session finishes, needs your permission, or fails.

- **Start:** `./start-overlay.ps1` from the repo root. It starts the voice server if needed, then the
  Electron window in `overlay-app/`. On first run the five voice lines are generated into
  `.voice-work/lines/` (delete that folder to regenerate them).
- **Paseo plugin:** `paseo-plugin/dream-journey-notify/`. Install once with
  `paseo plugin install <repo>\paseo-plugin\dream-journey-notify --host 127.0.0.1:6767`;
  after editing it, `paseo plugin reload dream-journey-notify --host 127.0.0.1:6767`;
  remove with `paseo plugin uninstall dream-journey-notify --host 127.0.0.1:6767`.
  (`paseo.cmd` lives in `%LOCALAPPDATA%\Programs\Paseo\resources\bin`.) Sub-agents, background
  helpers and cancelled turns are ignored.
- **Using it:** clicks pass through everywhere except her and the speech bubble. Drag her to move
  (position is remembered). Click a line in the bubble to open that session in Paseo (uses Paseo's
  `paseo://h/<server-id>/agent/<id>` link); clicking anywhere on the bubble dismisses it.
  Tray icon: Mute voice, Hide/Show, Quit.
- **Testing without Paseo:** `curl -X POST http://127.0.0.1:9870/api/notify -H "Content-Type: application/json" -d '{"kind":"finished","agentId":"t1","title":"Test","project":"demo","at":"x"}'`
- **Limits:** the overlay URL is fixed to port 9870 in the plugin.

Hover over the overlay to show the left/right character arrows. The order is Dream Journey,
Dream Journey (casual), Dream Journey (Christmas), Emu, Kanade, then back to Dream Journey. The selected character and
window position are remembered across restarts. Emu and Kanade use their downloaded Live2D
unit outfits, with physics, blinking, notification expressions and audio-driven mouth movement.
The notification lines still use the existing Dream Journey voice; separate character voices
have not been configured.

The Live2D models are in `models/live2d/`, and their browser runtimes are vendored in
`vendor/live2d/`, so this renderer needs no CDN connection. Preview it directly at
`http://127.0.0.1:9870/live2d.html?overlay=1&character=emu` (or `character=kanade`).
The download manifest records source files skipped by the viewer; the selected standing pose
and all four configured expressions are present for both characters.

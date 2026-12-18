# VTuber viewer with local voice

From the repository root, run:

```powershell
./start-voice.ps1
```

Open **http://localhost:9870**, choose **VTuber**, and wait until the local voice status says ready. Enter Japanese text and press **Speak**. The server keeps GPT-SoVITS loaded on the GPU between requests; the browser plays the generated WAV and drives mouth openness from its audio volume. Speed is adjustable, and requests are limited to 400 characters.

The launcher uses the existing `.voice-work/venv` Python environment, downloaded GPT-SoVITS v2 models, `reference.wav`, and `reference.auto.txt`. These are local, git-ignored prerequisites; cloning the repository alone does not install them. Local setup details and dependency versions are recorded in `.voice-work/README.md` and `.voice-work/requirements.lock.txt`. Use `./start-voice.ps1 -Port 9871` if the default port is occupied.

This is reference-conditioned synthesis, not a fine-tuned voice. The reference transcript is currently automatic and unreviewed. Correct `.voice-work/reference.auto.txt` to improve alignment; the server reads it on each request. The source clip, reference and generated speech are not uploaded. Generated WAVs are returned directly to the browser rather than saved by the server.

Japanese synthesis explicitly uses the checkpoint's v2 text preprocessing and Japanese-only language mode. The pinned upstream release otherwise defaults some entry points to v1, which loses Japanese pitch markers. The server adapts those entry points without modifying the downloaded model code. It also claims the listening port exclusively on Windows to prevent duplicate instances serving different code.

**Stop** or switching tabs stops playback and discards pending results. GPU work already in progress finishes in the background; the server accepts one generation at a time. The browser times out after two minutes. Model initialization or generation errors appear in the local status/terminal. Keep the server terminal open; Ctrl+C shuts it down. The server binds only to `127.0.0.1` and serves the viewer directory, not the private voice workspace.

Select **Device Japanese voice** for browser/OS speech, or **Play clip** for WAV/MP3 files. Device speech has approximate procedural mouth timing; generated audio and clips use audio-driven mouth movement. None computes phoneme-specific visemes. Available device voices depend on your OS/browser, and some platform voices may use an online service.

For the pose viewer without the local model, run `python -m http.server 8765 --bind 127.0.0.1` from this folder and open http://localhost:8765. Local voice will show unavailable; device voices and imported clips still work.

The viewer uses three.js from a CDN, so first load requires internet access. Keep the PMX models and their adjacent texture directories intact. SoCLaaS conversational replies are a separate integration; no API key is needed for this speech path.

See [voice training notes](VOICE-TRAINING.md).

# VTuber viewer

From this folder run `python -m http.server 8765 --bind 127.0.0.1`, then open http://localhost:8765.

Choose **VTuber**, enter Japanese text, choose an installed Japanese voice, and press **Speak**. The voice is a device voice, not a trained Dream Journey voice. If none appears, install Japanese speech support in your OS/browser, reload, or play an audio clip instead. Depending on the selected OS voice, speech synthesis may use the platform's online service.

Browser TTS mouth timing is procedural: the Web Speech API does not expose its audio for analysis. WAV/MP3 playback uses actual audio volume, including closing the mouth during silence. Neither mode computes phoneme-specific visemes. Stop or switching tabs cancels playback; switching back restores the studio pose and camera. Audio files are decoded locally and are not uploaded.

The viewer uses three.js from a CDN, so first load requires internet access. The PMX assets and adjacent texture directories are included in `models/`; keep those directory paths intact. No SoCLaaS key is needed for typed speech; conversational replies remain a separate integration.

See [voice training notes](VOICE-TRAINING.md).

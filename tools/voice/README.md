# Voice dataset preparation

Current dataset: `.voice-work/datasets/dream-journey-story/` (git ignored).
Source: https://www.youtube.com/watch?v=_YV61jW2BSQ

The source video and its automatic Japanese captions are in `source/`. The extracted 32 kHz mono PCM is `audio.mono-32k.wav`. Local Whisper medium transcription is exported as timestamped JSON, TXT and SRT, with aligned WAV/TXT candidates in `clips/` and provenance/review flags in `manifest.jsonl`.

Run `./start-voice.ps1` from the repository root, then open http://localhost:9870/voice-review.html. Listen, correct text, select the speaker, assign an emotion (or type a custom one), and check approval only when audio, speaker and transcript are verified. Press **Save changes**. This writes private `annotations.json`, `reviewed-manifest.jsonl`, and `gpt-sovits.reviewed.list`. Candidate labels and original ASR output remain intact.

In the VTuber tab, **Voice emotion** offers the approved styles. A style needs at least one approved Dream Journey clip between 3 and 10 seconds. The server picks the eligible clip closest to six seconds, reads its corrected transcript, and uses it as the synthesis reference. Other clips can still be labelled and approved as voice data. Styles influence delivery through the recording; they do not guarantee a particular emotion. Facial expressions are separate controls. Device TTS voices do not use these reference styles.

No clips are approved or emotion-labelled automatically. No training starts from reviewing or selecting styles.

## Rebuilding candidates from the existing extracted WAV

With the locally installed media environment and downloaded Whisper model:

```powershell
$voiceAsrSnapshot = Get-ChildItem '.voice-work/asr-models/models--Systran--faster-whisper-medium/snapshots' -Directory | Select-Object -First 1 -ExpandProperty FullName
& .voice-work/media-venv/Scripts/python.exe tools/voice/build_dataset.py --dataset .voice-work/datasets/dream-journey-story --model $voiceAsrSnapshot --cuda-libs .voice-work/venv/Lib/site-packages/torch/lib
```

This reuses `transcript.auto.json` when present. It regenerates candidate files and offline reports, preserving `annotations.json`. To deliberately re-transcribe, first archive/rename `transcript.auto.json`. `processing-environment.txt` records the actual package versions; media tooling runs separately from the TTS environment.

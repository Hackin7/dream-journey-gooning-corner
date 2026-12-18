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

## Dream Journey v1 pilot

This local experiment uses the pinned GPT-SoVITS 20240821v2 checkout, the v2 GPT, generator and discriminator weights, and two cached Japanese Whisper models. Keep the two Python environments separate. The pilot runs from the repository root on one Windows CUDA GPU. Training and inference run locally in Python. The browser sends text and plays the resulting audio.

The story-specific shortlist is provisional. It uses Japanese dialogue context and agreement between Whisper medium on the story and Whisper small on individual clips (at least 0.90 normalized string similarity). The pilot uses the speaker confirmation supplied for the whole story. It does not mark any transcript approved or modify the review annotations. The first split has 86 training lines (451.36 seconds) and 12 separate evaluation lines. The emotion tags are not supervised training targets. The same approved reference picker works with either model.

For a fresh pilot, archive any existing .voice-work/dj-v1 directory first. Never mix cached features or optimizer state across datasets. These scripts expect the existing local environments, dataset and model files.

```powershell
$media = '.voice-work/media-venv/Scripts/python.exe'
$voice = '.voice-work/venv/Scripts/python.exe'
$env:PYTHONIOENCODING = 'utf-8'
$env:PATH = 'C:\tools\miniconda3\Library\bin;' + $env:PATH
& $media tools/voice/check_pilot.py
& $voice tools/voice/train_pilot.py prepare
& $voice tools/voice/train_pilot.py s2 s1
& $voice tools/voice/train_pilot.py select
```

The trainer writes adapted copies of the pinned training scripts under .voice-work/dj-v1. The SoVITS trainer uses one process to reduce CUDA memory pressure on Windows. The select step pairs the full epoch-four SoVITS weights with a GPT blend of 15% epoch-six weights and 85% original weights. The full GPT checkpoint dropped words on three test lines. Both unblended checkpoints remain available under weights. The selected directory holds the deployment pair. The viewer advertises the fine-tuned option only when both files exist. The original model remains the default.

With the updated server running on port 9870, render both models and create the offline listening comparison.

```powershell
& $media tools/voice/render_pilot.py
& $media tools/voice/compare_pilot.py
```

Open .voice-work/dj-v1/eval/index.html. The comparison includes twelve held-out lines and three new prompts, with identical generation settings. The results.json similarity is a text comparison after punctuation removal using Whisper medium. It is sensitive to spelling and kanji variants and does not measure speaker resemblance or naturalness.

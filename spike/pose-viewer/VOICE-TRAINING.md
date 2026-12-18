# Custom Japanese TTS voice: training guide

No voice model has been trained yet. The viewer currently uses installed Japanese voices or imported audio. Training needs recordings, reviewed Japanese transcripts, a separate Python environment, and a CUDA GPU. Keep clips, checkpoints and private keys out of Git. Use recordings you have permission to use for voice training, including any necessary performer consent.

## How much audio you need

| Goal | Audio needed | Approx. clips (3–10s each) | Expected result |
| --- | --- | --- | --- |
| **Zero-shot** | 5–10 sec | 1 clip | Recognizable timbre, generic delivery |
| **Basic fine-tune** | 2–5 min | 30–80 clips | Solid voice match + light cadence |
| **Same manner & delivery** | 10–30 min | 150–400 clips | Captures pacing, pauses, politeness, and emotional range |
| **High-consistency character voice** | 30–60 min | 400–800 clips | Stable across new or unusual phrasing |

What matters most for matching speaking manner:
- **Clean audio**: Single speaker only — no BGM, SFX, overlapping voices, or heavy reverb (5 clean minutes beats 30 noisy minutes).
- **Style variety**: Include calm lines, teasing/smug lines, questions, and sighs rather than duplicates of the same catchphrase.
- **Accurate Japanese transcripts**: Manually verify kanji/kana readings and punctuation so the model learns actual pitch accent and pauses.
- **Reference clip selection (GPT-SoVITS)**: Choosing a 5–8s reference clip in the target mood carries a lot of speaking manner even with a smaller 5–10 min fine-tune.

## Hardware and estimated training time

A CUDA GPU with at least 8–12 GB VRAM is required (CPU-only training is impractical). Typical wall-clock estimates for a **10–30 min** dataset:

| Model | RTX 4090 / 3090 / A10G (16–24 GB) | RTX 3060 / T4 (8–16 GB) |
| --- | --- | --- |
| **GPT-SoVITS** (SoVITS + GPT fine-tune) | 10–30 min | 25–60 min |
| **Style-Bert-VITS2** (~100 epochs) | 30–90 min | 1.5–3 hr |

- **Data preparation** (slicing, denoising/BGM removal, Whisper transcription, and manual Japanese transcript review) usually takes **30–90 minutes** and is the main time investment.
- Actual times vary with upstream model release, batch size, and total audio duration.

## Recommended first experiment: GPT-SoVITS

Official project: https://github.com/RVC-Boss/GPT-SoVITS

The project supports Japanese and offers reference-audio synthesis plus fine-tuning. Start with a zero-shot reference-audio experiment before spending time training.

1. **Install separately**: Install the project's supported release/bundle in a separate folder/environment following its current README. Do not install it into this viewer's environment. Verify GPU/CUDA compatibility against that release.
2. **Collect and clean audio**: Gather clean spoken dialogue (one speaker, no music, overlapping voices, reverb, or sound effects; prefer original recording quality). Separate lines at natural pauses into 3–10s clips without clipping syllables. Keep a local manifest with source, permission, filename, and exact Japanese transcript.
3. **Slice and transcribe**: Run the WebUI's audio slicing, denoising (if needed), and ASR/Whisper transcription tools. Manually correct kanji readings, punctuation, and transcription errors. Hold out several complete lines for evaluation instead of training on every clip.
4. **Zero-shot baseline**: Synthesize several unseen Japanese sentences using a clean 5–8s reference clip. Check pronunciation, stability, noise, and consistency over longer lines.
5. **Fine-tune (SoVITS + GPT)**: Run the release's documented dataset formatting and GPT/SoVITS fine-tuning WebUI workflow. Compare the held-out evaluation sentences against the zero-shot baseline.
6. **Test in this viewer**: Export WAV results and play them with **Play clip** in the VTuber tab. This already drives audio-based mouth movement.

## Alternative: Style-Bert-VITS2

Official project: https://github.com/litagin02/Style-Bert-VITS2

This Japanese-focused option provides dataset creation, training, and style-vector controls in its WebUI. It is a strong choice when fine-grained delivery/style control is the priority. Follow the upstream installation and dataset instructions and compare the same held-out sentences against GPT-SoVITS before choosing.

## Later integration

Run the chosen inference engine as a local backend. A small same-origin server should accept `{text, language: "ja"}` and return WAV audio, adapting to the installed engine's actual API. The browser can then analyze that audio using the same playback path. Add cancellation, timeouts, and request limits. Keep any SoCLaaS credentials on that server. For accurate vowel articulation, return timestamped phonemes/visemes alongside the audio; volume analysis only estimates mouth openness.

Before installing or training, record the available GPU/VRAM, chosen upstream release, audio duration/quality, and dataset permissions.

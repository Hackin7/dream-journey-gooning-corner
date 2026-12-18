# Custom Japanese TTS voice: researched path

No voice model has been trained yet. The viewer currently uses installed Japanese voices or imported audio. Training needs recordings, reviewed Japanese transcripts, a separate Python environment, and suitable compute. Keep clips, checkpoints and private keys out of Git. Use recordings you have permission to use for voice training, including any necessary performer consent.

## Recommended first experiment: GPT-SoVITS

Official project: https://github.com/RVC-Boss/GPT-SoVITS

The project supports Japanese and offers reference-audio synthesis plus fine-tuning. Its README advertises a short-reference mode and few-shot training; those are project claims, not a quality guarantee for these character clips. Start with a reference-audio experiment before spending time training.

1. Install the project's supported Windows bundle in a separate folder/environment following its current README. Do not install it into this viewer's environment. Verify GPU/CUDA compatibility against that release.
2. Gather clean spoken dialogue: one speaker, no music, overlapping voices, reverb, or sound effects. Prefer the original recording quality. Separate lines at natural pauses; avoid clipping syllables. Keep a manifest with source, permission, filename and exact Japanese transcript.
3. Use its dataset slicing/transcription tools; manually correct kanji readings, punctuation and transcription errors. Reserve some complete lines for evaluation rather than training on every clip.
4. First synthesize several unseen Japanese sentences from a clean reference clip. Check pronunciation, stability, noise and whether the voice remains consistent over longer lines.
5. If necessary, use the release's documented GPT/SoVITS fine-tuning WebUI workflow. Compare held-out sentences with the reference-only baseline. More diverse, clean speech is more useful than duplicates of the same catchphrase.
6. Export WAV results and play them with **Play clip** in this viewer. This already supplies audio-driven mouth motion.

## Alternative: Style-Bert-VITS2

Official project: https://github.com/litagin02/Style-Bert-VITS2

This Japanese-focused option provides dataset creation, training and style-vector controls in its WebUI. It is a useful candidate when controllable delivery is the priority. Follow the current upstream installation and dataset instructions; compare the same held-out sentences with GPT-SoVITS before choosing.

## Later integration

Run the chosen inference engine as a local backend. A small same-origin server should accept `{text, language: "ja"}` and return WAV audio, adapting to the installed engine's actual API. The browser can then analyze that audio using the same playback path. Add cancellation, timeouts and request limits. Keep any SoCLaaS credentials on that server. For accurate vowel articulation, return timestamped phonemes/visemes alongside the audio; volume analysis only estimates mouth openness.

Before installing or training, record the available GPU/VRAM, chosen upstream release, audio duration/quality and dataset permissions. No GPU size or training duration is promised here because these depend on the model release and dataset.

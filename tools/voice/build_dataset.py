"""Build unreviewed, aligned Japanese voice candidates from an extracted video WAV.

Requires faster-whisper, soundfile, numpy; run with .voice-work/media-venv.
Keeps all audio/data under the supplied dataset directory, never in tracked sources.
"""
import argparse
from dataclasses import asdict
import hashlib
import html
import json
import os
from pathlib import Path
import re
import sys
import time
import wave


def wav_pcm_digest(path):
    path = Path(path)
    try:
        with wave.open(str(path), 'rb') as wf:
            frames = wf.readframes(wf.getnframes())
        return hashlib.sha1(frames).hexdigest()[:8]
    except (wave.Error, EOFError):
        return hashlib.sha1(path.read_bytes()).hexdigest()[:8]


def migrate_annotations(root, old_records, new_records):
    root = Path(root)
    annotations_path = root / 'annotations.json'
    if not annotations_path.exists():
        return 0
    labels = json.loads(annotations_path.read_text(encoding='utf-8'))
    if not labels:
        return 0
    by_digest = {}
    ambiguous = set()
    for old in old_records:
        old_id = old.get('id')
        if old_id not in labels:
            continue
        digest = old.get('audio_sha1')
        if not digest:
            audio_path = root / old.get('audio', '')
            if not audio_path.is_file():
                continue
            digest = wav_pcm_digest(audio_path)
        if digest in by_digest and by_digest[digest] != labels[old_id]:
            ambiguous.add(digest)
        else:
            by_digest[digest] = labels[old_id]
    for digest in ambiguous:
        by_digest.pop(digest, None)
    migrated = 0
    updated = dict(labels)
    for new in new_records:
        new_id = new.get('id')
        if not new_id or new_id in updated:
            continue
        digest = new.get('audio_sha1')
        if not digest:
            audio_path = root / new.get('audio', '')
            if audio_path.is_file():
                digest = wav_pcm_digest(audio_path)
        if digest and digest in by_digest:
            updated[new_id] = by_digest[digest]
            migrated += 1
    if migrated:
        temporary = root / 'annotations.json.tmp'
        temporary.write_text(json.dumps(updated, ensure_ascii=False, indent=2), encoding='utf-8')
        temporary.replace(annotations_path)
    return migrated


def timestamp(value, srt=False):
    millis = round(value * 1000)
    hours, rem = divmod(millis, 3600000)
    minutes, rem = divmod(rem, 60000)
    seconds, ms = divmod(rem, 1000)
    return f'{hours:02}:{minutes:02}:{seconds:02}{"," if srt else "."}{ms:03}'


def groups(segment):
    words = segment.get('words') or []
    if not words:
        return [(segment['start'], segment['end'], segment['text'])]
    result, current = [], []
    for word in words:
        if current and word['end'] - current[0]['start'] > 9.2:
            result.append((current[0]['start'], current[-1]['end'], ''.join(w['word'] for w in current)))
            current = []
        current.append(word)
    if current:
        result.append((current[0]['start'], current[-1]['end'], ''.join(w['word'] for w in current)))
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--dataset', type=Path, required=True)
    parser.add_argument('--model', type=Path, required=True)
    parser.add_argument('--cuda-libs', type=Path)
    parser.add_argument('--device', choices=['cuda', 'cpu'], default='cuda')
    args = parser.parse_args()
    root = args.dataset.resolve()
    os.environ['HF_HUB_DISABLE_SYMLINKS_WARNING'] = '1'
    dll_handle = None
    if args.cuda_libs:
        libs = args.cuda_libs.resolve()
        os.environ['PATH'] = str(libs) + os.pathsep + os.environ['PATH']
        if hasattr(os, 'add_dll_directory'):
            dll_handle = os.add_dll_directory(str(libs))
    import numpy as np
    import soundfile as sf
    from faster_whisper import WhisperModel
    audio_path = root / 'audio.mono-32k.wav'
    audio, rate = sf.read(str(audio_path), dtype='float32')
    if audio.ndim != 1 or rate != 32000:
        raise ValueError('Expected 32 kHz mono audio')
    duration = len(audio) / rate
    transcript_path = root / 'transcript.auto.json'
    if transcript_path.exists():
        segments = json.loads(transcript_path.read_text(encoding='utf-8'))
        print('Reusing complete automatic transcript.', flush=True)
    else:
        print(f'Transcribing {duration:.1f}s on {args.device} using Whisper medium…', flush=True)
        model = WhisperModel(str(args.model.resolve()), device=args.device,
                             compute_type='float16' if args.device == 'cuda' else 'int8')
        iterator, info = model.transcribe(str(audio_path), language='ja', beam_size=5,
            word_timestamps=True, condition_on_previous_text=False, vad_filter=True,
            vad_parameters=dict(min_silence_duration_ms=400), hallucination_silence_threshold=1)
        segments = []
        last_report = 0
        started = time.monotonic()
        with (root / 'transcript.checkpoint.jsonl').open('w', encoding='utf-8') as checkpoint:
            for segment in iterator:
                item = asdict(segment)
                segments.append(item)
                checkpoint.write(json.dumps(item, ensure_ascii=False) + '\n')
                checkpoint.flush()
                if segment.end - last_report >= 60:
                    print(f'Audio {segment.end:.0f}/{duration:.0f}s · {len(segments)} segments · elapsed {time.monotonic()-started:.0f}s', flush=True)
                    last_report = segment.end
        transcript_path.write_text(json.dumps(segments, ensure_ascii=False, indent=2), encoding='utf-8')
    (root / 'transcript.auto.txt').write_text('\n'.join(
        f'[{timestamp(s["start"])} – {timestamp(s["end"])}] {s["text"].strip()}' for s in segments), encoding='utf-8')
    (root / 'transcript.auto.srt').write_text('\n\n'.join(
        f'{i}\n{timestamp(s["start"], True)} --> {timestamp(s["end"], True)}\n{s["text"].strip()}'
        for i, s in enumerate(segments, 1)), encoding='utf-8')
    manifest_path = root / 'manifest.jsonl'
    old_records = []
    if manifest_path.exists():
        old_records = [json.loads(line) for line in manifest_path.read_text(encoding='utf-8').splitlines() if line.strip()]
    clips = root / 'clips'
    clips.mkdir(exist_ok=True)
    records = []
    for index, segment in enumerate(segments):
        for start, end, text in groups(segment):
            text = text.strip()
            start = max(0, start - .08)
            end = min(duration, end + .12)
            if end - start < .5 or not text:
                continue
            number = len(records) + 1
            clip = audio[round(start*rate):round(end*rate)]
            digest = hashlib.sha1(clip.tobytes()).hexdigest()[:8]
            clip_id = f'dj_story_{number:04}_{digest}'
            relative = 'clips/' + clip_id + '.wav'
            sf.write(str(root / relative), clip, rate, subtype='PCM_16')
            audio_sha1 = wav_pcm_digest(root / relative)
            (clips / (clip_id + '.txt')).write_text(text, encoding='utf-8')
            flags = ['transcript_unreviewed', 'speaker_unverified', 'style_unlabelled']
            if not 3 <= end-start <= 10: flags.append('outside_reference_duration')
            if segment['avg_logprob'] < -0.7: flags.append('low_asr_confidence')
            if segment['no_speech_prob'] > .3: flags.append('possible_non_speech')
            if float(np.max(np.abs(clip))) >= .999: flags.append('possible_clipping')
            if re.search(r'音楽|拍手|字幕|ご視聴', text): flags.append('check_noise_or_hallucination')
            records.append(dict(id=clip_id, audio=relative, audio_sha1=audio_sha1, text=text, language='ja', start=start, end=end,
                duration=end-start, speaker='unverified', style='unlabelled', approved=False,
                transcript_source='faster-whisper-medium', avg_logprob=segment['avg_logprob'], flags=flags,
                source_url='https://www.youtube.com/watch?v=_YV61jW2BSQ', source_segment=index))
    with manifest_path.open('w', encoding='utf-8') as f:
        for record in records: f.write(json.dumps(record, ensure_ascii=False) + '\n')
    migrate_annotations(root, old_records, records)
    with (root / 'review.tsv').open('w', encoding='utf-8-sig') as f:
        f.write('id\tstart\tend\tduration\tspeaker\tstyle\tapproved\ttext\tflags\n')
        for r in records:
            f.write('\t'.join([r['id'], f'{r["start"]:.3f}', f'{r["end"]:.3f}', f'{r["duration"]:.3f}',
                               'unverified', 'unlabelled', 'false', r['text'].replace('\t',' ').replace('\n',' '), ','.join(r['flags'])]) + '\n')
    (root / 'gpt-sovits.candidates.list').write_text('\n'.join(
        f'{(root / r["audio"]).as_posix()}|dream_journey_candidate|JA|{r["text"].replace("|", " ")}' for r in records), encoding='utf-8')
    # Deliberately no approved training list: neither speaker nor transcript has been checked by a person.
    rows = []
    for r in records:
        esc = html.escape
        rows.append(f'<tr><td>{r["id"]}<br>{timestamp(r["start"])} · {r["duration"]:.1f}s</td>'
                    f'<td><audio controls preload="none" src="{esc(r["audio"], quote=True)}"></audio></td>'
                    f'<td lang="ja">{esc(r["text"])}</td><td>{esc(", ".join(r["flags"]))}</td></tr>')
    (root / 'review.html').write_text('<!doctype html><meta charset="utf-8"><title>Dream Journey voice review</title>'
        '<style>body{font:15px system-ui;margin:24px;background:#211c28;color:#eee}td{padding:12px;border-bottom:1px solid #54465e}'
        'audio{width:260px}table{width:100%}td:last-child{font-size:12px;color:#c5b5d1}th{text-align:left}</style>'
        '<h1>Dream Journey voice candidates</h1><p><a href="http://localhost:9870/voice-review.html">Open editable emotion and transcript review</a> (local voice server required).</p><p>Automatic Japanese transcription. '
        'Listen for other speakers, music, clipped words and text errors. Edit review.tsv to record corrections and styles.</p>'
        '<table><tr><th>Clip / source time</th><th>Listen</th><th>Automatic text</th><th>Review flags</th></tr>' + ''.join(rows) + '</table>', encoding='utf-8')
    summary = dict(source_duration_seconds=float(duration), asr_segments=len(segments), candidate_clips=len(records),
        candidate_seconds=float(sum(r['duration'] for r in records)), reference_length_candidates=int(sum(3 <= r['duration'] <= 10 for r in records)),
        approved_clips=0, model='Systran/faster-whisper-medium', device=args.device,
        sample_rate=int(rate), channels=1, transcript_reviewed=False, speakers_verified=False)
    (root / 'dataset-summary.json').write_text(json.dumps(summary, indent=2), encoding='utf-8')
    (root / 'README.md').write_text('# Dream Journey story voice candidates\n\n'
        'Source: https://www.youtube.com/watch?v=_YV61jW2BSQ\n\n'
        'source/ contains the downloaded video, metadata and YouTube automatic captions (when available). '
        'audio.mono-32k.wav is the extracted, unnormalized PCM audio. No denoising or voice separation was applied.\n\n'
        'transcript.auto.json/.txt/.srt contain local automatic Japanese transcription and source timestamps. '
        'clips/ contains aligned mono WAV clips and corresponding .txt labels. '
        'Open http://localhost:9870/voice-review.html to listen, correct Japanese text, label emotions, verify the speaker and approve clips. '
        'Save changes stores annotations.json, reviewed-manifest.jsonl and gpt-sovits.reviewed.list. '
        'Approved 3–10 second emotion-labelled clips become selectable references in the VTuber speech tab. '
        'review.html and review.tsv are also included for offline listening/review; editing the TSV does not change server annotations.\n\n'
        'All clips have speaker=unverified and approved=false. This is a candidate dataset, not verified single-speaker training data. '
        'gpt-sovits.candidates.list is a convenience import format with automatic labels; review before training. '
        'manifest.jsonl preserves source timing, confidence and review flags. No training has been started.\n', encoding='utf-8')
    print(json.dumps(summary), flush=True)


if __name__ == '__main__':
    main()

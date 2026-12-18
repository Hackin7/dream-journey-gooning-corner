"""Local review annotations and emotion-reference selection; no ML dependencies."""
import json
from pathlib import Path
import threading

_WRITE_LOCK = threading.Lock()
EMOTIONS = ['calm', 'cheerful', 'teasing', 'serious', 'angry', 'sad', 'surprised', 'gentle', 'excited']


def dataset_root(work):
    return Path(work) / 'datasets' / 'dream-journey-story'


def records(work):
    root = dataset_root(work)
    manifest = root / 'manifest.jsonl'
    if not manifest.exists():
        return []
    annotations = root / 'annotations.json'
    labels = json.loads(annotations.read_text(encoding='utf-8')) if annotations.exists() else {}
    result = []
    for line in manifest.read_text(encoding='utf-8').splitlines():
        item = json.loads(line)
        item.update(labels.get(item['id'], {}))
        result.append(item)
    return result


def safe_audio(work, item):
    root = dataset_root(work).resolve()
    path = (root / item['audio']).resolve()
    path.relative_to(root)
    if path.suffix != '.wav' or not path.is_file():
        raise ValueError('Missing audio clip')
    return path


def save_labels(work, updates):
    if not isinstance(updates, dict) or len(updates) > 5000:
        raise ValueError('Expected clip annotations')
    with _WRITE_LOCK:
        known = {r['id']: r for r in records(work)}
        clean = {}
        for clip_id, value in updates.items():
            if clip_id not in known or not isinstance(value, dict):
                raise ValueError('Unknown clip')
            text, style = value.get('text'), value.get('style')
            speaker, approved = value.get('speaker'), value.get('approved')
            if not isinstance(text, str) or not 1 <= len(text.strip()) <= 2000:
                raise ValueError('Each clip needs its Japanese transcript')
            if not isinstance(style, str) or not 1 <= len(style.strip()) <= 48 or any(ord(c) < 32 for c in style):
                raise ValueError('Emotion must be 1–48 characters')
            if style.strip() == 'original':
                raise ValueError('Choose an emotion label other than the reserved name original')
            if speaker not in ['unverified', 'dream_journey', 'other'] or not isinstance(approved, bool):
                raise ValueError('Invalid speaker or approval')
            if approved and speaker != 'dream_journey':
                raise ValueError('Only verified Dream Journey clips can be approved')
            if approved:
                safe_audio(work, known[clip_id])
            clean[clip_id] = dict(text=text.strip(), style=style.strip(), speaker=speaker, approved=approved)
        root = dataset_root(work)
        annotations = root / 'annotations.json'
        merged = json.loads(annotations.read_text(encoding='utf-8')) if annotations.exists() else {}
        merged.update(clean)
        temporary = root / 'annotations.json.tmp'
        temporary.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding='utf-8')
        temporary.replace(annotations)
        reviewed = records(work)
        (root / 'reviewed-manifest.jsonl').write_text(''.join(json.dumps(r, ensure_ascii=False)+'\n' for r in reviewed), encoding='utf-8')
        (root / 'gpt-sovits.reviewed.list').write_text('\n'.join(
            f'{safe_audio(work,r).as_posix()}|dream_journey|JA|{r["text"].replace("|"," ").replace(chr(10)," ")}'
            for r in reviewed if r['approved'] and r['speaker'] == 'dream_journey'), encoding='utf-8')
        return len(clean)


def style_references(work):
    candidates = {}
    for item in records(work):
        if not item['approved'] or item['speaker'] != 'dream_journey' or item['style'] == 'unlabelled':
            continue
        if not 3 <= item['duration'] <= 10:
            continue
        try:
            safe_audio(work, item)
        except (ValueError, OSError):
            continue
        candidates.setdefault(item['style'], []).append(item)
    return {style: min(items, key=lambda r: abs(r['duration']-6)) for style, items in candidates.items()}


def reference_for(work, style='original'):
    if style == 'original':
        return Path(work)/'reference.wav', (Path(work)/'reference.auto.txt').read_text(encoding='utf-8-sig')
    if not isinstance(style, str):
        raise ValueError('Invalid emotion')
    item = style_references(work).get(style)
    if item is None:
        raise ValueError('Approve a 3–10 second Dream Journey clip with this emotion first')
    return safe_audio(work, item), item['text']

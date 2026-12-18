"""Fixed Japanese lines pre-generated once so the overlay can speak instantly.

Lines are worded and sampled for a calm, neutral delivery. Each generated WAV is recorded in
lines/manifest.json with the text, reference style and sampling used; changing any of them makes
the line stale so the server regenerates it on its next start.
"""
import json
import re
from pathlib import Path

LINES = {
    'finished-1': '作業が終わりました。',
    'finished-2': '終わったよ。確認してね。',
    'permission-1': '確認をお願いします。',
    'failed-1': '失敗したみたい。',
    'several-1': 'いくつか終わりました。',
}
# GPT-SoVITS sampling: lower temperature / top_p than the defaults (1, 1) gives steadier, flatter prosody.
SAMPLING = {'top_k': 5, 'top_p': 0.8, 'temperature': 0.6}
# Reference style used for lines when an approved clip with this label exists (else 'original').
PREFERRED_STYLE = 'calm'
LINE_NAME_RE = re.compile(r'^[a-z]+-\d$')


def line_path(work: Path, name: str) -> Path:
    return Path(work) / 'lines' / (name + '.wav')


def _manifest_path(work: Path) -> Path:
    return Path(work) / 'lines' / 'manifest.json'


def _manifest(work: Path) -> dict:
    try:
        return json.loads(_manifest_path(work).read_text(encoding='utf-8'))
    except (OSError, ValueError):
        return {}


def _signature(name: str, style: str, ref=None) -> dict:
    sig = {'text': LINES[name], 'style': style, 'sampling': SAMPLING}
    if ref is not None:
        sig['ref'] = {'audio': str(ref[0]), 'text': ref[1]}
    return sig


def available_lines(work: Path):
    return [name for name in LINES if line_path(work, name).is_file()]


def stale_lines(work: Path, style: str, ref=None):
    """Lines whose WAV is missing or was generated with different text, style, reference or sampling."""
    recorded = _manifest(work)
    return [name for name in LINES
            if not line_path(work, name).is_file() or recorded.get(name) != _signature(name, style, ref)]


def record_line(work: Path, name: str, style: str, ref=None) -> None:
    recorded = _manifest(work)
    recorded[name] = _signature(name, style, ref)
    _manifest_path(work).write_text(json.dumps(recorded, ensure_ascii=False, indent=1), encoding='utf-8')

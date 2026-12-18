"""Fixed Japanese lines pre-generated once so the overlay can speak instantly."""
import re
from pathlib import Path

LINES = {
    'finished-1': 'お疲れさま、終わったよ！',
    'finished-2': 'できたみたい。見てみて？',
    'permission-1': 'ねえ、ちょっと確認してほしいことがあるの',
    'failed-1': 'うーん、うまくいかなかったみたい…',
    'several-1': 'いくつか終わってるよ！',
}
LINE_NAME_RE = re.compile(r'^[a-z]+-\d$')


def line_path(work: Path, name: str) -> Path:
    return Path(work) / 'lines' / (name + '.wav')


def available_lines(work: Path):
    return [name for name in LINES if line_path(work, name).is_file()]


def missing_lines(work: Path):
    return [name for name in LINES if not line_path(work, name).is_file()]

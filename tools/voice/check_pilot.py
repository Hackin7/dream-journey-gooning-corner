import difflib
import json
import os
import pathlib
import re

w = pathlib.Path(".voice-work").resolve()
lib = w / "venv/Lib/site-packages/torch/lib"
os.environ["PATH"] = str(lib) + os.pathsep + os.environ["PATH"]
handle = os.add_dll_directory(str(lib))
from faster_whisper import WhisperModel

model = WhisperModel(
    str(
        next(
            (w / "asr-models/models--Systran--faster-whisper-small/snapshots").iterdir()
        )
    ),
    device="cuda",
    compute_type="float16",
)
d = w / "datasets/dream-journey-story"


def norm(s):
    return re.sub(r"[^一-龥ぁ-んァ-ヶー]", "", s)


def check(path, text):
    seg, _ = model.transcribe(
        str(path), language="ja", beam_size=3, condition_on_previous_text=False
    )
    hyp = "".join(s.text for s in seg)
    return hyp, round(difflib.SequenceMatcher(None, norm(text), norm(hyp)).ratio(), 3)


(w / "dj-v1").mkdir(exist_ok=True)
with (w / "dj-v1/check.jsonl").open("x", encoding="utf8") as f:
    for line in (d / "reviewed-manifest.jsonl").read_text("utf8").splitlines():
        r = json.loads(line)
        if 2.1 <= r["duration"] <= 9.6:
            hyp, score = check(d / r["audio"], r["text"])
            print(
                json.dumps([int(r["id"][-4:]), score, hyp], ensure_ascii=False),
                file=f,
                flush=True,
            )

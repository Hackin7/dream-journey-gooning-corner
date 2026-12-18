"""Make a local listening comparison with a separate automatic intelligibility check."""

import difflib
import json
import os
import re
import wave
from html import escape
from pathlib import Path
from statistics import mean

work = Path(".voice-work").resolve()
folder = work / "dj-v1/eval"
lib = work / "venv/Lib/site-packages/torch/lib"
os.environ["PATH"] = str(lib) + os.pathsep + os.environ["PATH"]
handle = os.add_dll_directory(str(lib))
from faster_whisper import WhisperModel

asr = WhisperModel(
    str(
        next(
            (
                work / "asr-models/models--Systran--faster-whisper-medium/snapshots"
            ).iterdir()
        )
    ),
    device="cuda",
    compute_type="float16",
)


def normalize(s):
    return re.sub(r"[^一-龥ぁ-んァ-ヶー]", "", s)


def score(path, text):
    with wave.open(str(path)) as f:
        seconds = f.getnframes() / f.getframerate()
    segments, _ = asr.transcribe(
        str(path), language="ja", beam_size=5, condition_on_previous_text=False
    )
    hyp = "".join(s.text for s in segments)
    return {
        "file": path.name,
        "seconds": round(seconds, 2),
        "recognized": hyp,
        "similarity": round(
            difflib.SequenceMatcher(None, normalize(text), normalize(hyp)).ratio(), 4
        ),
    }


html = """<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Dream Journey · listening test</title>
<style>body{background:#16131d;color:#f8f5ff;font:16px/1.5 system-ui;max-width:860px;margin:auto;padding:24px}
article{background:#25202f;border-radius:14px;margin:16px 0;padding:20px}
section{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:16px}audio{width:100%}
h2{font-size:19px;font-weight:500}small{color:#c6b2df}summary{cursor:pointer}</style>
<h1>Dream Journey · listening test</h1><p>Both voices use the Christmas reference, normal speed and seed 42.
Compare the spoken words, tone and rhythm. Expand a recording to see what Whisper heard.
Automatic transcripts can contain errors.</p>"""
holdout = (folder.parent / "holdout.list").read_text("utf8").splitlines()
rows = []
for i, path in enumerate(sorted(folder.glob("original-*.wav"))):
    text = path.with_suffix(".txt").read_text("utf8")
    group = "Held out" if i < len(holdout) else "New sentence"
    html += f'<article><small>{i + 1:02} · {group}</small><h2 lang="ja">{escape(text)}</h2><section>'
    row = {"text": text, "group": group}
    for key, label in [("original", "Original"), ("dj-v1", "Dream Journey v1")]:
        wav = folder / f"{key}-{i:02}.wav"
        assert text == wav.with_suffix(".txt").read_text("utf8")
        item = row[key] = score(wav, text)
        html += f"""<div>{label} · {item["seconds"]} s<audio controls preload="none" src="{wav.name}"></audio>
        <details><summary>Automatic transcript</summary><span lang="ja">{escape(item["recognized"])}</span></details></div>"""
    rows.append(row)
    print(i, row["original"]["similarity"], row["dj-v1"]["similarity"], flush=True)
    html += "</section></article>"
assert len(rows) == len(holdout) + 3
html += '<script>document.addEventListener("play",e=>{for(const a of document.querySelectorAll("audio"))if(a!==e.target)a.pause()},true)</script></html>'
(folder / "index.html").write_text(html, "utf8")
(folder / "results.json").write_text(
    json.dumps(rows, ensure_ascii=False, indent=2), "utf8"
)
for model in ("original", "dj-v1"):
    print(
        model,
        mean(r[model]["similarity"] for r in rows),
        sum(r[model]["similarity"] == 1 for r in rows),
    )

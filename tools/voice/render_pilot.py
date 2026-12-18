import json
import sys
import urllib.request
import wave
from pathlib import Path

out = Path(".voice-work/dj-v1")
dest = out / "eval"
dest.mkdir(exist_ok=True)
sentences = [
    line.split("|")[-1]
    for line in (out / "holdout.list").read_text("utf8").splitlines()
]
sentences += [
    "こんにちは。今日は何をお話ししましょうか。",
    "昨日、駅の近くでリンゴを三つ買いました。",
    "明日の朝、七時にここで会いましょう。",
]
with urllib.request.urlopen("http://127.0.0.1:9870/api/status") as response:
    status = json.load(response)
models = sys.argv[1:] or ["original", "dj-v1"]
if status["state"] != "ready" or any(m not in status["models"] for m in models):
    raise ValueError("Wait for the selected models to be available")
for model in models:
    for i, text in enumerate(sentences):
        path = dest / f"{model}-{i:02}.wav"
        payload = json.dumps(
            {"text": text, "model": model, "style": "original", "speed": 1}
        ).encode()
        req = urllib.request.Request(
            "http://127.0.0.1:9870/api/tts",
            data=payload,
            headers={"Content-Type": "application/json"},
        )
        path.write_bytes(urllib.request.urlopen(req, timeout=100).read())
        path.with_suffix(".txt").write_text(text, "utf8")
        with wave.open(str(path)) as f:
            print(path.name, round(f.getnframes() / f.getframerate(), 2), flush=True)

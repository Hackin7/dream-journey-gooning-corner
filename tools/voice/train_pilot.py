"""Local v2 pilot. Run with the voice venv from the repository root."""

import json
import os
import subprocess
import sys
from pathlib import Path

import yaml

work = Path(".voice-work").resolve()
repo = work / "GPT-SoVITS"
src = repo / "GPT_SoVITS"
base = src / "pretrained_models"
weights = base / "gsv-v2final-pretrained"
out = work / "dj-v1"
data = work / "datasets/dream-journey-story"
os.environ.update(
    version="v2",
    PYTHONUTF8="1",
    HF_HOME=str(work / "hf-cache"),
    PYTHONPATH=os.pathsep.join(map(str, [repo, src])),
    PATH=str(work / "bin") + os.pathsep + os.environ["PATH"],
    MPLCONFIGDIR=str(work / "mpl-cache"),
    CUDA_VISIBLE_DEVICES="0",
    OMP_NUM_THREADS="2",
    inp_text=str(out / "train.list"),
    inp_wav_dir=str(data / "clips"),
    exp_name="dj",
    i_part="0",
    all_parts="1",
    opt_dir=str(out),
    is_half="True",
    bert_pretrained_dir=str(base / "chinese-roberta-wwm-ext-large"),
    cnhubert_base_dir=str(base / "chinese-hubert-base"),
    pretrained_s2G=str(weights / "s2G2333k.pth"),
    s2config_path=str(src / "configs/s2.json"),
    hz="25hz",
    PYTHONHASHSEED="42",
)


def run(file, *args):
    print("Starting", file, flush=True)
    subprocess.run([sys.executable, "-u", str(file), *args], cwd=repo, check=True)


def prepare():
    # Story-specific shortlist based on the Japanese dialogue. ASR agreement is provisional.
    candidates = {
        1,
        3,
        6,
        7,
        8,
        9,
        11,
        12,
        13,
        19,
        20,
        24,
        29,
        30,
        31,
        34,
        35,
        38,
        40,
        42,
        43,
        44,
        46,
        47,
        48,
        49,
        50,
        52,
        56,
        62,
        63,
        64,
        65,
        67,
        70,
        73,
        74,
        77,
        80,
        81,
        82,
        83,
        84,
        85,
        86,
        87,
        94,
        95,
        96,
        101,
        102,
        103,
        105,
        106,
        107,
        112,
        115,
        116,
        117,
        118,
        123,
        125,
        126,
        131,
        143,
        144,
        145,
        146,
        147,
        149,
        151,
        154,
        155,
        156,
        157,
        158,
        159,
        161,
        164,
        165,
        169,
        170,
        171,
        173,
        174,
        175,
        176,
        177,
        178,
        179,
        181,
        187,
        192,
        193,
        194,
        201,
        205,
        212,
        213,
        215,
        216,
        217,
        218,
        222,
        223,
        224,
        225,
        227,
        228,
        229,
        232,
        233,
        234,
        235,
        237,
        240,
    }
    scores = {
        i: s
        for i, s, _ in map(
            json.loads, (out / "check.jsonl").read_text("utf8").splitlines()
        )
    }
    if 240 not in scores:
        raise ValueError("Wait for transcript checks")
    if (out / "train.list").exists():
        raise FileExistsError(
            "Pilot already prepared. Archive dj-v1 before changing the split."
        )
    sets = {"train": [], "holdout": []}
    for line in (data / "reviewed-manifest.jsonl").read_text("utf8").splitlines():
        r = json.loads(line)
        i = int(r["id"][-4:])
        if (
            i not in candidates
            or scores.get(i, 0) < 0.9
            or r["speaker"] != "dream_journey"
        ):
            continue
        text = r["text"].replace(" ", "").replace("馬娘", "ウマ娘")
        group = (
            "holdout"
            if i in {6, 24, 46, 80, 96, 117, 143, 165, 177, 216, 232, 235}
            else "train"
        )
        sets[group].append(f"{(data / r['audio']).as_posix()}|dream_journey|JA|{text}")
    for name, lines in sets.items():
        print(name, len(lines), flush=True)
        if not lines:
            raise ValueError(name)
        (out / (name + ".list")).write_text("\n".join(lines) + "\n", "utf8")
    for script in sorted((src / "prepare_datasets").glob("[123]-*.py")):
        run(script)
    for source, target, header in [
        ("2-name2text-0.txt", "2-name2text.txt", ""),
        ("6-name2semantic-0.tsv", "6-name2semantic.tsv", "item_name\tsemantic_audio\n"),
    ]:
        rows = (out / source).read_text("utf8")
        if {l.split("\t")[0] for l in rows.splitlines()} != {
            Path(l.split("|")[0]).name for l in sets["train"]
        }:
            raise ValueError("Incomplete " + source)
        (out / target).write_text(header + rows, "utf8")


def train():
    (out / "weights").mkdir(exist_ok=True)
    s2 = json.loads((src / "configs/s2.json").read_text())
    s2.update(
        name="dj",
        version="v2",
        save_weight_dir=str(out / "weights"),
        s2_ckpt_dir=str(out / "logs_s2"),
    )
    s2["model"]["version"] = "v2"
    s2["data"]["exp_dir"] = str(out)
    s2["train"].update(
        batch_size=2,
        epochs=4,
        gpu_numbers="0",
        log_interval=10,
        pretrained_s2G=str(weights / "s2G2333k.pth"),
        pretrained_s2D=str(weights / "s2D2333k.pth"),
        if_save_latest=True,
        if_save_every_weights=True,
        save_every_epoch=2,
    )
    (out / "s2.json").write_text(json.dumps(s2, indent=2))
    s1 = yaml.safe_load((src / "configs/s1longer-v2.yaml").read_text("utf8"))
    s1.update(
        output_dir=str(out / "logs_s1"),
        pretrained_s1=str(next(weights.glob("s1*.ckpt"))),
        train_semantic_path=str(out / "6-name2semantic.tsv"),
        train_phoneme_path=str(out / "2-name2text.txt"),
    )
    s1["train"].update(
        batch_size=4,
        epochs=6,
        save_every_n_epoch=3,
        if_save_latest=True,
        if_save_every_weights=True,
        half_weights_save_dir=str(out / "weights"),
        exp_name="dj",
    )
    s1["data"]["num_workers"] = 1
    (out / "s1.yaml").write_text(yaml.safe_dump(s1))
    for stage in ("s2", "s1"):
        if stage not in sys.argv:
            continue
        script = (
            (src / (stage + "_train.py"))
            .read_text("utf8")
            .replace("num_workers=6", "num_workers=1")
        )
        if stage == "s2":
            # Single GPU on Windows. Avoid Gloo gradient copies and spawned workers.
            script = (
                script[: script.index("    mp.spawn(")]
                + "    run(0, 1, hps)\n\n"
                + script[script.index("def run(") :]
            )
            script = (
                script[: script.index("    dist.init_process_group(")]
                + script[script.index("    torch.manual_seed(") :]
            )
            script = script.replace(
                "net_g = DDP(net_g, device_ids=[rank], find_unused_parameters=True)",
                "pass",
            )
            script = script.replace(
                "net_d = DDP(net_d, device_ids=[rank], find_unused_parameters=True)",
                "pass",
            )
            script = script.replace("net_g.module.", "net_g.").replace(
                "net_d.module.", "net_d."
            )
            script = (
                script.replace("num_workers=1,", "num_workers=0,")
                .replace("persistent_workers=True,", "")
                .replace("prefetch_factor=4,", "")
            )
        local = out / (stage + "_train.py")
        local.write_text(script, "utf8")
        run(local, "-c", str(out / ("s2.json" if stage == "s2" else "s1.yaml")))


if "prepare" in sys.argv:
    prepare()
if "select" in sys.argv:
    import shutil

    gpt = out / "weights/dj-e6.ckpt"
    (sovits,) = (out / "weights").glob("dj_e4_s*.pth")
    if not gpt.is_file():
        raise FileNotFoundError(gpt)
    staging = out / "selected.tmp"
    staging.mkdir()
    # The unblended epoch-six GPT dropped words on held-out Japanese lines.
    # Keep the acoustic fine-tune intact and interpolate only the language model.
    import torch

    torch.set_num_threads(2)
    original = torch.load(next(weights.glob("s1*.ckpt")), map_location="cpu")
    trained = torch.load(gpt, map_location="cpu")
    for name, value in original["weight"].items():
        if value.is_floating_point():
            mixed = torch.lerp(
                value.float(), trained["weight"][name].float(), 0.15
            ).half()
            if not torch.isfinite(mixed).all():
                raise ValueError(f"Invalid GPT values in {name}")
            original["weight"][name] = mixed
    original["info"] = "Dream Journey v1, GPT epoch 6 mixed at 15 percent"
    torch.save(original, staging / "gpt.ckpt")
    shutil.copyfile(sovits, staging / "sovits.pth")
    staging.rename(out / "selected")
if "s1" in sys.argv or "s2" in sys.argv:
    train()

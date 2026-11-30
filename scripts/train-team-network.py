"""Train a shared two-head action-value network from partnership self-play."""

import argparse
import json
from pathlib import Path
import subprocess

import numpy as np
import torch
from torch import nn
from torch.nn import functional as F


FEATURES = 156
PARTNERSHIP_FEATURES = 172
ACTIONS = 69
HIDDEN = (128, 96, 64)


class TeamNetwork(nn.Module):
    def __init__(self, features=FEATURES):
        super().__init__()
        self.features = features
        sizes = (features, *HIDDEN, ACTIONS * 2)
        self.layers = nn.ModuleList(nn.Linear(a, b) for a, b in zip(sizes, sizes[1:]))

    def forward(self, value):
        for layer in self.layers[:-1]:
            value = F.relu(layer(value))
        return self.layers[-1](value)

    def parameters_for_game(self):
        return np.concatenate([
            torch.cat([layer.weight, layer.bias[:, None]], dim=1).detach().cpu().numpy().ravel()
            for layer in self.layers
        ]).astype("<f4")

    def load_game_parameters(self, values, source_features):
        size = sum(layer.weight.numel() + layer.bias.numel() for layer in self.layers)
        size += (source_features - self.features) * self.layers[0].out_features
        if len(values) != size:
            raise ValueError("Unexpected size of game network")
        offset = 0
        with torch.no_grad():
            for index, layer in enumerate(self.layers):
                inputs = layer.in_features if index else source_features
                size = layer.out_features * (inputs + 1)
                weights = torch.as_tensor(values[offset:offset + size], dtype=layer.weight.dtype, device=layer.weight.device)
                weights = weights.view(layer.out_features, inputs + 1)
                shared = min(inputs, layer.in_features)
                layer.weight.zero_()
                layer.weight[:, :shared].copy_(weights[:, :shared])
                layer.bias.copy_(weights[:, -1])
                offset += size


def evaluate_actions(model, rows, score_play=False):
    features = model.features
    logits = model(rows[:, :features].float() / 16)
    action = rows[:, features:features + 1].long()
    win = logits.gather(1, action).squeeze(1)
    pair = logits.gather(1, action + ACTIONS).squeeze(1)
    targets = rows[:, features + 1:].float()
    known = targets[:, 1] >= 0
    loss_win = F.binary_cross_entropy_with_logits(win, targets[:, 0])
    # In score-aware play the second target counts achieved allied and denied opposing contracts.
    outcome = targets[:, 1] / 4 if score_play else targets[:, 1]
    pair_loss = F.binary_cross_entropy_with_logits(pair, outcome.clamp(0, 1), reduction="none")
    loss_pair = (pair_loss * known).sum() / known.sum().clamp(min=1)
    return loss_win, loss_pair


def dataset(folders, device, row_size):
    paths = [path for folder in folders for path in sorted(folder.glob("*.samples"))]
    if not paths or any(p.stat().st_size == 0 or p.stat().st_size % row_size for p in paths):
        raise ValueError("Incomplete self-play data")
    total = sum(p.stat().st_size // row_size for p in paths)
    data = torch.empty((total, row_size), dtype=torch.int8, device=device)
    offset = 0
    for path in paths:
        rows = np.fromfile(path, dtype=np.int8).reshape(-1, row_size)
        data[offset:offset + len(rows)].copy_(torch.from_numpy(rows))
        offset += len(rows)
    return data


def fit(model, data, stage, device, score_play=False):
    epochs = 5 if stage == 1 else 3
    size = 8192 if device.type == "cuda" else 4096
    validation = max(1, min(16384, len(data) // 20))
    train, held_out = data[:-validation], data[-validation:]
    optimizer = torch.optim.AdamW(model.parameters(), lr=(.0012 if score_play else .0025) * .83 ** (stage - 1), weight_decay=.0008)
    for epoch in range(epochs):
        model.train()
        for ids in torch.randperm(len(train), device=device).split(size):
            optimizer.zero_grad(set_to_none=True)
            win, pair = evaluate_actions(model, train[ids], score_play)
            (win + (1 if score_play else 1.25) * pair).backward()
            optimizer.step()
        model.eval()
        with torch.no_grad():
            win, pair = evaluate_actions(model, held_out, score_play)
        target = "team tactics" if score_play else "joint contract"
        print(f"Stage {stage}, epoch {epoch + 1}/{epochs}  win loss {win.item():.4f}  {target} loss {pair.item():.4f}", flush=True)


def run_stage(generator, stage_dir, games, seed, threads, previous, score_play, features):
    command = [str(generator), str(games), str(seed), str(threads), stage_dir.name]
    if previous:
        command.append(previous.name)
    if score_play:
        command.append("--partnership" if features == PARTNERSHIP_FEATURES else "--score-play")
    with subprocess.Popen(command, cwd=stage_dir.parent, text=True, stdout=subprocess.PIPE) as child:
        result = None
        for line in child.stdout:
            line = line.strip()
            if line.startswith("{"):
                result = json.loads(line)
            else:
                print(line, flush=True)
        if child.wait() or not result or result["games"] != games:
            raise RuntimeError("Self-play did not complete the requested games")
    sample_bytes = sum(p.stat().st_size for p in stage_dir.glob("*.samples"))
    if sample_bytes != games * 6 * (features + 3):
        raise ValueError("Unexpected size of self-play dataset")
    actual = games * 6
    print(json.dumps({**result, "samples":actual}), flush=True)
    return {**result, "samples":actual, "seed":seed, "scorePlay":score_play, "features":features}


def read_game_model(filename):
    return json.loads(filename.read_text(encoding="utf-8").split("=", 1)[1].strip().rstrip(";"))


def export(model, baseline, filename, stages, device, score_play=False):
    current = read_game_model(baseline)
    summary = {key:sum(stage[key] for stage in stages) for key in ("games", "rounds", "discarded", "neuralTurns", "samples")}
    current["playNetwork" if score_play else "teamNetwork"] = {
        "version":1, "strength":1, "featureCount":model.features, "weights":None,
        "training":{**summary, "stageSeeds":[str(stage["seed"]) for stage in stages], "device":device.type}
    }
    weights = [str(round(float(x), 7)) for x in model.parameters_for_game()]
    lines = [", ".join(weights[i:i + 12]) for i in range(0, len(weights), 12)]
    params = "[\n      " + ",\n      ".join(lines) + "\n    ]"
    contents = json.dumps(current, indent=2).replace('"weights": null', '"weights": ' + params)
    filename.write_text("// Generated by scripts/train-team-network.py.\nglobalThis.FortyOneBotModel = " + contents + ";\n", encoding="utf-8")
    print("Finished neural self-play " + json.dumps(summary), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("generator", type=Path)
    parser.add_argument("--baseline", type=Path, default=Path("bot-model.js"))
    parser.add_argument("--games", type=int, default=1_000_000)
    parser.add_argument("--stages", type=int, default=5)
    parser.add_argument("--threads", type=int, default=12)
    parser.add_argument("--seed", type=int, default=73271082017)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--score-play", action="store_true", help="Train card play from score-aware games")
    modes.add_argument("--partnership", action="store_true", help="Also learn from public leads, discards and partnership roles")
    args = parser.parse_args()
    if min(args.games, args.stages, args.threads) < 1 or args.games < args.stages:
        parser.error("Positive games, stages, and threads required")
    root, generator = args.directory.resolve(), args.generator.resolve()
    root.mkdir(parents=True, exist_ok=True)
    torch.manual_seed(args.seed)
    torch.set_float32_matmul_precision("high")
    torch.set_num_threads(min(8, args.threads))
    device = torch.device("cuda" if torch.cuda.is_available() else "cpu")
    print(f"Training device {torch.cuda.get_device_name(0) if device.type == 'cuda' else 'CPU'}", flush=True)
    features = PARTNERSHIP_FEATURES if args.partnership else FEATURES
    score_play = args.score_play or args.partnership
    model, reports, folders = TeamNetwork(features).to(device), [], []
    initial = None
    if score_play:
        baseline = read_game_model(args.baseline)
        network = baseline.get("playNetwork", baseline["teamNetwork"])
        model.load_game_parameters(network["weights"], network.get("featureCount", FEATURES))
        initial = root / "initial.bin"
        model.parameters_for_game().tofile(initial)
    for stage in range(1, args.stages + 1):
        count = stage * args.games // args.stages - (stage - 1) * args.games // args.stages
        # Disjoint ranges within the native generator's bijective episode seed sequence.
        seed = (args.seed + ((stage - 1) * args.games // args.stages) * 0x9E3779B97F4A7C15) % (1 << 64)
        folder = root / f"stage-{stage}"
        folders.append(folder)
        checkpoint = root / f"stage-{stage}.pt"
        scores = root / f"stage-{stage}.json"
        weights = root / f"stage-{stage}.bin"
        if checkpoint.exists() and scores.exists() and weights.exists():
            report = json.loads(scores.read_text())
            if (report["games"] != count or report["seed"] != seed
                    or report.get("scorePlay", False) != score_play or report.get("features", FEATURES) != features):
                raise ValueError("Checkpoint does not match games, seed, or training mode")
            model.load_state_dict(torch.load(checkpoint, map_location=device, weights_only=True))
            reports.append(report)
            print(f"Resumed stage {stage} with {count} completed games", flush=True)
            continue
        print(f"Self-play stage {stage}/{args.stages}, {count} games", flush=True)
        previous = root / f"stage-{stage - 1}.bin" if stage > 1 else initial
        report = run_stage(generator, folder, count, seed, args.threads, previous, score_play, features)
        data = dataset(folders, device, features + 3)
        fit(model, data, stage, device, score_play)
        del data
        torch.save(model.state_dict(), checkpoint)
        model.parameters_for_game().tofile(weights)
        scores.write_text(json.dumps(report))
        reports.append(report)
    export(model, args.baseline, root / "candidate.cjs", reports, device, score_play)


if __name__ == "__main__":
    main()

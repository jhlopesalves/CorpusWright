"""Execute an explicitly bounded slice of the frozen draws on a private runner."""
import argparse
import hashlib
import json
from pathlib import Path

from driver import Driver
from sealed_journal import draw_schedule, evaluate_draw, records, save_batch
from verify_frozen_test import FRESH, frozen, load_fresh, null_budget, offered
from run import write_atomic


def shard(driver, source, groups, size, unequal, ratio, start, stop, dest):
    """Save each result separately, preserving the global draw number and seeds."""
    assert 0 <= start < stop
    dest.mkdir(parents=True, exist_ok=True)
    prior = {row["draw"]: row for row in records(dest)}
    expected = list(range(start, stop))
    actual = []
    for draw, a, b, plant_seed in draw_schedule(groups, size, unequal, stop):
        if draw < start:
            continue
        if draw in prior:
            row = prior[draw]
            assert (row["a"], row["b"], row["plant_seed"]) == (a, b, plant_seed)
        else:
            row = evaluate_draw(driver, source, draw, a, b, plant_seed, ratio)
            save_batch(dest, [row])
        actual.append(draw)
    assert actual == expected
    assert sorted(row["draw"] for row in records(dest)) == expected


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--corpus", required=True, choices=FRESH)
    p.add_argument("--executable", required=True, type=Path)
    p.add_argument("--checkout", required=True, type=Path)
    p.add_argument("--size", type=int, required=True)
    p.add_argument("--unequal", action="store_true")
    p.add_argument("--ratio", type=float, choices=[1.0, 4.0], required=True)
    p.add_argument("--start", type=int, required=True)
    p.add_argument("--stop", type=int, required=True)
    p.add_argument("--output", type=Path, required=True)
    args = p.parse_args()
    choice = frozen()
    assert {"size": args.size, "unequal": args.unequal} in offered(choice, args.corpus)
    budget = null_budget(choice, args.corpus, args.size, args.unequal) if args.ratio == 1 else choice["power_draws"]
    # Extension draws are never started before the original power interval is checked.
    assert 0 <= args.start < args.stop <= budget
    with Driver(args.executable) as driver:
        source, groups = load_fresh(driver, args.corpus, args.checkout)
        metadata = {"source": source, "size": args.size, "unequal": args.unequal,
                    "ratio": args.ratio, "start": args.start, "stop": args.stop,
                    "frozen_sha256": hashlib.sha256(json.dumps(choice, sort_keys=True).encode()).hexdigest()}
        args.output.mkdir(parents=True, exist_ok=True)
        path = args.output / "shard.json"
        if path.exists():
            assert json.loads(path.read_text()) == metadata
        else:
            write_atomic(path, metadata)
        shard(driver, source, groups, args.size, args.unequal, args.ratio,
              args.start, args.stop, args.output)


if __name__ == "__main__":
    main()

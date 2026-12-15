#!/usr/bin/env python3
"""Per-phone tables from drive.py output.

usage: python3 -I summarize.py <run.jsonl> <MemTotal kB> [ios]

- Pause = wallMs (JS call to promise resolve, includes thread start and unmap);
  native ms (mmap+write+unmap) shown beside it.
- p95 is nearest-rank: with n <= 20 it is the largest sample.
- Today's dictation rule (main, src/services/memory/budget.ts 'speech'):
  Android warns when chat need + tier runtimeBytes > 0.45 x total RAM;
  iOS warns when it is > 0.8 x availableMemoryCeiling (not computed here).
- Chat need = main's estimate shape: 1.05 x (llama.cpp buffers + 384 B x n_vocab),
  buffers read from the load's own llama.cpp log lines.
"""
import json, math, re, statistics, sys
from collections import OrderedDict

TIERS = {"base": 330_000_000, "small": 650_000_000, "large-turbo": 1_200_000_000}


def pct(xs, p):
    xs = sorted(xs)
    return xs[max(0, math.ceil(p / 100 * len(xs)) - 1)]


def need_from_log(lines):
    mib = 0.0
    vocab = 0
    for l in lines:
        m = re.search(r"buffer size =\s+([\d.]+) MiB", l)
        if m:
            mib += float(m.group(1))
        m = re.search(r"n_vocab\s+=\s+(\d+)", l)
        if m:
            vocab = int(m.group(1))
    return 1.05 * (mib * 1048576 + 384 * vocab)


def main():
    path, memtotal_kb = sys.argv[1], int(sys.argv[2])
    total = memtotal_kb * 1024
    line = 0.45 * total
    cells = OrderedDict()
    needs = {}
    kills = []
    cur_chat = None
    for l in open(path):
        o = json.loads(l)
        if o.get("event"):
            if o["event"] in ("killed", "skipped-no-chat"):
                kills.append((o["event"], o.get("step"), (o.get("req") or {}).get("tag")))
            continue
        r = o.get("res", {})
        if r.get("killed"):
            kills.append(("killed-during", o["req"].get("op"), o["req"].get("tag"), r.get("lmk")))
            continue
        if r.get("op") == "load" and "loadMs" in r:
            cur_chat = o["req"].get("tag") or r["path"].split("/")[-1]
            needs[cur_chat] = (need_from_log(r.get("log", [])), r["after"].get("rssKb", 0) * 1024, r["loadMs"])
        if r.get("op") != "probe":
            continue
        tag = r["tag"]
        c = cells.setdefault(tag, {"wall": [], "ms": [], "reached": [], "stops": [], "chat": r.get("chat"), "target": r["targetKb"] * 1024, "minavail": []})
        c["wall"].append(r["wallMs"])
        c["ms"].append(r["r"]["ms"])
        c["reached"].append(r["r"]["reachedKb"] * 1024)
        c["stops"].append(r["r"]["stopReason"])
        c["minavail"].append(r["r"].get("minAvailKb", 0) * 1024)

    gb = lambda b: f"{b / 1e9:.2f}"
    print(f"MemTotal {gb(total)} GB, today's Android dictation line 0.45 x total = {gb(line)} GB\n")
    print("Chat configs (need = 1.05 x (llama buffers + 384 B x vocab); RSS after load + 200-token fill):")
    for k, (n, rss, lms) in needs.items():
        print(f"  {k}: need {gb(n)} GB, RSS {gb(rss)} GB, load {lms} ms")
    print()
    print("| cell | chat | target GB | n | pause median ms | pause p95 ms | native median ms | reached | stops | reached GB (min-max) | today warns | probe warns |")
    print("|---|---|---|---|---|---|---|---|---|---|---|---|")
    for tag, c in cells.items():
        n = len(c["wall"])
        ok = sum(1 for s in c["stops"] if s == 0)
        today = ""
        if tag.startswith("dict:"):
            _, chat, tier = tag.split(":")
            cn = needs.get(chat, (0,))[0]
            today = "warn" if cn + TIERS[tier] > line else "fits"
            today += f" ({gb(cn + TIERS[tier])})"
        probe = f"{n - ok}/{n}"
        print(f"| {tag} | {'yes' if c['chat'] else 'no'} | {gb(c['target'])} | {n} | {statistics.median(c['wall']):.0f} | {pct(c['wall'], 95)} | {statistics.median(c['ms']):.0f} | {ok}/{n} | {','.join(map(str, c['stops']))} | {gb(min(c['reached']))}-{gb(max(c['reached']))} | {today} | {probe} |")
    if kills:
        print("\nKills / skips:")
        for k in kills:
            print("  ", k)


if __name__ == "__main__":
    main()

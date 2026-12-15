#!/usr/bin/env python3
"""Host side of the probe-pause spike: sends one request at a time to the spike
app's file driver (src/utils/probeDriver.ts on the spike worktree) and waits for
its result line. Detects an app death between steps and relaunches.

usage: python3 -I drive.py <serial> <plan.json> <out.jsonl>          (Android, adb)
       python3 -I drive.py ios:<udid> <plan.json> <out.jsonl>      (iPhone on this host, pymobiledevice3)
On the Mac lab, the same loop works with `xcrun devicectl device copy to/from
--domain-type appDataContainer --domain-identifier ai.pocketpal` in place of the
pmd3 push/pull below (see PROCEDURE.md).
plan: {"steps": [{"op": "load", "path": ..., "n_ctx": ..., "fill_tokens": ...},
                 {"op": "probe", "targetKb": ..., "tag": ..., "repeat": 5, "gap_s": 3},
                 {"op": "release"}, ...]}
"""
import json, subprocess, sys, time

PKG = "com.pocketpalai.e2e"
D = f"/sdcard/Android/data/{PKG}/files"


IOS_PKG = "ai.pocketpal"
PMD3 = __import__("os").path.expanduser("~/.local/share/pmd3-venv/bin/pymobiledevice3")


def pmd3(udid, *args, timeout=120):
    r = subprocess.run([PMD3, *args, "--udid", udid], capture_output=True, text=True, timeout=timeout)
    return r.stdout


def adb(serial, *args, check=False, timeout=120):
    r = subprocess.run(["adb", "-s", serial, *args], capture_output=True, text=True, timeout=timeout)
    if check and r.returncode:
        raise RuntimeError(r.stderr)
    return r.stdout


def pid(serial):
    if serial.startswith("ios:"):
        # Unproven CLI on this host: anything non-numeric means "unknown", which
        # disables kill detection (a missing result then ends in a timeout).
        out = pmd3(serial[4:], "developer", "dvt", "process-id-for-bundle-id", IOS_PKG, "--tunnel", "").strip()
        return out if out.isdigit() else "unknown"
    return adb(serial, "shell", "pidof", PKG).strip()


def results(serial):
    if serial.startswith("ios:"):
        local = f"/tmp/probe-res-{serial[4:]}.jsonl"
        pmd3(serial[4:], "apps", "pull", "--documents", IOS_PKG, "probe-res.jsonl", local)
        try:
            out = open(local).read()
        except OSError:
            out = ""
    else:
        out = adb(serial, "shell", "cat", f"{D}/probe-res.jsonl")
    return [json.loads(l) for l in out.splitlines() if l.strip().startswith("{")]


def write_req(serial, req):
    if serial.startswith("ios:"):
        local = f"/tmp/probe-req-{serial[4:]}.json"
        open(local, "w").write(json.dumps(req))
        pmd3(serial[4:], "apps", "push", "--documents", IOS_PKG, local, "probe-req.json")
        return
    tmp = "/data/local/tmp/probe-req.json"
    adb(serial, "shell", f"echo '{json.dumps(req)}' > {tmp} && cp {tmp} {D}/probe-req.tmp && mv {D}/probe-req.tmp {D}/probe-req.json && rm {tmp}")


def launch(serial):
    if serial.startswith("ios:"):
        pmd3(serial[4:], "developer", "dvt", "launch", IOS_PKG, "--tunnel", "")
        time.sleep(10)
        return
    adb(serial, "shell", "input", "keyevent", "KEYCODE_WAKEUP")
    adb(serial, "shell", "am", "start", "-n", f"{PKG}/com.pocketpal.MainActivity")
    time.sleep(10)


def send(serial, req, timeout_s, log):
    rid = req["id"]
    p0 = pid(serial)
    if not p0:
        log({"event": "app-not-running-before", "id": rid})
        launch(serial)
        p0 = pid(serial)
    write_req(serial, req)
    t0 = time.time()
    while time.time() - t0 < timeout_s:
        time.sleep(0.5)
        for r in reversed(results(serial)):
            if r.get("id") == rid:
                return r
        p = pid(serial)
        if p != p0:
            time.sleep(1)
            for r in reversed(results(serial)):
                if r.get("id") == rid:
                    return r
            lmk = "" if serial.startswith("ios:") else adb(serial, "shell", "logcat", "-d", "-t", "400")
            lines = [l for l in lmk.splitlines() if ("lowmemorykiller" in l or "lmkd" in l or "has died" in l or "killed by lmk" in l) and ("pocketpal" in l.lower())]
            return {"id": rid, "op": req["op"], "killed": True, "pid_before": p0, "pid_after": p, "lmk": lines[-5:]}
    return {"id": rid, "op": req["op"], "timeout": True}


def main():
    serial, plan_path, out_path = sys.argv[1:4]
    plan = json.load(open(plan_path))
    out = open(out_path, "a")

    def log(obj):
        obj = {"host_t": time.time(), "serial": serial, **obj}
        out.write(json.dumps(obj) + "\n")
        out.flush()
        print(json.dumps(obj)[:400], flush=True)

    n = int(time.time())
    chat_lost = False
    for si, step in enumerate(plan["steps"]):
        if step["op"] == "load":
            chat_lost = False
        if chat_lost and step.get("needs_chat"):
            log({"event": "skipped-no-chat", "step": si, "req": step})
            continue
        repeat = step.pop("repeat", 1)
        gap = step.pop("gap_s", 3)
        for k in range(repeat):
            n += 1
            req = {**step, "id": f"{si}-{k}-{n}"}
            r = send(serial, req, step.get("timeout_s", 300), log)
            log({"step": si, "rep": k, "req": req, "res": r})
            if r.get("killed"):
                log({"event": "killed", "step": si})
                launch(serial)
                chat_lost = True
                if step.get("needs_chat") or step["op"] == "load":
                    break  # chat model gone; skip remaining reps of this cell
            time.sleep(gap)


if __name__ == "__main__":
    main()

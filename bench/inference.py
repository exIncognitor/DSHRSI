"""Budgeted DSH inference. Reserve before dispatch, including interrupted calls."""
import json
import os
from pathlib import Path
import sqlite3
import subprocess

ROOT = Path(__file__).resolve().parent.parent
LEDGER = ROOT / ".dsh-rsi" / "bench-budget.sqlite"
# CNY/million tokens, rounded above the Flash peak list price.
INPUT_RATE, OUTPUT_RATE = 3, 12
CAP = 130_000_000  # cumulative, user-authorized micro-CNY


def model(system, prompt, *, label, max_tokens=1200):
    return dispatch(dict(system=system, prompt=prompt, maxTokens=max_tokens), label)["text"]


def dispatch(payload, label, *, settle=None):
    max_tokens = payload["maxTokens"]
    if not (1 <= max_tokens <= 8192):
        raise ValueError("invalid output cap")
    request = json.dumps(payload, ensure_ascii=False)
    # UTF-8 bytes bound text tokens. Include framing and provider metadata.
    reserve = (len(request.encode()) + 2048) * INPUT_RATE + max_tokens * OUTPUT_RATE
    LEDGER.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(LEDGER, timeout=30) as db:
        db.execute("CREATE TABLE IF NOT EXISTS calls (id INTEGER PRIMARY KEY, label TEXT, charge INTEGER, inputs INTEGER, outputs INTEGER)")
        db.execute("BEGIN IMMEDIATE")
        used = db.execute("SELECT COALESCE(SUM(charge),0) FROM calls").fetchone()[0]
        if used + reserve > CAP:
            raise RuntimeError(f"{CAP / 1_000_000:g} CNY experiment cap reached before dispatch")
        row = db.execute("INSERT INTO calls(label,charge) VALUES(?,?)", (label, reserve)).lastrowid
        db.commit()
    binary = os.environ.get("DSH_NODE") or str(Path(os.environ["LOCALAPPDATA"]) / "Programs/DeepSeek Harness/DeepSeek Harness.exe")
    run = subprocess.run([binary, "--expose-internals", str(ROOT / "bench/native-model.cjs")],
                         input=request.encode(), capture_output=True, timeout=115,
                         env={**os.environ, "ELECTRON_RUN_AS_NODE": "1"})
    if run.returncode:
        raise RuntimeError(run.stderr.decode(errors="replace").strip()[-400:])
    response = json.loads(run.stdout.decode().strip().splitlines()[-1])
    inp, out = (response["usage"][key] for key in ("inputTokens", "outputTokens"))
    if any(type(n) is not int or n < 0 for n in (inp, out)):
        raise ValueError("provider returned invalid usage")
    # DSH input counters are disjoint. In micro-CNY per token the published
    # Flash peak cache-read price is 0.04. Reserve at the uncached rate before
    # dispatch, then settle hits at 0.1 (rounded up per request).
    usage = response["usage"]
    cache_read = 0
    for field in ("cacheReadTokens", "cacheWriteTokens"):
        tokens = usage.get(field, 0)
        if type(tokens) is not int or tokens < 0:
            raise ValueError("provider returned invalid cache usage")
        if field == "cacheReadTokens":
            cache_read = tokens
        else:
            inp += tokens
    charge = INPUT_RATE * inp + (cache_read + 9) // 10 + OUTPUT_RATE * out
    if settle is not None:
        amount = settle(usage)
        if type(amount) is not int or not 0 <= amount <= charge:
            raise ValueError("invalid tariff settlement; retaining the full reservation")
        charge = amount
    with sqlite3.connect(LEDGER) as db:
        db.execute("CREATE TABLE IF NOT EXISTS provider_usage (call_id INTEGER PRIMARY KEY, usage_json TEXT NOT NULL)")
        db.execute("INSERT INTO provider_usage VALUES (?, ?)", (row, json.dumps(usage)))
        db.execute("UPDATE calls SET charge=?,inputs=?,outputs=? WHERE id=?",
                   (charge, inp + cache_read, out, row))
    return response


if __name__ == "__main__":
    import sys
    sys.stdout.reconfigure(encoding="utf8")
    result = dispatch(json.load(sys.stdin), "dsh/live-loop")
    print(json.dumps(result["chunks"], ensure_ascii=False))

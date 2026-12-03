"""Replay the frozen AIT-QA panel; live dispatch uses this project's configured DSH providers."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import subprocess
import unicodedata
from urllib.request import urlopen
from study_provider import transport

ROOT = Path(__file__).resolve().parents[1]
EV = ROOT / "evidence"
CACHE = ROOT / ".dsh-rsi" / "aitqa-0efa4da"
PLAN = json.loads((EV / "aitqa-plan-v1.json").read_bytes())
HASHES = {"questions": "323cd1e19562481dc8952c1db3604d0a9c1753a930f9be473fdc3a329b7220c9",
          "tables": "9a8dbd4082fd2b547c3586fe87d1b9b52de4e1bf1fe9bd18595bc2210901bd77"}
ARMS = ("direct", "index", "path")
COMMON = ("Answer the airline analyst's question using the provided financial table. "
          "Return exactly one JSON object. Preserve the source answer's units, currency signs and number formatting. "
          "Rows and columns are zero-indexed. column_header and row_header list label paths in physical order. ")
POLICY = {
    "direct": 'Return {"answer":"final answer"}.',
    "index": 'For a single-cell answer return {"row":row_index,"column":column_index}; the host returns the original cell. '
             'Otherwise return {"answer":"final answer"}.',
    "path": 'For a single-cell answer return {"row":row_index,"path":["group","label"]}; the host uses its frozen '
            'lookup skill to resolve a unique column and returns the original cell. Copy the actual column header labels, '
            'using the entire path when relevant. Otherwise return {"answer":"final answer"}.',
}

def digest(b):
    return hashlib.sha256(b).hexdigest()

def encoded(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode()

def save_once(p, obj):
    if p.exists():
        if json.loads(p.read_bytes()) != obj:
            raise ValueError(f"Receipt changed: {p.name}")
        return
    p.parent.mkdir(parents=True, exist_ok=True)
    with p.open("x", encoding="utf8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
        f.write("\n")

def dataset(name):
    filename = "aitqa_" + name + ".jsonl"
    p = CACHE / filename
    if p.exists():
        data = p.read_bytes()
    else:
        with urlopen(f"https://raw.githubusercontent.com/IBM/AITQA/{PLAN['revision']}/raw_data/{filename}", timeout=45) as r:
            data = r.read()
    if digest(data) != HASHES[name]:
        raise ValueError("Dataset hash mismatch")
    return [json.loads(line) for line in data.splitlines()]

def resolve(lookups):
    result = subprocess.run(["node", "bench/aitqa_lookup.mjs"], cwd=ROOT, input=encoded(lookups),
                            capture_output=True, check=True)
    return json.loads(result.stdout)

def panel():
    qs = dataset("questions")
    tables = {t["id"]: t for t in dataset("tables")}
    selected = {}
    for q in sorted(qs, key=lambda q: digest((PLAN["seed"] + q["id"]).encode())):
        selected.setdefault(q["table_id"], q)
    questions = list(selected.values())[:48]
    assert [q["id"] for q in questions] == PLAN["ids"]
    return questions, tables

def column_audit(tables):
    cases, expected, table_ids = [], [], []
    for t in tables.values():
        paths = [tuple(v.strip() for v in p if v.strip()) for p in t["column_header"]]
        for p in dict.fromkeys(paths):
            if p:
                cases.append({"columns": t["column_header"], "path": p})
                expected.append(paths.index(p) if paths.count(p) == 1 else None)
                table_ids.append(t["id"])
    answers = resolve(cases)
    assert len(answers) == len(cases)
    return {"tables": len(tables), "queries": len(cases), "ambiguous": expected.count(None),
            "arms": {arm: {"correct": sum(r[arm] == e for r, e in zip(answers, expected)),
                           "allCorrectTables": len(set(table_ids) - {t for t, r, e in zip(table_ids, answers, expected) if r[arm] != e})}
                     for arm in ("leaf","exact","frozen")}}

def request(q, table, arm):
    payload = {"question": q["question"], "column_header": table["column_header"],
               "row_header": table["row_header"], "data": table["data"]}
    return {"system": COMMON + POLICY[arm], "prompt": encoded(payload).decode(), "maxTokens": 600, "reasoningEffort": "off"}

def reply(q, table, arm, provider, live):
    payload = request(q, table, arm)
    key = digest(encoded(payload))
    fn = CACHE / provider / (q["id"] + "-" + arm + ".json")
    if not fn.exists():
        if not live:
            raise FileNotFoundError(fn)
        dispatch = transport(provider)
        receipts = []
        for _ in range(2):
            try:
                result = dispatch(payload, "aitqa-v1/" + provider + "/" + q["id"] + "/" + arm)
                receipts.append({"status":"returned", "tokens":result["usage"]["totalTokens"]})
                raw = result["text"].strip()
                if raw.startswith("```") and raw.endswith("```"):
                    raw = raw.partition("\n")[2][:-3].strip()
                try:
                    decision = json.loads(raw)
                except ValueError:
                    decision = None
                break
            except (RuntimeError, subprocess.TimeoutExpired) as err:
                if "cap reached" in str(err) or "allocation reached" in str(err):
                    raise
                receipts.append({"status":"transport_failure"})
                decision = None
        save_once(fn, {"binding":key,"attempts":receipts,"decision":decision})
    record = json.loads(fn.read_bytes())
    assert record["binding"] == key
    return record

def normalized(value):
    return " ".join(unicodedata.normalize("NFKC", str(value)).casefold().split())

def solve(arm, pred, table, route):
    if not isinstance(pred,dict):
        return None
    if set(pred)=={"answer"} and isinstance(pred["answer"],(str,int,float)) and type(pred["answer"])!=bool:
        return str(pred["answer"])
    if arm == "direct":
        return None
    if arm == "index":
        col = pred.get("column")
    else:
        col = route
    row = pred.get("row")
    if type(row)==int and type(col)==int and 0<=row<len(table["data"]) and 0<=col<len(table["data"][row]):
        return table["data"][row][col]
    return None

def evaluate(provider, live):
    questions,tables=panel()
    jobs=[(q,arm) for q in questions for arm in ARMS]
    def run(job):
        q,arm=job
        return reply(q,tables[q["table_id"]],arm,provider,live)
    with ThreadPoolExecutor(max_workers=4) as pool:
        records=dict(zip(((q["id"],a) for q,a in jobs),pool.map(run,jobs)))
    lookups=[]
    for q in questions:
        obj=records[q["id"],"path"]["decision"]
        lookups.append({"columns":tables[q["table_id"]]["column_header"],"path":obj.get("path") if isinstance(obj,dict) else None})
    routes=resolve(lookups)
    rows=[]
    for q, route in zip(questions,routes):
        assert len(q["answers"])==1
        row={"id":q["id"],"table":q["table_id"],"type":q["type"],"arms":{}}
        for name in ("direct","index","path","pathLeaf","pathExact"):
            arm=name if name in ARMS else "path"
            rec=records[q["id"],arm]
            lookup=route[{"pathLeaf":"leaf","pathExact":"exact"}.get(name,"frozen")]
            pred=solve(arm,rec["decision"],tables[q["table_id"]],lookup)
            row["arms"][name]={"correct":pred is not None and normalized(pred)==normalized(q["answers"][0]),
                               "answerSHA256":digest(normalized(pred).encode()) if pred is not None else None}
            if name in ARMS:
                row["arms"][name].update(attempts=len(rec["attempts"]),returned=rec["attempts"][-1]["status"]=="returned",
                                         tokens=sum(x.get("tokens",0) for x in rec["attempts"]),
                                         usedCell=isinstance(rec["decision"],dict) and "row" in rec["decision"] and pred is not None)
        rows.append(row)
    totals={k:{fld:sum(r["arms"][k][fld] for r in rows) for fld in rows[0]["arms"][k] if fld!="answerSHA256"} for k in rows[0]["arms"]}
    report={"provider":provider,"model":"deepseek-v4.1-flash-free" if provider=="free" else "deepseek-flash",
            "n":len(rows),"columnAudit":column_audit(tables),"totals":totals,"rows":rows}
    save_once(EV / ("aitqa-"+provider+"-v1.json"),report)
    print(json.dumps({k:v for k,v in report.items() if k!='rows'}))

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--columns",action="store_true")
    parser.add_argument("--live",action="store_true")
    parser.add_argument("--provider",choices=["free","paid"],default="free")
    args=parser.parse_args()
    if args.columns:
        print(json.dumps(column_audit(panel()[1])))
    else:
        evaluate(args.provider,args.live)

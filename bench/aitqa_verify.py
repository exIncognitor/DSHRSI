"""Audit public AIT-QA decisions against pinned IBM tables, answer keys and the frozen DSH skill."""

import argparse
from pathlib import Path
import json
from aitqa_transfer import ARMS, CACHE, EV, PLAN, column_audit, digest, encoded, normalized, panel, request, resolve, save_once


def choice(obj, table):
    """Publish source-table label indices or a literal-answer hash, without model text."""
    if not isinstance(obj, dict):
        return {}
    if set(obj) == {"answer"} and type(obj["answer"]) in (str, int, float):
        return {"literalSHA256": digest(normalized(obj["answer"]).encode())}
    result = {}
    for k in ("row", "column"):
        if type(obj.get(k)) == int:
            result[k] = obj[k]
    if isinstance(obj.get("path"), list) and all(isinstance(x, str) for x in obj["path"]):
        labels = sorted({t.strip() for path in table["column_header"] for t in path})
        result["pathLabels"] = [labels.index(v.strip()) if v.strip() in labels else -1 for v in obj["path"]]
    return result


def export(questions, tables, provider):
    decisions = []
    for q in questions:
        table = tables[q["table_id"]]
        for arm in ARMS:
            p = CACHE / provider / (q["id"] + "-" + arm + ".json")
            raw = json.loads(p.read_bytes())
            binding = digest(encoded(request(q, table, arm)))
            assert raw["binding"] == binding
            decisions.append({"id":q["id"], "arm":arm, "requestSHA256":binding,
                              "attempts":raw["attempts"], "choice":choice(raw["decision"],table)})
    return decisions


def audit(provider, export_private):
    questions, tables = panel()
    p = EV / ("aitqa-" + provider + "-decisions-v1.json")
    if export_private:
        save_once(p, export(questions,tables,provider))
    source = json.loads(p.read_bytes())
    decisions = {(s["id"], s["arm"]):s for s in source}
    assert len(decisions) == len(source) == len(questions) * len(ARMS)
    report = json.loads((EV / ("aitqa-" + provider + "-v1.json")).read_bytes())
    assert report["columnAudit"] == column_audit(tables)
    rows = {r["id"]:r for r in report["rows"]}
    assert len(rows) == len(report["rows"]) == report["n"] == len(questions)
    cases = []
    for q in questions:
        table = tables[q["table_id"]]
        labels = sorted({x.strip() for path in table["column_header"] for x in path})
        unknown = "__unknown__"
        while unknown in labels:
            unknown += "_"
        path = decisions[q["id"], "path"]["choice"].get("pathLabels", [])
        cases.append({"columns":table["column_header"],"path":[labels[i] if i >= 0 else unknown for i in path]})
    resolved = resolve(cases)
    assert len(resolved) == len(questions)
    counts = {}
    for q, match in zip(questions, resolved):
        table = tables[q["table_id"]]
        row = rows[q["id"]]
        assert row["table"] == q["table_id"] and row["type"] == q["type"] and len(q["answers"]) == 1
        gold = digest(normalized(q["answers"][0]).encode())
        for name, lookup in [("direct",None),("index",None),("path","frozen"),("pathLeaf","leaf"),("pathExact","exact")]:
            arm = "path" if lookup else name
            rec = decisions[q["id"],arm]
            assert digest(encoded(request(q,table,arm))) == rec["requestSHA256"]
            selected = rec["choice"]
            answer = selected.get("literalSHA256")
            used = False
            if not answer and arm != "direct":
                r = selected.get("row")
                c = selected.get("column") if name == "index" else match[lookup]
                if type(r) == type(c) == int and 0 <= r < len(table["data"]) and 0 <= c < len(table["data"][r]):
                    answer = digest(normalized(table["data"][r][c]).encode())
                    used = True
            recorded = row["arms"][name]
            assert recorded["answerSHA256"] == answer and recorded["correct"] == (answer == gold)
            if name in ARMS:
                tries = rec["attempts"]
                assert 1 <= len(tries) <= 2 and all(x["status"] == "transport_failure" for x in tries[:-1])
                assert recorded["returned"] == (tries[-1]["status"] == "returned")
                assert recorded["tokens"] == sum(x.get("tokens",0) for x in tries)
                assert recorded["attempts"] == len(tries) and recorded["usedCell"] == used
            total = counts.setdefault(name,{k:0 for k in recorded if k != "answerSHA256"})
            for field in total:
                total[field] += recorded[field]
    assert counts == report["totals"]
    print(json.dumps({"questions":len(PLAN["ids"]), "allTableColumns":report["columnAudit"],"totals":counts}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--provider",choices=["free","paid"],default="free")
    parser.add_argument("--export-private",action="store_true",help="Create public decisions from local transport receipts")
    args=parser.parse_args()
    audit(args.provider,args.export_private)

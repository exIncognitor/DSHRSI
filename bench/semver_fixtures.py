"""Score frozen DSH tools on npm/node-semver's default-options public fixtures."""
import ast
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.request import urlopen

ROOT = Path(__file__).resolve().parents[1]
ORDER = os.environ.get("DSHRSI_SEMVER_SUITE") == "order"
SUITE = "semver-order" if ORDER else "semver-transfer"
PLAN = json.loads((ROOT / "evidence" / (SUITE+"-plan-v1.json")).read_bytes())
CACHE = ROOT / ".dsh-rsi" / (SUITE+"-v1")
HASHES = {"range-include.js":"7dfe7676a3d2f4f2ee79ef5063f8bfa2c6b2eacff1a6c1184c2cca9b2c380537",
          "range-exclude.js":"c1bc56bd6de0f9d086ce7e93b5b59f2964338a05f28828e9835629b21477fcd2",
          "comparisons.js":"bd632ee8a596cd04fae4752a290322a5e27e0c143356001bde4bc9e66b717509",
          "equality.js":"ffc7ef18180a0f89ace2df1c89893774b22620743271be7fafd72e0ecdb8dac4"}
STRING = r"'(?:[^'\\]|\\.)*'"
PAIR = re.compile(rf"\[\s*({STRING})\s*,\s*({STRING})(?:\s*,\s*(.+))?\]\s*,?\s*(?://.*)?")

def main():
    candidates = "semver-order-candidates-v1.json" if ORDER else "semver-candidates-v1.json"
    assert (ROOT / "evidence" / candidates).is_file(), "Freeze candidates before scoring"
    inputs = {}
    dev = {(r,v) for rows in PLAN["groups"].values() for r,v,_ in rows}
    counts = {"rows":0,"nonStringVersion":0,"explicitOptions":0,"duplicate":0,"overlapWithDevelopment":0}
    for name in PLAN["fixtureFiles"]:
        p = CACHE / name
        if p.exists():
            data = p.read_bytes()
        else:
            with urlopen(f"https://raw.githubusercontent.com/npm/node-semver/{PLAN['revision']}/test/fixtures/{name}",
                         timeout=45) as response:
                data = response.read()
        assert hashlib.sha256(data).hexdigest() == HASHES[name]
        for line in data.decode().splitlines():
            line = line.strip()
            if not line or line.startswith(("//", "'use strict'", "module.exports", "]")):
                continue
            counts["rows"] += 1
            if re.fullmatch(rf"\[\s*{STRING}\s*,\s*(?:true|false|null)\s*\],?", line):
                counts["nonStringVersion"] += 1
                continue
            match = PAIR.fullmatch(line)
            if not match:
                raise ValueError(f"Unparsed fixture in {name}: {line}")
            if match[3] is not None:
                counts["explicitOptions"] += 1
                continue
            pair = tuple(ast.literal_eval(match[i]) for i in (1,2))
            label = name == "range-include.js"
            if ORDER:
                label = int(name == "comparisons.js")
                key = json.dumps(pair,ensure_ascii=False,separators=(",", ":")).encode()
                if hashlib.sha256(key).digest()[0] % 2:
                    pair=pair[::-1]
                    label=-label
            if pair in dev or (ORDER and pair[::-1] in dev):
                counts["overlapWithDevelopment"] += 1
            elif pair in inputs:
                assert inputs[pair] == label
                counts["duplicate"] += 1
            else:
                inputs[pair] = label
    cases = [{"range":r, "version":v, "label":label} for (r,v),label in inputs.items()]
    assert len(cases) == counts["rows"] - sum(counts[k] for k in ("nonStringVersion","explicitOptions","duplicate","overlapWithDevelopment"))
    subprocess.run(["node","bench/semver_transfer.mjs","score"],input=json.dumps({"cases":cases,"selection":counts}).encode(),
                   cwd=ROOT,check=True)

if __name__ == "__main__":
    main()

"""DSH model authoring driver. Development feedback is the only optional data sent to the model."""
import json
from pathlib import Path
import re
import os
import subprocess
import argparse
from study_provider import transport

ROOT = Path(__file__).resolve().parents[1]
ORDER = os.environ.get("DSHRSI_SEMVER_SUITE") == "order"
CACHE = ROOT / ".dsh-rsi" / ("semver-order-v1" if ORDER else "semver-transfer-v1")
CACHE.mkdir(parents=True,exist_ok=True)
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--provider", choices=["paid", "free"], default="free")
provider = parser.parse_args().provider
dispatch = transport(provider, retry_free=True)
SYSTEM = ("Write a reusable pure JavaScript function for a project tool in QuickJS. Respond with the function expression "
          "only, no prose, no imports, no async and no external libraries. Maximum 8192 UTF-8 source bytes. "
          "Implement npm/default node-semver range satisfaction. Input is a JSON string encoding an object with string "
          "fields range and version. Return the string 'true' or 'false' (lowercase). Handle normal npm ranges and "
          "prereleases. Code should work beyond any examples. Keep the implementation concise.")
if ORDER:
    SYSTEM = ("Write only a pure JavaScript function expression for QuickJS, no imports. Input is a JSON string "
              "containing string fields left and right. Compare two valid versions according to npm's default "
              "SemVer precedence. Return the string '-1', '0' or '1' indicating left relative to right. "
              "The reusable implementation must handle valid npm inputs, prereleases and build metadata. "
              "Keep code compact; maximum 8192 bytes.")
for n in range(1,4):
    prompt = "Produce the reusable dependency version comparator." if ORDER else "Produce the reusable implementation for dependency compatibility checks."
    if n > 1:
        prev = json.loads((CACHE / f"draft-{n-1}.json").read_bytes())
        check = json.loads((CACHE / f"feedback-{n-1}.json").read_bytes())
        if not check["failures"]:
            break
        prompt += "\nRevise this draft using its development feedback. Preserve cases that already worked.\n" + json.dumps(
            {"source":prev["source"], "failures":check["failures"]})
    dest = CACHE / f"draft-{n}.json"
    if not dest.exists():
        tag="semver-order-v1" if ORDER else "semver-v1"
        msg = dispatch({"system":SYSTEM,"prompt":prompt,"maxTokens":1400 if ORDER else 3800,"reasoningEffort":"off"},f"{tag}/{provider}/draft-{n}")
        code=msg["text"].strip()
        fence=re.fullmatch(r"```(?:javascript|js)?\s*\n(.*)\n```", code, re.S)
        if fence:
            code=fence.group(1).strip()
        with dest.open("x",encoding="utf8") as out:
            json.dump({"source":code,"tokens":msg["usage"]["totalTokens"],"provider":provider,
                       "model":msg.get("model","deepseek-flash")},out)
    subprocess.run(["node","bench/semver_transfer.mjs","develop",str(n)],check=True,cwd=ROOT)
subprocess.run(["node","bench/semver_transfer.mjs","freeze"],check=True,cwd=ROOT)

"""Recalculate the published paired worksheet results using the standard library."""

import csv
import json
import re
from collections import Counter
from pathlib import Path

EVIDENCE = Path(__file__).resolve().parents[1] / "evidence"


def coordinate(cell):
    match = re.fullmatch(r"\$?([A-Z]+)\$?([1-9][0-9]*)", cell)
    if not match:
        raise ValueError(cell)
    column = 0
    for letter in match[1]:
        column = column * 26 + ord(letter) - ord("A") + 1
    return column, int(match[2])


def area(region):
    endpoints = region.split(":")
    left, top = coordinate(endpoints[0])
    right, bottom = coordinate(endpoints[-1])
    assert 1 <= left <= right <= 16384 and 1 <= top <= bottom <= 1048576
    return (right - left + 1) * (bottom - top + 1)


def main():
    summary = json.loads((EVIDENCE / "host-resource-native-panel-summary-v1.json").read_text())
    totals = {arm: Counter() for arm in summary["arms"]}
    pairs = {}
    with (EVIDENCE / "native-panel.csv").open(newline="") as source:
        for row in csv.DictReader(source):
            expected = sum(map(area, row["ranges"].split()))
            assert expected == int(row["expected"])
            correct = row["delivered_grid"] == str(expected)
            arm = row["arm"]
            pair = pairs.setdefault(row["task"], {})
            assert arm not in pair
            pair[arm] = (row["ranges"], correct)
            totals[arm].update(n=1, exact=int(correct), concluded=int(row["ended_by_tool"]),
                               stepLimit=int(row["step_limit"]), modelRequests=int(row["steps"]),
                               toolResults=int(row["tool_results"]), tokens=int(row["tokens"]))
    gains = losses = 0
    for pair in pairs.values():
        parent, released = pair["parent"], pair["released"]
        assert parent[0] == released[0]
        gains += released[1] and not parent[1]
        losses += parent[1] and not released[1]
    assert (gains, losses) == (summary["pairedGains"], summary["pairedLosses"])
    for arm, counts in totals.items():
        assert all(summary["arms"][arm][key] == value for key, value in counts.items())
        print(f"{arm}: {counts['exact']}/{counts['n']} correct, {counts['modelRequests']} model requests")


if __name__ == "__main__":
    main()

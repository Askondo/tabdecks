"""Known-answer evals for the workflow's own prompts (skills and agents drift when they are edited).

Each docs/evals/<name>/expected.json names an agent, a prompt and the planted findings, each as keywords of which at
least one must appear in the agent's output (case-insensitive). Recall below min_recall fails.

Usage:
    python tools/run_evals.py [name ...]    # runs `claude -p --agent <agent>`; costs tokens, so not in check.py
    python tools/run_evals.py --dry-run     # list the evals and their findings only

Run after changing an agent or skill the eval covers, and at the eight-week review.
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
EVALS = ROOT / "docs" / "evals"


def grade(output: str, findings: dict[str, list[str]]) -> dict[str, bool]:
    low = output.lower()
    return {name: any(k.lower() in low for k in keys) for name, keys in findings.items()}


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("names", nargs="*")
    ap.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    failed = 0
    for spec_path in sorted(EVALS.glob("*/expected.json")):
        name = spec_path.parent.name
        if a.names and name not in a.names:
            continue
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
        print(f"== {name} ({spec['agent']}, {len(spec['findings'])} planted findings)")
        if a.dry_run:
            for f in spec["findings"]:
                print(f"  - {f}")
            continue
        proc = subprocess.run(["claude", "-p", "--agent", spec["agent"], spec["prompt"]], cwd=ROOT,
                              capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=900)
        out = proc.stdout + proc.stderr
        (spec_path.parent / "last_output.txt").write_text(out, encoding="utf-8")
        result = grade(out, spec["findings"])
        recall = sum(result.values()) / len(result)
        for f, hit in result.items():
            print(f"  [{'HIT ' if hit else 'MISS'}] {f}")
        ok = recall >= spec.get("min_recall", 1.0)
        failed += not ok
        print(f"  recall {recall:.0%} (min {spec.get('min_recall', 1.0):.0%}): {'PASS' if ok else 'FAIL'}")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())

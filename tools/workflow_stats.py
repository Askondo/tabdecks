"""Evidence for the eight-week review (WORKFLOW §11): how the workflow is actually performing.

Usage:
    python tools/workflow_stats.py [--repo PATH] [--since YYYY-MM-DD] [--split YYYY-MM-DD ...]

Prints three tables:
1. Commit mix per period (calendar months, or the periods between --split dates): commits, active days, feat/fix,
   fix share, test/docs/chore share, reverts, lines per commit, share of big commits (> 800 lines).
2. Plan verification: per plan, tier, /verify-plan rounds and the review-token total from its Log.
3. Claude Code sessions for this repo (from ~/.claude/projects; kept only as long as cleanupPeriodDays, default 30):
   tokens, cache-read share, subagent share, tokens per commit, and how much the biggest sessions cost.

Read it as evidence, not targets. A falling fix share can mean better code or bugs parked in BACKLOG; check both.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
from collections import defaultdict
from datetime import date, datetime
from pathlib import Path

TYPE = re.compile(r"^(\w+)(\([^)]*\))?!?:")
BIG = 800


def git(repo: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, encoding="utf-8",
                          errors="replace")


def commit_type(subject: str) -> str:
    if subject.lower().startswith("revert") or "revert" in subject.lower().split(":")[0]:
        return "revert"
    m = TYPE.match(subject)
    return m.group(1).lower() if m else "other"


def load_commits(repo: Path, since: str | None) -> list[dict]:
    args = ["log", "--all", "--no-merges", "--format=%H|%ad|%s", "--date=short"] + ([f"--since={since}"] if since else [])
    commits = []
    for line in git(repo, *args).stdout.splitlines():
        h, d, s = line.split("|", 2)
        # Per commit, so one unreadable object (a broken or missing blob) costs one commit's stats, not the rest.
        stat = git(repo, "show", "--numstat", "--format=", h)
        lines = 0
        for row in stat.stdout.splitlines():
            parts = row.split("\t")
            if len(parts) == 3 and parts[0] != "-":
                lines += int(parts[0]) + int(parts[1])
        commits.append(dict(d=date.fromisoformat(d), type=commit_type(s), lines=lines, ok=stat.returncode == 0))
    return sorted(commits, key=lambda c: c["d"])


def period_key(d: date, splits: list[date]) -> str:
    if not splits:
        return d.strftime("%Y-%m")
    for i, s in enumerate(splits):
        if d < s:
            return f"{i}: <{s}"
    return f"{len(splits)}: >={splits[-1]}"


def commit_table(commits: list[dict], splits: list[date]) -> None:
    groups: dict[str, list[dict]] = defaultdict(list)
    for c in commits:
        groups[period_key(c["d"], splits)].append(c)
    print(f"{'period':16} {'n':>5} {'days':>4} {'feat':>5} {'fix':>4} {'fix%':>5} {'fix/feat':>8} {'test%':>5} "
          f"{'docs%':>5} {'chore%':>6} {'revert':>6} {'lines/c':>7} {'big%':>5}")
    for key in sorted(groups):
        cs = groups[key]
        n = len(cs)
        t = defaultdict(int)
        for c in cs:
            t[c["type"]] += 1
        days = len({c["d"] for c in cs})
        print(f"{key:16} {n:5} {days:4} {t['feat']:5} {t['fix']:4} {100 * t['fix'] / n:5.0f} "
              f"{(t['fix'] / t['feat']) if t['feat'] else 0:8.2f} {100 * t['test'] / n:5.0f} {100 * t['docs'] / n:5.0f} "
              f"{100 * t['chore'] / n:6.0f} {t['revert']:6} {sum(c['lines'] for c in cs) / n:7.0f} "
              f"{100 * sum(c['lines'] > BIG for c in cs) / n:5.0f}")
    bad = sum(not c["ok"] for c in commits)
    if bad:
        print(f"note: {bad} commits had unreadable diffs (run `git fsck`); their line counts are 0")


def plan_table(repo: Path) -> None:
    rows = []
    for f in (repo / "docs" / "plans").rglob("*.md"):
        text = f.read_text(encoding="utf-8", errors="replace")
        rounds = re.findall(r"(\d{4}-\d{2}-\d{2})[^\n]*?/verify-plan round (\d+)", text)
        if not rounds:
            continue
        tier = re.search(r"\*\*Tier:\*\*\s*(\w+)", text)
        total = re.findall(r"total ~?([\d.,]+)\s*k", text)
        rows.append((rounds[0][0], f.stem[:44], tier.group(1) if tier else "?", max(int(r[1]) for r in rounds),
                     total[-1] if total else "-", len(text.split("## Log")[0])))
    if not rows:
        print("no /verify-plan rounds logged")
        return
    print(f"{'first round':11} {'plan':44} {'tier':8} {'rounds':>6} {'tokens(k)':>9} {'size':>6}")
    for r in sorted(rows):
        print(f"{r[0]:11} {r[1]:44} {r[2]:8} {r[3]:6} {r[4]:>9} {r[5]:6}")
    tiers = defaultdict(int)
    for r in rows:
        tiers[r[2]] += 1
    print("tiers:", dict(tiers), "| median rounds:", sorted(r[3] for r in rows)[len(rows) // 2])


def project_dir(repo: Path) -> Path | None:
    slug = re.sub(r"[^A-Za-z0-9]", "-", str(repo.resolve())).lower()
    root = Path.home() / ".claude" / "projects"
    if not root.is_dir():
        return None
    for d in root.iterdir():
        if d.name.lower() == slug:
            return d
    return None


def scan(path: Path, seen: set[str]) -> tuple[dict[str, int], datetime | None, datetime | None]:
    tok = dict(inp=0, cw=0, cr=0, out=0)
    first = last = None
    with path.open(encoding="utf-8", errors="replace") as f:
        for line in f:
            try:
                r = json.loads(line)
            except ValueError:
                continue
            if t := r.get("timestamp"):
                d = datetime.fromisoformat(t.replace("Z", "+00:00"))
                first = d if first is None or d < first else first
                last = d if last is None or d > last else last
            m = r.get("message")
            u = m.get("usage") if isinstance(m, dict) else None
            if u and m.get("id") not in seen:
                seen.add(m.get("id"))
                tok["inp"] += u.get("input_tokens") or 0
                tok["cw"] += u.get("cache_creation_input_tokens") or 0
                tok["cr"] += u.get("cache_read_input_tokens") or 0
                tok["out"] += u.get("output_tokens") or 0
    return tok, first, last


def session_table(repo: Path, commits: list[dict]) -> None:
    d = project_dir(repo)
    if d is None:
        print("no Claude Code transcripts found for this repo")
        return
    sessions = []
    for main in d.glob("*.jsonl"):
        seen: set[str] = set()
        tok, first, _ = scan(main, seen)
        sub = sub_cr = 0
        for sp in (d / main.stem).rglob("*.jsonl"):
            t2, _, _ = scan(sp, seen)
            sub += sum(t2.values())
            sub_cr += t2["cr"]
        if first:
            sessions.append(dict(start=first.date(), total=sum(tok.values()) + sub, sub=sub, cr=tok["cr"] + sub_cr))
    if not sessions:
        print("no sessions with usage")
        return
    start = min(s["start"] for s in sessions)
    total = sum(s["total"] for s in sessions)
    n_commits = sum(c["d"] >= start for c in commits)
    feats = sum(c["d"] >= start and c["type"] == "feat" for c in commits)
    big = [s for s in sessions if s["total"] > 20e6]
    sizes = sorted(s["total"] for s in sessions)
    print(f"sessions since {start}: {len(sessions)} · tokens {total / 1e6:.0f}M · cache reads "
          f"{100 * sum(s['cr'] for s in sessions) / total:.0f}% · subagents {100 * sum(s['sub'] for s in sessions) / total:.0f}%")
    print(f"commits {n_commits} (feat {feats}) · {total / 1e6 / max(n_commits, 1):.1f}M tokens/commit · "
          f"{total / 1e6 / max(feats, 1):.1f}M tokens/feat")
    print(f"median session {sizes[len(sizes) // 2] / 1e6:.1f}M · sessions >20M: {len(big)} carrying "
          f"{100 * sum(s['total'] for s in big) / total:.0f}% of tokens")


def main() -> None:
    import sys
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--repo", default=str(Path(__file__).resolve().parent.parent))
    ap.add_argument("--since")
    ap.add_argument("--split", nargs="*", default=[])
    a = ap.parse_args()
    repo = Path(a.repo)
    commits = load_commits(repo, a.since)
    print("## Commit mix\n")
    commit_table(commits, [date.fromisoformat(s) for s in a.split])
    print("\n## Plan verification\n")
    plan_table(repo)
    print("\n## Claude Code sessions\n")
    session_table(repo, commits)


if __name__ == "__main__":
    main()

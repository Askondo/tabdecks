/**
 * Work-tracking lint (blocking in tools/check.ts: any WARN fails the step; this script itself
 * exits 0 and prints WARN lines): the rules of the three homes of open work (ADR-004).
 *
 * - Now (docs/plans/OPEN.md): no ticked `[x]` line; within the size cap, which is read from the
 *   "Now page" row in docs/WORKFLOW.md §4 (never copied here; an unreadable cap is a warning, not
 *   a silently skipped check); the NOW_SECTIONS headings present (a renamed one would switch its
 *   rule off); at most one item under `## Next up`; no item longer than 2 lines.
 * - Backlog (docs/plans/BACKLOG.md): every bullet sits under a `## <kind>` heading from KINDS; no
 *   item longer than 2 lines (sub-bullets count as their own items).
 * - Ideas (docs/ideas/*.md): the header has the IDEA_FIELDS, and Status starts with raw, accepted
 *   or parked.
 *
 * An item is a bullet line plus its indented continuation lines.
 *
 * Usage: npx tsx tools/check_tracking.ts [--self-test]
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NOW = join(ROOT, 'docs', 'plans', 'OPEN.md');
const BACKLOG = join(ROOT, 'docs', 'plans', 'BACKLOG.md');
const IDEAS = join(ROOT, 'docs', 'ideas');
const WORKFLOW = join(ROOT, 'docs', 'WORKFLOW.md');

const NOW_CAP_ROW = /^\|\s*Now page\s*\|\s*≤\s*([\d,]+)\s*(?:chars|characters)\b/m;
const NOW_SECTIONS = ['Active', 'Next up', 'Waiting on you'];
const KINDS = ['feature', 'bug', 'test-gap', 'perf', 'tooling', 'review-low'];
const IDEA_FIELDS = ['Date', 'Source', 'Status'];
const IDEA_STATUS = /^(raw|accepted|parked)\b/;
const MAX_ITEM_LINES = 2;

const BULLET = /^(\s*)[-*] /;
const TICKED = /^\s*[-*] \[[xX]\]/;
const HEADING = /^## (.+?)\s*$/;

const splitLines = (t: string): string[] => t.split(/\r?\n/);

export function readNowCap(workflow: string): number | null {
  const m = NOW_CAP_ROW.exec(workflow);
  return m ? Number(m[1]!.replace(/,/g, '')) : null;
}

/** Each bullet as [line number, line count, first line]; continuation lines are indented non-bullets. */
function items(text: string): [number, number, string][] {
  const found: [number, number, string][] = [];
  splitLines(text).forEach((line, idx) => {
    const n = idx + 1;
    const last = found.at(-1);
    if (BULLET.test(line)) found.push([n, 1, line.trim()]);
    else if (last && line.trim() && /^\s/.test(line) && last[0] + last[1] === n) last[1] += 1;
  });
  return found;
}

function longItems(text: string): string[] {
  return items(text)
    .filter(([, count]) => count > MAX_ITEM_LINES)
    .map(([n, count, head]) => `line ${n}: item is ${count} lines (max ${MAX_ITEM_LINES}): ${head.slice(0, 60)}`);
}

/** The `## ` heading each line sits under ("" before the first). */
function sectionOf(text: string): string[] {
  let current = '';
  return splitLines(text).map((line) => {
    const m = HEADING.exec(line);
    if (m) current = m[1]!;
    return current;
  });
}

export function lintNow(text: string, cap: number | null): string[] {
  const warnings: string[] = [];
  if (cap === null) warnings.push("no 'Now page' cap row in docs/WORKFLOW.md §4, size not checked");
  else if (text.length > cap) warnings.push(`${text.length} characters, over the Now cap of ${cap} (WORKFLOW §4)`);
  const lines = splitLines(text);
  const sections = sectionOf(text);
  for (const h of NOW_SECTIONS) if (!sections.includes(h)) warnings.push(`no '## ${h}' section (its rules can't be checked)`);
  lines.forEach((line, i) => {
    if (TICKED.test(line)) warnings.push(`line ${i + 1}: ticked item (done items leave the same session)`);
  });
  const nextUp = lines.filter((l, i) => sections[i] === 'Next up' && BULLET.test(l));
  if (nextUp.length > 1) warnings.push(`Next up holds ${nextUp.length} items (at most one proposal)`);
  return [...warnings, ...longItems(text)];
}

export function lintBacklog(text: string): string[] {
  const warnings: string[] = [];
  const sections = sectionOf(text);
  splitLines(text).forEach((line, i) => {
    if (!BULLET.test(line)) return;
    const sec = sections[i]!;
    if (!sec) warnings.push(`line ${i + 1}: bullet outside a kind section: ${line.trim().slice(0, 60)}`);
    else if (!KINDS.includes(sec)) warnings.push(`line ${i + 1}: bullet under unknown kind '${sec}' (kinds: ${KINDS.join(', ')})`);
  });
  return [...warnings, ...longItems(text)];
}

export function lintIdea(name: string, text: string): string[] {
  const warnings: string[] = [];
  for (const field of IDEA_FIELDS) {
    const m = new RegExp(`^- \\*\\*${field}:\\*\\*[ \\t]*(.*)$`, 'm').exec(text);
    if (!m) warnings.push(`${name}: header has no '- **${field}:**' line`);
    else if (field === 'Status' && !IDEA_STATUS.test(m[1]!.trim())) {
      warnings.push(`${name}: Status '${m[1]!.slice(0, 30)}' is not raw · accepted · parked`);
    }
  }
  return warnings;
}

const NOW_FIX =
  '# Now\n\nRules.\n\n## Active\n\n- [ ] A plan ([plan](x.md), slice 1 done;\n  slice 2 next)\n\n' +
  '## Next up\n\n- **Proposed:** a backlog item · a reason\n\n## Waiting on you\n\n- [ ] A decision\n';
const BACKLOG_FIX =
  '# Backlog\n\nRules, no bullets.\n\n## feature\n\n- A thing · Low · [plan](x.md)\n\n## review-low\n\n' +
  '- Leftovers · [plan](y.md):\n  - one\n  - two\n';
const IDEA_FIX = '# An idea\n\n- **Date:** 2026-10-12\n- **Source:** user\n- **Status:** parked (a trigger)\n\nText.\n';

export function selfTest(): string[] {
  const cap = 3000;
  const clean: Record<string, string[]> = {
    Now: lintNow(NOW_FIX, cap),
    Backlog: lintBacklog(BACKLOG_FIX),
    idea: lintIdea('idea', IDEA_FIX),
  };
  const broken: Record<string, string[]> = {
    'ticked Now line': lintNow(NOW_FIX.replace('- [ ] A decision', '- [x] A decision'), cap),
    'Now over the cap': lintNow(NOW_FIX, NOW_FIX.length - 1),
    'two Next up items': lintNow(NOW_FIX.replace('a reason\n', 'a reason\n- **Proposed:** another\n'), cap),
    'Now 3-line item': lintNow(NOW_FIX.replace('  slice 2 next)', '  slice 2\n  next)'), cap),
    'Next up heading renamed': lintNow(NOW_FIX.replace('## Next up', '## Next'), cap),
    'no readable cap': lintNow(NOW_FIX, readNowCap('| Now page | about three thousand |')),
    'backlog bullet outside a kind section': lintBacklog(BACKLOG_FIX.replace('Rules, no bullets.', '- stray')),
    'backlog bullet under an unknown kind': lintBacklog(BACKLOG_FIX.replace('## feature', '## features')),
    'backlog 3-line item': lintBacklog(BACKLOG_FIX.replace('· Low ·', '·\n  Low\n  ·')),
    'idea without Status': lintIdea('idea', IDEA_FIX.replace('- **Status:** parked (a trigger)\n', '')),
    'idea with an unknown Status': lintIdea('idea', IDEA_FIX.replace('parked (a trigger)', 'parkedish')),
    'idea with an empty Status': lintIdea('idea', IDEA_FIX.replace(' parked (a trigger)', '')),
  };
  const errors: string[] = [];
  for (const [label, found] of Object.entries(clean)) {
    if (found.length) errors.push(`self-test: ${label}: should be clean but warned ${JSON.stringify(found)}`);
  }
  for (const [label, found] of Object.entries(broken)) {
    if (found.length !== 1) errors.push(`self-test: ${label}: should warn once but warned ${JSON.stringify(found)}`);
  }
  for (const [written, value] of [
    ['| Now page | ≤ 3,000 characters (x) |', 3000],
    ['| Now page | ≤ 2500 chars |', 2500],
  ] as const) {
    const parsed = readNowCap(written);
    if (parsed !== value) errors.push(`self-test: cap ${JSON.stringify(written)} parsed to ${parsed}, expected ${value}`);
  }
  return errors;
}

const rel = (p: string): string => relative(ROOT, p).split('\\').join('/');

/** Runs the lint; the last line is the summary, every WARN line before it a finding. */
export function run(args: string[] = []): string[] {
  const warnings = selfTest().map((e) => `WARN ${e}`);
  const selfTestState = warnings.length ? 'self-test FAILED' : 'self-test ok';
  if (args.includes('--self-test')) return [...warnings, `check_tracking: ${selfTestState}`];

  let files = 0;
  const workflow = existsSync(WORKFLOW) ? readFileSync(WORKFLOW, 'utf8') : '';
  for (const [path, lintFn] of [
    [NOW, (t: string) => lintNow(t, readNowCap(workflow))],
    [BACKLOG, lintBacklog],
  ] as const) {
    if (!existsSync(path)) {
      warnings.push(`WARN ${rel(path)}: missing`);
      continue;
    }
    files++;
    warnings.push(...lintFn(readFileSync(path, 'utf8')).map((w) => `WARN ${rel(path)}: ${w}`));
  }
  if (existsSync(IDEAS)) {
    for (const name of readdirSync(IDEAS).filter((n) => n.endsWith('.md')).sort()) {
      files++;
      const path = join(IDEAS, name);
      warnings.push(...lintIdea(rel(path), readFileSync(path, 'utf8')).map((w) => `WARN ${w}`));
    }
  }
  return [...warnings, `check_tracking: ${selfTestState}, ${files} files, ${warnings.length} warnings`];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(run(process.argv.slice(2)).join('\n'));
}

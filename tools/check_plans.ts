/**
 * Plan lint (blocking in tools/check.ts: any WARN fails the step; this script itself exits 0 and
 * prints WARN lines): deterministic checks on docs/plans/*.md that the plan-reviewer need not repeat.
 *
 * For every plan in docs/plans/ (top level; OPEN.md, BACKLOG.md and _TEMPLATE.md excluded), or the
 * plans given:
 * - the header has Tier, Status and OPEN.md entry;
 * - the size without the Log is within the tier's plan-size budget (read from docs/WORKFLOW.md §4);
 * - every backticked path in the File cell of an L3 file-plan table (a table with a column headed
 *   File, Files or Path) exists, unless the row is marked add. A path counts when it starts with
 *   src/, test/, tools/ or docs/, or with a folder of src/ (plans write `audio/deck.ts`); a row is
 *   marked add when a cell is exactly `add`/`new` or the File cell holds `(add)`/`(new…)`;
 * - a plan whose current Status is verified or later (slice N done, closed, done) has no unticked
 *   box under "Human approval required";
 * - once a Log entry is a `/verify-plan round`, some Log line carries the review-token total.
 *
 * Usage: npx tsx tools/check_plans.ts [--list-paths] [plan.md ...]
 *
 * --list-paths also prints, per plan, the L3 modify paths it found existing (for /verify-plan's
 * prompt, so the reviewer skips those existence checks).
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PLANS = join(ROOT, 'docs', 'plans');
const WORKFLOW = join(ROOT, 'docs', 'WORKFLOW.md');
const SKIP_NAMES = ['OPEN.md', 'BACKLOG.md', '_TEMPLATE.md'];
const PATH_ROOTS = ['src', 'test', 'tools', 'docs'];
const HEADER_FIELDS = ['Tier', 'Status', 'OPEN.md entry'];

const FENCE = /^\s*(```|~~~)/;
const BUDGET_ROW = /^\|\s*(\w+)\s*\|\s*≤\s*(\d+)k chars\s*\|/gm;
const BACKTICK = /`([^`\s]+)`/g;
const ADD_MARK = /\((?:add|new)\b/i;
const UNTICKED = /^\s*- \[ \]/;
const FILE_HEADS = ['file', 'files', 'path'];
// Verified, or a later step (a slice done, closed); "unverified" and "not verified" don't count.
const VERIFIED_OR_LATER = /(?<!un)\bverified\b|\bslice \d+ done\b|\bclosed\b|^\W*done\b/i;
const TOKEN_TOTAL = /\btotal\b[^\n]{0,40}?\d[\d,.]*\s*k\b/i;

export type Result = { warnings: string[]; existingPaths: string[] };

/** The lines of `text` with fenced code blocks blanked, so `## ` comments in code aren't headings. */
function unfencedLines(text: string): string[] {
  const out: string[] = [];
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) {
      inFence = !inFence;
      out.push('');
      continue;
    }
    out.push(inFence ? '' : line);
  }
  return out;
}

export function withoutLog(text: string): string {
  const raw = text.split(/(?<=\n)/);
  const lines = unfencedLines(text);
  for (let i = 0; i < lines.length; i++) {
    if (/^## Log\s*$/.test(lines[i]!)) return raw.slice(0, i).join('');
  }
  return text;
}

function section(lines: string[], prefix: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const line of lines) {
    if (line.startsWith('## ')) {
      inside = line.startsWith(prefix);
      continue;
    }
    if (inside) out.push(line);
  }
  return out;
}

function headerField(lines: string[], name: string): string | null {
  const pattern = new RegExp('^\\s*- \\*\\*' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\*\\*\\s*(.*)$');
  for (const line of lines) {
    if (line.startsWith('## ') || line.trim() === '---') return null;
    const m = pattern.exec(line);
    if (m) return m[1]!.trim();
  }
  return null;
}

/** Tier -> plan-size budget in chars, from the 'Plan budgets' table of WORKFLOW.md §4. */
export function readBudgets(workflow: string): Record<string, number> {
  const start = workflow.indexOf('**Plan budgets**');
  if (start < 0) return {};
  const out: Record<string, number> = {};
  for (const m of workflow.slice(start).matchAll(BUDGET_ROW)) out[m[1]!] = Number(m[2]) * 1000;
  return out;
}

/** The repo file a backticked token names, or null when it isn't a checkable path. */
function resolvePath(token: string, root: string): string | null {
  const path = token.replace(/[:#].*$/, '').replace(/[.,;]+$/, '');
  if (!path.includes('/') || /[…*<>{}|]/.test(path) || path.includes('...')) return null;
  const first = path.split('/', 1)[0]!;
  if (PATH_ROOTS.includes(first)) return join(root, path);
  const underSrc = join(root, 'src', first);
  if (first && existsSync(underSrc) && statSync(underSrc).isDirectory()) return join(root, 'src', path);
  return null;
}

function isAddRow(cells: string[], fileCol: number): boolean {
  return cells.some((c) => ['add', 'new'].includes(c.trim().toLowerCase())) || ADD_MARK.test(cells[fileCol] ?? '');
}

export function lint(name: string, text: string, budgets: Record<string, number>, root = ROOT): Result {
  const result: Result = { warnings: [], existingPaths: [] };
  const warn = (w: string): void => void result.warnings.push(w);
  const lines = unfencedLines(text);

  for (const f of HEADER_FIELDS) if (headerField(lines, f) === null) warn(`${name}: header has no \`${f}\` line`);

  const tierValue = headerField(lines, 'Tier') ?? '';
  const tier = Object.keys(budgets).find((t) => new RegExp('^\\W*' + t + '\\b').test(tierValue));
  const size = withoutLog(text).length;
  if (tier && size > budgets[tier]!) {
    warn(`${name}: ${Math.floor(size / 1000)}k chars without the Log, over the ${tier} budget ${budgets[tier]! / 1000}k: split or trim`);
  }

  let fileCol: number | null = null;
  let inTable = false;
  for (const line of section(lines, '## L3')) {
    if (!line.trimStart().startsWith('|')) {
      inTable = false;
      continue;
    }
    const cells = line.trim().replace(/^\||\|$/g, '').split('|');
    if (!inTable) {
      inTable = true;
      const heads = cells.map((c) => c.trim().toLowerCase());
      const idx = heads.findIndex((h) => FILE_HEADS.includes(h));
      fileCol = idx >= 0 ? idx : null;
      continue;
    }
    if (fileCol === null || fileCol >= cells.length || /^\s*\|[\s|:-]+\|\s*$/.test(line)) continue;
    if (isAddRow(cells, fileCol)) continue;
    for (const m of cells[fileCol]!.matchAll(BACKTICK)) {
      const target = resolvePath(m[1]!, root);
      if (target === null) continue;
      if (existsSync(target)) result.existingPaths.push(m[1]!);
      else warn(`${name}: L3 modify path \`${m[1]}\` does not exist`);
    }
  }

  const status = (headerField(lines, 'Status') ?? '').split('→').at(-1) ?? '';
  if (VERIFIED_OR_LATER.test(status) && !status.toLowerCase().includes('not verified')) {
    let inApproval = false;
    for (const line of lines) {
      if (line.includes('Human approval required')) inApproval = true;
      else if (line.startsWith('#') || line.trim() === '---') inApproval = false;
      else if (inApproval && UNTICKED.test(line)) {
        warn(`${name}: Status is verified but an approval box is unticked: ${line.trim().slice(0, 80)}`);
      }
    }
  }

  const log = text.slice(withoutLog(text).length);
  const rounds = log.split(/\r?\n/).filter((l) => l.startsWith('- ') && l.includes('/verify-plan round'));
  if (rounds.length && !TOKEN_TOTAL.test(log)) warn(`${name}: the Log has /verify-plan rounds but no review-token total line`);
  return result;
}

const SELF_TEST_BUDGETS = { Moderate: 25_000, High: 50_000 };
const HEAD = (tier: string, status: string): string =>
  `# T\n\n- **Tier:** ${tier} (why: x)\n- **Status:** ${status}\n- **OPEN.md entry:** no\n\n---\n\n`;
const FREE_TEXT_L3 = (modify: string): string =>
  '## L3 — Files\n\n| # | File | Change | Slice |\n|---|---|---|---|\n' +
  '| 1 | `tools/boundaries.ts` | New rule | 1 |\n' +
  '| 2 | `tools/no_such_new.ts` (add) | the lint, see `docs/WORKFLOW.md` | 3 |\n' +
  `| 3 | \`tools/${modify}\` | rewrite | 1 |\n\n`;
const ADD_MODIFY_L3 = (modify: string): string =>
  '## L3 — Program design\n\n| File | Responsibility (one sentence) | add/modify |\n|---|---|---|\n' +
  '| `audio/engine.ts` | Guarded command | modify |\n' +
  '| `audio/fx/no_such_new_fx.ts` | Flanger | add |\n' +
  `| \`dsp/${modify}\` · \`pll.ts\` | gains | modify |\n` +
  '| `messaging/protocol.ts` | new message, like `tools/queryRepo.ts` in another repo | modify |\n\n' +
  '```ts\n## a comment line naming `audio/not_a_file.ts`\n```\n\n' +
  '| Test | Proves |\n|---|---|\n| `flanger.render.test` (new) | sweep |\n\n';
const TAIL = (box: string, log: string): string =>
  `## L4 — Slices\n\n**Human approval required:**\n- [${box}] Q1\n\n---\n\n` +
  `## L1 — again\n\n**Acceptance criteria:**\n- [ ] not an approval box\n\n## Log\n\n${log}`;

function plan(o: { tier?: string; status?: string; l3?: (m: string) => string; modify?: string; box?: string; log?: string } = {}): string {
  const {
    tier = 'Moderate',
    status = 'verified',
    l3 = FREE_TEXT_L3,
    modify = 'boundaries.ts',
    box = 'x',
    log = '- d · /verify-plan round 1: ~28k tokens, total ~28k / budget 120k\n',
  } = o;
  return HEAD(tier, status) + l3(modify) + TAIL(box, log);
}

export function selfTest(): string[] {
  const templatePath = join(PLANS, '_TEMPLATE.md');
  const template = existsSync(templatePath)
    ? readFileSync(templatePath, 'utf8').replace(/(- \*\*Status:\*\*).*/, '$1 L1 draft')
    : null;
  const clean: Record<string, string> = {
    'free-text table': plan(),
    'add/modify table': plan({ l3: ADD_MODIFY_L3, modify: 'pll.ts' }),
    'status chain ending in L3 approved': plan({ status: 'L1 draft → L3 approved', box: ' ' }),
    'not yet verified, box open': plan({ status: 'L3 approved', box: ' ' }),
    'unverified, box open': plan({ status: 'unverified', box: ' ' }),
    'no review rounds yet': plan({ log: '- d · drafted\n' }),
  };
  if (template !== null) clean['_TEMPLATE.md shape'] = template;
  const broken: Record<string, string> = {
    'missing Tier': plan().replace('- **Tier:**', '- **Tear:**'),
    'phantom modify, free-text table': plan({ modify: 'no_such_tool.ts' }),
    'phantom modify, add/modify table': plan({ l3: ADD_MODIFY_L3, modify: 'no_such_dsp.ts' }),
    'unticked box under verified': plan({ box: ' ' }),
    'unticked box, status chain ending in slice 1 done': plan({ status: 'L3 approved → slice 1 done', box: ' ' }),
    'rounds without a total': plan({ log: '- d · /verify-plan round 1 (full): 3 issues, ~40k tokens\n' }),
    oversize: plan().replace('## Log', 'y'.repeat(26_000) + '\n\n## Log'),
  };
  const errors: string[] = [];
  for (const [label, text] of Object.entries(clean)) {
    const found = lint(label, text, SELF_TEST_BUDGETS).warnings;
    if (found.length) errors.push(`self-test: ${label}: should be clean but warned ${JSON.stringify(found)}`);
  }
  for (const [label, text] of Object.entries(broken)) {
    const found = lint(label, text, SELF_TEST_BUDGETS).warnings;
    if (found.length !== 1) errors.push(`self-test: ${label}: should warn once but warned ${JSON.stringify(found)}`);
  }
  return errors;
}

function planPaths(args: string[]): string[] {
  if (args.length) return args.map((a) => (isAbsolute(a) ? a : join(ROOT, a)));
  if (!existsSync(PLANS)) return [];
  return readdirSync(PLANS)
    .filter((n) => n.endsWith('.md') && !SKIP_NAMES.includes(n))
    .sort()
    .map((n) => join(PLANS, n));
}

/** Runs the lint; the last line is the summary, every WARN line before it a finding. */
export function run(args: string[] = []): string[] {
  const listPaths = args.includes('--list-paths');
  const out: string[] = [];
  const warnings = selfTest().map((e) => `WARN ${e}`);
  const selfTestState = warnings.length ? 'self-test FAILED' : 'self-test ok';
  const budgets = existsSync(WORKFLOW) ? readBudgets(readFileSync(WORKFLOW, 'utf8')) : {};
  if (!Object.keys(budgets).length) warnings.push("WARN docs/WORKFLOW.md: no 'Plan budgets' table found, size not checked");
  const plans = planPaths(args.filter((a) => a !== '--list-paths'));
  for (const path of plans) {
    const name = relative(ROOT, path).split('\\').join('/');
    if (!existsSync(path)) {
      warnings.push(`WARN ${name}: no such plan`);
      continue;
    }
    const result = lint(name, readFileSync(path, 'utf8'), budgets);
    warnings.push(...result.warnings.map((w) => `WARN ${w}`));
    if (listPaths) {
      const listed = result.existingPaths.map((p) => `\`${p}\``).join(', ') || 'none';
      out.push(`PATHS ${name}: L3 modify paths that exist: ${listed}`);
    }
  }
  out.push(...warnings, `check_plans: ${selfTestState}, ${plans.length} plans, ${warnings.length} warnings`);
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(run(process.argv.slice(2)).join('\n'));
}

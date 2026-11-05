// PostToolUse hook: fast per-file feedback right after an edit.
//
// - src/**/*.ts|svelte, wxt.config.ts -> tools/boundaries.ts (architecture rules, ~1 s)
// - docs/plans/<plan>.md               -> tools/check_plans.ts on that plan
// - docs/plans/OPEN.md|BACKLOG.md, docs/ideas/*.md -> tools/check_tracking.ts
// - contract files (protocol, settings, worklet, graph) -> a reminder of the docs that move with them
//
// Exit code 2 feeds stderr back to Claude so it fixes the problem immediately. Reminders go out
// as additionalContext and never block. A tool that fails to start is ignored here
// (`npm run verify` reports it).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const REMINDERS = [
  [/^src\/messaging\/protocol\.ts$/, 'Message protocol changed: update docs/api/messaging.md and the protocol table in docs/architecture.md in the same commit.'],
  [/^src\/settings\/storage\.ts$/, 'Settings schema: a new or changed field needs a version bump, a migration and a test loading the previous version (test/unit/settings.test.ts).'],
  [/^src\/entrypoints\/transport-worklet\.ts$|^src\/audio\/transport\.ts$/, 'Worklet contract: process() must never throw and always return true; port message changes go into docs/architecture.md (worklet port protocol).'],
  [/^src\/audio\/(deck|engine|eq|crossfader|master|routing)\.ts$/, 'Audio graph: topology changes update the audio-graph diagram in docs/architecture.md; audible param changes go through ramps.ts.'],
  [/^src\/entrypoints\/[^/]+\.ts$|^src\/entrypoints\/[^/]+\/main\.ts$/, 'Entrypoints: adding or removing one updates the extension-context diagram in docs/architecture.md.'],
  [/^tools\/link-bridge\//, 'Link bridge: testable logic lives in protocol.mjs (+ .d.mts) and is imported by vitest only, never by extension code.'],
];

function tsx(args) {
  const p = spawnSync(`npx --no-install tsx ${args}`, { cwd: ROOT, shell: true, encoding: 'utf8', timeout: 50_000 });
  if (p.error || p.status === null) return null;
  return { code: p.status, out: `${p.stdout ?? ''}${p.stderr ?? ''}`.trim() };
}

const data = JSON.parse(readFileSync(0, 'utf8'));
const abs = String(data?.tool_input?.file_path ?? '').replace(/\\/g, '/');
const root = ROOT.replace(/\\/g, '/');
const path = abs.toLowerCase().startsWith(root.toLowerCase() + '/') ? abs.slice(root.length + 1) : abs;

const problems = [];
if (/^src\/.*\.(ts|svelte)$/.test(path) || path === 'wxt.config.ts') {
  const r = tsx('tools/boundaries.ts');
  if (r && r.code !== 0) problems.push(`boundaries:\n${r.out}`);
} else if (/^docs\/plans\/[^/]+\.md$/.test(path) && !/(OPEN|BACKLOG|_TEMPLATE)\.md$/.test(path)) {
  const r = tsx(`tools/check_plans.ts "${path}"`);
  const warns = r?.out.split(/\r?\n/).filter((l) => l.startsWith('WARN')) ?? [];
  if (warns.length) problems.push(`check_plans:\n${warns.join('\n')}`);
} else if (/^docs\/plans\/(OPEN|BACKLOG)\.md$|^docs\/ideas\/[^/]+\.md$/.test(path)) {
  const r = tsx('tools/check_tracking.ts');
  const warns = r?.out.split(/\r?\n/).filter((l) => l.startsWith('WARN')) ?? [];
  if (warns.length) problems.push(`check_tracking:\n${warns.join('\n')}`);
}

if (problems.length) {
  console.error(problems.join('\n\n'));
  process.exit(2);
}

const notes = REMINDERS.filter(([re]) => re.test(path)).map(([, text]) => text);
if (notes.length) {
  console.log(
    JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: notes.join('\n') } }),
  );
}

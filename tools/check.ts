/**
 * Single entry point for all automated checks (the agents' back-pressure signal).
 *
 * Usage:
 *   npm run verify          # everything
 *   npm run verify:fast     # skip the production build
 *
 * Steps: boundaries (architecture rules a regex can prove), check_plans (plan lint, a WARN fails),
 * check_tracking (OPEN.md / BACKLOG.md / docs/ideas lint, a WARN fails), typecheck (svelte-check +
 * TypeScript), tests (vitest: unit, dsp, render), build (wxt build; skipped with --fast).
 *
 * A failing or missing tool is a FAIL, not a silent pass. The only exception is when there is
 * nothing for that tool to check yet. The last line is always the summary:
 *   check: N passed, M skipped, K failed
 */
import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as boundaries from './boundaries';
import * as checkPlans from './check_plans';
import * as checkTracking from './check_tracking';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ANSI = /\x1b\[[0-9;]*m/g;

type Status = 'PASS' | 'FAIL' | 'SKIP';
const results: Status[] = [];

function record(step: string, status: Status, detail = ''): void {
  results.push(status);
  if (status === 'FAIL') {
    console.log(`[FAIL] ${step}`);
    if (detail) console.log('  ' + detail.replace(/\n/g, '\n  '));
  } else {
    console.log(`[${status}] ${step}` + (detail ? `: ${detail}` : ''));
  }
}

function sh(cmd: string, timeoutMs = 600_000): { code: number; out: string } {
  const p = spawnSync(cmd, { cwd: ROOT, shell: true, encoding: 'utf8', timeout: timeoutMs, env: { ...process.env, FORCE_COLOR: '0', CI: process.env.CI ?? '1' } });
  const out = `${p.stdout ?? ''}${p.stderr ?? ''}`.replace(ANSI, '').trim();
  if (p.error) return { code: 1, out: `${p.error.message}\n${out}` };
  return { code: p.status ?? 1, out };
}

const tail = (out: string, n: number): string => out.split(/\r?\n/).slice(-n).join('\n');

/** A lint that prints WARN lines then a summary line: PASS with none, FAIL listing them. */
function lintStep(name: string, lines: string[]): void {
  const summary = lines.at(-1) ?? '';
  const warnings = lines.slice(0, -1).filter((l) => l.startsWith('WARN'));
  if (warnings.length) record(name, 'FAIL', [summary, ...warnings].join('\n'));
  else record(name, 'PASS', summary);
}

function stepBoundaries(): void {
  try {
    const { code, lines } = boundaries.run();
    record('boundaries', code === 0 ? 'PASS' : 'FAIL', code === 0 ? (lines.at(-1) ?? '') : lines.join('\n'));
  } catch (e) {
    record('boundaries', 'FAIL', `checker crashed: ${String(e)}`);
  }
}

function stepLint(name: string, run: () => string[]): void {
  try {
    lintStep(name, run());
  } catch (e) {
    record(name, 'FAIL', `lint crashed: ${String(e)}`);
  }
}

function stepTypecheck(): void {
  const { code, out } = sh('npx svelte-check --tsconfig ./tsconfig.json --output human');
  const summary = out.split(/\r?\n/).reverse().find((l) => /svelte-check found/.test(l)) ?? tail(out, 1);
  if (code === 0) record('typecheck', 'PASS', summary.trim());
  else {
    const errors = out.split(/\r?\n/).filter((l) => /\bError\b|error TS|Error:/.test(l)).slice(0, 40);
    record('typecheck', 'FAIL', [...errors, summary].join('\n') || tail(out, 40));
  }
}

function stepTests(): void {
  const { code, out } = sh('npx vitest run');
  const lines = out.split(/\r?\n/);
  const files = lines.find((l) => /^\s*Test Files\b/.test(l))?.trim() ?? '';
  const tests = lines.find((l) => /^\s*Tests\b/.test(l))?.trim() ?? '';
  if (code === 0) record('tests', 'PASS', [files, tests].filter(Boolean).join(' · ') || tail(out, 1));
  else {
    const failing = lines.filter((l) => /FAIL|AssertionError|Expected|Received|×|✗|Error:/.test(l)).slice(0, 40);
    record('tests', 'FAIL', [...failing, files, tests].filter(Boolean).join('\n') || tail(out, 40));
  }
}

function stepBuild(fast: boolean): void {
  if (fast) {
    record('build', 'SKIP', '--fast');
    return;
  }
  const { code, out } = sh('npx wxt build');
  if (code === 0) record('build', 'PASS', '.output/chrome-mv3');
  else record('build', 'FAIL', tail(out, 40));
}

function main(): number {
  const fast = process.argv.includes('--fast');
  stepBoundaries();
  stepLint('check_plans', () => checkPlans.run());
  stepLint('check_tracking', () => checkTracking.run());
  stepTypecheck();
  stepTests();
  stepBuild(fast);
  const count = (s: Status): number => results.filter((r) => r === s).length;
  console.log(`check: ${count('PASS')} passed, ${count('SKIP')} skipped, ${count('FAIL')} failed`);
  return count('FAIL') ? 1 : 0;
}

process.exit(main());

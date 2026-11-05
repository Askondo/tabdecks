/**
 * Boundary check: the architecture rules from CLAUDE.md "Key Rules" that a regex can prove.
 *
 * - src/dsp/ stays pure TS: no Web Audio / DOM / chrome globals or types, and imports only from
 *   inside src/dsp (relative './' specifiers).
 * - chrome.tabCapture.getMediaStreamId and getUserMedia are called only in src/audio/capture.ts
 *   (streamId is single-use; acquire and consume in one place).
 * - The service worker and the popup own no audio: no Web Audio / MediaStream use, no imports
 *   from src/audio or src/dsp.
 * - No offscreen document anywhere (chrome.offscreen).
 * - Extension code never imports tools/link-bridge (standalone Node native-messaging host).
 * - The manifest's permissions are exactly tabCapture, activeTab, storage, nativeMessaging, with
 *   no host permissions (wxt.config.ts).
 * - Every AudioWorklet `process()` wraps its body in try (worklet process must never throw).
 *
 * Code is matched with comments and string contents blanked, so `// AudioContext` in a comment
 * or `this.window` as a field passes while a bare `window.foo` fails. A built-in self-test runs
 * before the scan; if the checker itself is broken, the check fails.
 *
 * Usage: npx tsx tools/boundaries.ts
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'src');

const CAPTURE_OWNER = 'src/audio/capture.ts';
const ALLOWED_PERMISSIONS = ['activeTab', 'nativeMessaging', 'storage', 'tabCapture'];

type Rule = { pattern: RegExp; reason: string };

/** Web Audio / DOM / chrome surface that src/dsp must never touch. */
const DSP_FORBIDDEN: Rule[] = [
  {
    pattern:
      /\b(?:BaseAudioContext|OfflineAudioContext|AudioContext|AudioNode|AudioParam|AudioBuffer|AudioWorkletNode|AudioWorkletProcessor|AudioWorkletGlobalScope|registerProcessor|MediaStream\w*)\b/,
    reason: 'Web Audio / MediaStream type in src/dsp (keep it pure TS, CLAUDE.md)',
  },
  {
    pattern: /(?<![\w.$])(?:window|document|navigator|chrome|localStorage|requestAnimationFrame)\s*[.[(]/,
    reason: 'DOM / chrome global in src/dsp (keep it pure TS, CLAUDE.md)',
  },
];

/** Audio surface the service worker and popup must never own. */
const NO_AUDIO: Rule[] = [
  {
    pattern: /\b(?:AudioContext|OfflineAudioContext|AudioWorkletNode|MediaStream\w*|getUserMedia|getMediaStreamId)\b/,
    reason: 'audio or capture in the SW/popup (the mixer page owns all audio)',
  },
];

const CAPTURE_CALL: Rule = {
  pattern: /\b(?:getMediaStreamId|getUserMedia)\s*\(/,
  reason: `capture call outside ${CAPTURE_OWNER} (streamId is single-use; capture.ts is the only place)`,
};

const OFFSCREEN: Rule = {
  pattern: /\bchrome\s*\.\s*offscreen\b/,
  reason: 'offscreen document (never add one: MediaStreams cannot cross documents)',
};

export type Violation = { line: number; what: string };

/** Code with comments and string contents replaced by spaces (newlines kept). */
export function blankCommentsAndStrings(src: string): string {
  const out: string[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const ch = src[i]!;
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      while (i < n && src[i] !== '\n') {
        out.push(' ');
        i++;
      }
      continue;
    }
    if (ch === '/' && next === '*') {
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        out.push(src[i] === '\n' ? '\n' : ' ');
        i++;
      }
      if (i < n) {
        out.push('  ');
        i += 2;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      out.push(' ');
      i++;
      while (i < n && src[i] !== ch) {
        if (src[i] === '\\' && i + 1 < n) {
          out.push('  ');
          i += 2;
          continue;
        }
        if (ch !== '`' && src[i] === '\n') break; // unterminated plain string: stop at line end
        out.push(src[i] === '\n' ? '\n' : ' ');
        i++;
      }
      if (i < n && src[i] === ch) {
        out.push(' ');
        i++;
      }
      continue;
    }
    out.push(ch);
    i++;
  }
  return out.join('');
}

const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])([^'"\n]+)\1/g;

/** Every import/export specifier with its 1-based line. */
export function importSpecifiers(src: string): { line: number; spec: string }[] {
  const found: { line: number; spec: string }[] = [];
  for (const m of src.matchAll(IMPORT_SPEC)) {
    const line = src.slice(0, m.index).split('\n').length;
    found.push({ line, spec: m[2]! });
  }
  return found;
}

function matchRules(code: string, rules: Rule[]): Violation[] {
  const found: Violation[] = [];
  code.split('\n').forEach((text, idx) => {
    for (const { pattern, reason } of rules) {
      const m = pattern.exec(text);
      if (m) found.push({ line: idx + 1, what: `\`${m[0].trim()}\`: ${reason}` });
    }
  });
  return found;
}

export function dspViolations(src: string): Violation[] {
  const found = matchRules(blankCommentsAndStrings(src), DSP_FORBIDDEN);
  for (const { line, spec } of importSpecifiers(src)) {
    if (!spec.startsWith('./')) {
      found.push({ line, what: `import '${spec}': src/dsp imports only from inside src/dsp ('./…')` });
    }
  }
  return found;
}

export function noAudioViolations(src: string): Violation[] {
  const found = matchRules(blankCommentsAndStrings(src), NO_AUDIO);
  for (const { line, spec } of importSpecifiers(src)) {
    if (/(?:^@\/|\/)(?:audio|dsp)(?:\/|$)/.test(spec)) {
      found.push({ line, what: `import '${spec}': the SW/popup must not import audio or DSP code` });
    }
  }
  return found;
}

export function srcViolations(src: string, isCaptureOwner: boolean): Violation[] {
  const rules = isCaptureOwner ? [OFFSCREEN] : [CAPTURE_CALL, OFFSCREEN];
  const found = matchRules(blankCommentsAndStrings(src), rules);
  for (const { line, spec } of importSpecifiers(src)) {
    if (spec.includes('link-bridge')) {
      found.push({ line, what: `import '${spec}': extension code never imports tools/link-bridge` });
    }
  }
  return found;
}

/** Each `process(` method in a worklet must open a `try` within its first lines. */
export function workletViolations(src: string): Violation[] {
  const lines = blankCommentsAndStrings(src).split('\n');
  const found: Violation[] = [];
  lines.forEach((text, idx) => {
    if (/^\s*process\s*\(/.test(text) && !lines.slice(idx, idx + 10).some((l) => /\btry\s*\{/.test(l))) {
      found.push({ line: idx + 1, what: '`process(`: worklet process() must wrap its body in try/catch and return true' });
    }
  });
  return found;
}

/** Problems with the manifest permissions in wxt.config.ts. */
export function manifestViolations(src: string): string[] {
  const code = src.replace(/\/\/[^\n]*/g, '');
  const problems: string[] = [];
  const perms = /\bpermissions\s*:\s*\[([^\]]*)\]/.exec(code.replace(/\bhost_permissions\s*:\s*\[[^\]]*\]/g, ''));
  if (!perms) {
    problems.push('no `permissions: [...]` found');
  } else {
    const list = [...perms[1]!.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]!).sort();
    if (list.join(',') !== ALLOWED_PERMISSIONS.join(',')) {
      problems.push(`permissions are [${list.join(', ')}], must be exactly [${ALLOWED_PERMISSIONS.join(', ')}]`);
    }
  }
  const host = /\bhost_permissions\s*:\s*\[([^\]]*)\]/.exec(code);
  if (host && host[1]!.trim()) problems.push('host_permissions must stay empty');
  if (/\boptional_(?:host_)?permissions\b/.test(code)) problems.push('optional permissions are not allowed');
  return problems;
}

const SELF_TEST: { label: string; check: (s: string) => Violation[]; pass: string[]; fail: string[] }[] = [
  {
    label: 'dsp',
    check: dspViolations,
    pass: [
      '// AudioContext in a comment',
      '/* window.foo in a block\n comment */',
      "const s = 'navigator.userAgent in a string';",
      'private readonly window: number;',
      'this.window = Math.max(1, window);',
      'constructor(window = 9) {}',
      "import { Wsola } from './wsola';",
      "export { RingBuffer } from './ring-buffer';",
      'const sampleRate = 48000;',
    ],
    fail: [
      'const ctx = new AudioContext();',
      'function f(p: AudioParam) {}',
      'const w = window.innerWidth;',
      'document.body;',
      'chrome.storage.local.get();',
      "import { rampTo } from '../audio/ramps';",
      "import { x } from '@/audio/engine';",
      "const m = await import('svelte');",
    ],
  },
  {
    label: 'sw/popup',
    check: noAudioViolations,
    pass: [
      "import type { Message } from '@/messaging/protocol';",
      "import { defineBackground } from '#imports';",
      "import Popup from './Popup.svelte';",
      '// the mixer owns the AudioContext',
    ],
    fail: [
      'const ctx = new AudioContext();',
      'navigator.mediaDevices.getUserMedia({});',
      "import { AudioEngine } from '@/audio/engine';",
      "import { pllStep } from '../dsp/pll';",
    ],
  },
  {
    label: 'src',
    check: (s) => srcViolations(s, false),
    pass: [
      '// getMediaStreamId( is only called in capture.ts',
      "import { capture } from '@/audio/capture';",
    ],
    fail: [
      'const id = await chrome.tabCapture.getMediaStreamId({ targetTabId });',
      'await navigator.mediaDevices.getUserMedia({ audio: true });',
      'await chrome.offscreen.createDocument({});',
      "import { parse } from '../../tools/link-bridge/protocol.mjs';",
    ],
  },
  {
    label: 'worklet',
    check: workletViolations,
    pass: ['  process(\n    inputs: Float32Array[][],\n  ): boolean {\n    try {\n      return true;\n    } catch {}\n  }'],
    fail: ['  process(inputs: Float32Array[][]): boolean {\n    return true;\n  }'],
  },
];

const MANIFEST_OK = "permissions: ['tabCapture', 'activeTab', 'storage', 'nativeMessaging'],\nhost_permissions: [],";

export function selfTest(): string[] {
  const errors: string[] = [];
  for (const { label, check, pass, fail } of SELF_TEST) {
    for (const s of pass) {
      const hits = check(s);
      if (hits.length) errors.push(`self-test ${label}: should pass but flagged ${JSON.stringify(hits)}: ${JSON.stringify(s)}`);
    }
    for (const s of fail) {
      if (!check(s).length) errors.push(`self-test ${label}: should fail but passed: ${JSON.stringify(s)}`);
    }
  }
  if (srcViolations('await chrome.tabCapture.getMediaStreamId({});', true).length) {
    errors.push('self-test src: the capture owner must be allowed to call getMediaStreamId');
  }
  if (manifestViolations(MANIFEST_OK).length) errors.push('self-test manifest: the allowed set was flagged');
  for (const bad of [
    MANIFEST_OK.replace("'storage'", "'storage', 'tabs'"),
    MANIFEST_OK.replace('host_permissions: []', "host_permissions: ['<all_urls>']"),
    MANIFEST_OK.replace("'nativeMessaging'", "'nativeMessaging', 'offscreen'"),
  ]) {
    if (!manifestViolations(bad).length) errors.push(`self-test manifest: should fail but passed: ${JSON.stringify(bad)}`);
  }
  return errors;
}

function walk(dir: string, exts: string[]): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...walk(p, exts));
    else if (exts.some((e) => name.endsWith(e))) out.push(p);
  }
  return out.sort();
}

const rel = (p: string): string => relative(ROOT, p).split('\\').join('/');

/** Runs the check; returns exit code and the printed lines (last line = summary). */
export function run(): { code: number; lines: string[] } {
  const errors = selfTest();
  if (errors.length) return { code: 1, lines: errors };

  const problems: string[] = [];
  const files = walk(SRC, ['.ts', '.svelte']);
  for (const path of files) {
    const name = rel(path);
    const src = readFileSync(path, 'utf8');
    const found: Violation[] = srcViolations(src, name === CAPTURE_OWNER);
    if (name.startsWith('src/dsp/')) found.push(...dspViolations(src));
    if (name === 'src/entrypoints/background.ts' || name.startsWith('src/entrypoints/popup/')) {
      found.push(...noAudioViolations(src));
    }
    if (/^src\/entrypoints\/[^/]*worklet[^/]*\.ts$/.test(name)) found.push(...workletViolations(src));
    for (const v of found) problems.push(`${name}:${v.line}: ${v.what}`);
  }
  for (const p of manifestViolations(readFileSync(join(ROOT, 'wxt.config.ts'), 'utf8'))) {
    problems.push(`wxt.config.ts: ${p}`);
  }
  if (problems.length) return { code: 1, lines: problems };
  return { code: 0, lines: [`boundaries: self-test ok, ${files.length} files + manifest clean`] };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, lines } = run();
  console.log(lines.join('\n'));
  process.exit(code);
}

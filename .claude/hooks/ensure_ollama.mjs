// PreToolUse hook: start Ollama (and pull the embedding model) before a code-context search.
//
// Registered for mcp__code-context__query_repo in .claude/settings.json with a 330 s timeout, which
// covers the worst case: 15 s start wait + 300 s first model pull. Ported from Graveworks. Never
// blocks: on any failure it prints one line to stderr, exits 0 and the tool call fails with its
// own error. Override the binary with the OLLAMA_EXE env var.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const DEFAULT_EXE = join(process.env.LOCALAPPDATA ?? '', 'Programs', 'Ollama', 'ollama.exe');
const OLLAMA_EXE = process.env.OLLAMA_EXE || (existsSync(DEFAULT_EXE) ? DEFAULT_EXE : 'ollama');
const TAGS_URL = 'http://127.0.0.1:11434/api/tags';
const MODEL = 'unclemusclez/jina-embeddings-v2-base-code'; // must match code-context-mcp config.ts
const START_TIMEOUT_MS = 15_000;
const POLL_MS = 500;
const PULL_TIMEOUT_MS = 300_000;

const warn = (m) => console.error(`ensure_ollama: ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function tags() {
  try {
    const res = await fetch(TAGS_URL, { signal: AbortSignal.timeout(2000) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

const hasModel = (data) =>
  (data?.models ?? []).some((m) => m?.name === MODEL || String(m?.name ?? '').startsWith(MODEL + ':'));

if ((await tags()) === null) {
  try {
    // Detached so `ollama serve` outlives the hook's process tree.
    const child = spawn(OLLAMA_EXE, ['serve'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (e) => warn(`could not start ${OLLAMA_EXE} (${e.message}); set OLLAMA_EXE`));
    child.unref();
  } catch (e) {
    warn(`could not start ${OLLAMA_EXE} (${e}); set OLLAMA_EXE`);
    process.exit(0);
  }
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline && (await tags()) === null) await sleep(POLL_MS);
}

const data = await tags();
if (data === null) {
  warn(`Ollama not reachable at ${TAGS_URL} after ${START_TIMEOUT_MS / 1000} s`);
} else if (!hasModel(data)) {
  const p = spawnSync(OLLAMA_EXE, ['pull', MODEL], { stdio: 'ignore', windowsHide: true, timeout: PULL_TIMEOUT_MS });
  if (p.error || p.status !== 0) warn(`pulling ${MODEL} failed (${p.error?.message ?? `exit ${p.status}`})`);
}
process.exit(0);

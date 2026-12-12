// UserPromptSubmit hook: warn when the conversation's context is large.
// Reads the last assistant usage in the transcript (input + cache tokens = what the model re-reads every turn).
// Measured across Graveworks, Deathzone and TabDecks: 96% of tokens were cache reads, and sessions over 20M tokens
// carried 29-100% of usage. Above LIMIT the hook adds a reminder; it never blocks.
import { openSync, readSync, fstatSync, closeSync, existsSync } from "node:fs";

const LIMIT = 120_000;
let input = "";
for await (const chunk of process.stdin) input += chunk;
const path = JSON.parse(input || "{}").transcript_path;
if (!path || !existsSync(path)) process.exit(0);
const fd = openSync(path, "r");
const size = fstatSync(fd).size;
const len = Math.min(size, 400_000);
const buf = Buffer.alloc(len);
readSync(fd, buf, 0, len, size - len);
closeSync(fd);
let ctx = 0;
for (const line of buf.toString("utf8").split("\n").reverse()) {
  if (!line.includes('"usage"')) continue;
  try {
    const u = JSON.parse(line).message.usage;
    ctx = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    break;
  } catch { /* partial line */ }
}
if (ctx > LIMIT) {
  console.log(`[context-guard] Context is ~${Math.round(ctx / 1000)}k tokens and is re-read every turn. If this request ` +
    "is a new task or slice, suggest /clear (or /session-end first). Otherwise suggest /compact.");
}

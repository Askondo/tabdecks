// Stop hook: the agent can't end a turn with red fast checks after changing files.
// If the working tree has uncommitted changes, run `npm run verify:fast`. On failure, exit 2: stderr goes back to
// Claude, which must fix it or say plainly that checks are red. `stop_hook_active` (set when Claude is already
// continuing because of this hook) lets the turn end on the second try, so it never loops.
import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
let input = "";
for await (const chunk of process.stdin) input += chunk;
const data = JSON.parse(input || "{}");
if (data.stop_hook_active) process.exit(0);
const status = spawnSync("git", ["status", "--porcelain"], { cwd: root, encoding: "utf8" });
if (status.status !== 0 || !status.stdout.trim()) process.exit(0);
const run = spawnSync('npm', ["run", "-s", "verify:fast"], { cwd: root, encoding: "utf8", shell: true });
if (run.status === 0) process.exit(0);
const tail = ((run.stdout || "") + (run.stderr || "")).trim().split("\n").slice(-40).join("\n");
process.stderr.write(`npm run verify:fast is red on the uncommitted changes. Fix it, or report it as red:\n${tail}\n`);
process.exit(2);

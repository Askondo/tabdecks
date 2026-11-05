// PreToolUse hook: block code-context searches that pass `branch`.
//
// Registered for mcp__code-context__query_repo in .claude/settings.json. On a file:// repo the
// server runs `git checkout <branch>` in the real working tree, which can switch the checked-out
// version or discard uncommitted edits. The index already follows HEAD, so `branch` is never needed.
import { readFileSync } from 'node:fs';

const data = JSON.parse(readFileSync(0, 'utf8'));
if (data?.tool_input?.branch) {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason:
          'query_repo with `branch` runs git checkout in the real working tree. ' +
          'Drop `branch`; the index already follows HEAD (CLAUDE.md, Code search).',
      },
    }),
  );
}

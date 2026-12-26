// @ts-check
// `tcb hook pretool`: Claude Code's PreToolUse hook, the writer lock and remote-command deny (AGT-6,
// SAF-3). It runs before every command of every agent, so it loads only what it needs (AGT-15).

import { askServer, HOOK_WAIT_MS, runCommand } from './ask-server.mjs';

await runCommand(async () => {
  let input = '';
  for await (const c of process.stdin) input += c;
  const ev = JSON.parse(input || '{}');
  if (!process.env.TCB_URL) return;
  const question = { tool: ev.tool_name, command: ev.tool_input?.command };
  const res = /** @type {{ allow?: boolean, reason?: string, decision?: string } | null} */ (await askServer('POST', '/api/agent/tcb_can_edit', question, HOOK_WAIT_MS).catch(() => null));
  if (res && res.allow === false) {
    process.stderr.write(`${res.reason ?? 'tcb: not allowed'}\n`);
    process.exit(2);
  }
  // ENG-18: a command the item's mode allows runs without Claude Code's own prompt; without command
  // modes anything not harmless gets Claude Code's prompt, as before
  if (res?.decision === 'allow' || res?.decision === 'ask') {
    const why = res.decision === 'allow' ? 'tcb: allowed by the command mode' : 'tcb: this flow has no command modes, so Claude Code asks';
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: res.decision, permissionDecisionReason: why } })}\n`);
  }
});

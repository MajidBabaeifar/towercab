#!/usr/bin/env node
// Stands in for Claude Code in tests: it starts and answers cloud sessions over a JSON file, FAKE_CLAUDE_STATE,
// and plays a local agent that only stays open. Like the real one it runs the hooks a project's settings name.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

const file = process.env.FAKE_CLAUDE_STATE;
const read = () => JSON.parse(readFileSync(file, 'utf8'));
const save = (s) => {
  writeFileSync(`${file}.${process.pid}`, JSON.stringify(s));
  renameSync(`${file}.${process.pid}`, file);
};
const argv = process.argv.slice(2);
const after = (k) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : undefined);

if (existsSync('.claude/settings.json'))
  for (const h of JSON.parse(readFileSync('.claude/settings.json', 'utf8')).hooks?.SessionStart ?? []) for (const x of h.hooks) spawnSync('sh', ['-c', x.command]);

const s = read();
if (argv.includes('-p')) {
  const id = after('--cloud');
  const text = readFileSync(0, 'utf8');
  const no = s.gone?.includes(id) ? `Session not found: ${id}` : s.deaf ? 'Service unavailable' : null;
  if (no) {
    console.log(JSON.stringify({ ok: false, session_id: id, error: no }));
    process.exit(1);
  }
  s.sessions.find((x) => x.id === id).messages.push(text);
  save(s);
  console.log(JSON.stringify({ ok: true, session_id: id, url: `https://claude.ai/code/${id}` }));
} else if (argv.includes('--cloud')) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    console.error('Error: --cloud needs an interactive terminal');
    process.exit(1);
  }
  s.starts = (s.starts ?? 0) + 1;
  if (s.start === 'question') {
    save(s);
    process.stdout.write('Do you trust the files in this folder?\r\n 1. Yes\r\n 2. No\r\n');
    setTimeout(() => {}, 60_000);
  } else if (s.start === 'refused') {
    save(s);
    console.log('Error: Claude has no access to this repository.');
    process.exitCode = 1;
  } else {
    const id = `session_${String(s.starts).padStart(4, '0')}`;
    s.sessions.push({ id, task: after('--cloud'), name: after('--name'), cwd: process.cwd(), files: readdirSync('.'), env: Object.keys(process.env), messages: [] });
    save(s);
    // `silent`: there is a session, and nothing says so
    if (s.start === 'silent') process.exit(1);
    console.log(`Created cloud session: ${after('--name')}\nView: https://claude.ai/code/${id}?from=cli&m=0\nResume with: claude --teleport ${id}`);
  }
} else {
  s.local = [...(s.local ?? []), { cwd: process.cwd(), files: readdirSync('.'), argv }];
  save(s);
  setTimeout(() => {}, 60_000);
}

// Which shell commands an agent may run without the person (ENG-18, ENG-20). tcb's PreToolUse hook
// asks the server about every Bash command; the answer comes from here.

import { SAFE_COMMANDS } from './adapters.ts';

/** Commands that never need the person: the adapter's SAFE_COMMANDS, more reading, recording work on
 * the item's branch, and common project checks. */
export const HARMLESS = [
  ...SAFE_COMMANDS,
  // reading and looking around
  'less', 'find', 'du', 'cd', 'printf', 'type', 'cmp', 'cut', 'tr', 'jq', 'basename', 'dirname', 'realpath', 'date', 'true',
  // git, read only
  'git shortlog',
  // git, local only: an agent records its work on its own branch (pushing stays SAF-2/SAF-5)
  'git add', 'git commit',
  // the project's own checks
  'npm test', 'npm run test', 'npm run lint', 'npm run typecheck', 'npm run check', 'npm run build', 'npm run format',
  'pnpm test', 'pnpm run test', 'pnpm run lint', 'pnpm run typecheck', 'pnpm run check', 'pnpm run build',
  'yarn test', 'yarn lint', 'yarn typecheck', 'yarn build',
  'node --test', 'npx tsc', 'tsc', 'npx eslint', 'eslint', 'npx prettier --check', 'npx biome check', 'biome check',
  'cargo check', 'cargo test', 'cargo clippy', 'cargo fmt', 'cargo build',
  'go test', 'go vet', 'go build',
  'pytest', 'python -m pytest', 'python3 -m pytest', 'ruff', 'mypy',
  'make test', 'make check', 'make lint',
];

/** WF-22, SAF-8: what a version 3 flow also lets every agent run without asking: more checks and
 * local git work on the item's own branch. Pushing stays as it is (SAF-2, SAF-5). */
export const V3_ALLOWED = [
  'npx vitest', 'npx biome', 'gofmt', 'mkdir',
  'git checkout -b', 'git switch', 'git restore', 'git stash', 'git rebase', 'git merge', 'git cherry-pick',
];

/** The parts of a shell line that each start a command: split on && || ; | & and newlines outside
 * quotes. Each part keeps its text with quoted spans blanked out (`'…'` → `''`), so a `>` or `|`
 * inside quotes is not read as shell syntax. */
export function segments(command: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (q) {
      if (c === q) {
        q = null;
        cur += c;
      } else if (q === '"' && c === '`') cur += c; // still runs inside double quotes
      else if (q === '"' && c === '$' && command[i + 1] === '(') {
        cur += '$(';
        i++;
      } else if (c === '\\' && q === '"') i++;
      continue;
    }
    if (c === '\\') {
      cur += command.slice(i, i + 2);
      i++;
    } else if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if (c === ';' || c === '\n' || c === '|' || (c === '&' && command[i + 1] !== '>' && command[i - 1] !== '>')) {
      out.push(cur);
      cur = '';
      if ((c === '|' || c === '&') && command[i + 1] === c) i++;
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

/** A segment's words without leading VAR=value assignments. */
function words(segment: string): string[] {
  const w = segment.split(/\s+/).filter(Boolean);
  while (w.length && /^[A-Za-z_]\w*=/.test(w[0])) w.shift();
  return w;
}

/** True when the segment starts with one of the prefixes, word by word. */
export function matchesPrefix(segment: string, prefixes: string[]): boolean {
  const w = words(segment);
  return prefixes.some((p) => {
    const pw = p.trim().split(/\s+/);
    return pw.length > 0 && pw.every((x, i) => w[i] === x);
  });
}

/** A harmless-looking segment that still writes or runs something else does not count as harmless. */
function sideEffects(segment: string): boolean {
  if (/\$\(|`|<\(|>\(/.test(segment)) return true; // substitution runs another command
  if (/>/.test(segment.replace(/\d*>&\d+/g, '').replace(/\d*>>?\s*\/dev\/null/g, ''))) return true; // writes a file
  const w = words(segment);
  if (w[0] === 'find' && w.some((x) => ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprintf', '-fls'].includes(x))) return true;
  return false;
}

export interface CommandPolicy {
  /** the mode's allowed prefixes, or '*' for any command */
  allow: string[] | '*';
  /** HARMLESS plus the flow's own additions */
  harmless: string[];
  /** prefixes the person allowed for this item (allow_command) */
  granted: string[];
}

/** ENG-18: the same policy as Claude Code allow rules, so Claude Code itself does not prompt for
 * what the mode allows. tcb's hook still refuses a part that writes a file or runs another command. */
export function claudeAllowRules(p: CommandPolicy): string[] {
  if (p.allow === '*') return ['Bash'];
  return [...new Set([...p.harmless, ...p.allow, ...p.granted])].map((x) => `Bash(${x}:*)`);
}

/** The first part of a command that needs the person, or null when it may run as is. */
export function needsPerson(command: string, p: CommandPolicy): string | null {
  if (p.allow === '*') return null;
  for (const s of segments(command)) {
    if (matchesPrefix(s, p.granted)) continue;
    if (!sideEffects(s) && (matchesPrefix(s, p.harmless) || matchesPrefix(s, p.allow))) continue;
    return s;
  }
  return null;
}

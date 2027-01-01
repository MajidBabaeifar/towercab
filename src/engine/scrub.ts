// WF-39: what a plugin says in an error or an answer, without the sign-ins it uses.

import { globRe } from '../sessions.ts';

const HIDDEN = '[hidden]';
const SECRET_NAME = /token|secret|passw|api_?key|private_?key|credential|authorization/i;
const PATTERNS: [RegExp, string][] = [
  // https://user:password@host
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1'],
  [/(authorization["']?\s*[:=]\s*["']?)(?:\w+\s+)?[^\s"']+/gi, `$1${HIDDEN}`],
  // with a digit, so "token authentication failed" stays readable
  [/\b(Bearer|Basic|token)\s+(?=\S*\d)[\w.~+/=-]{8,}/gi, `$1 ${HIDDEN}`],
  [/([?&;][\w-]*(?:token|key|secret|password|signature)=)[^&\s"']+/gi, `$1${HIDDEN}`],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, HIDDEN],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, HIDDEN],
  [/\b(?:gh[pousr]_|github_pat_|glpat-|glrt-|lin_api_|lin_oauth_|ATATT|sk-|xox[a-z]-)[\w=-]{8,}/g, HIDDEN],
];

const KEY_END = /-----END [A-Z ]*PRIVATE KEY-----/;

/** The values of settings whose name says that they are secret, however deep. */
function secretsIn(v: unknown, named = false): string[] {
  if (typeof v === 'string') return named ? [v] : [];
  if (!v || typeof v !== 'object') return [];
  return Object.entries(v).flatMap(([k, x]) => secretsIn(x, named || SECRET_NAME.test(k)));
}

/** Shortened, for a line on the page. */
export function scrub(text: string, options: unknown, deny: string[]): string {
  const out = hide(text, options, deny);
  return out.length > 600 ? `${out.slice(0, 599)}…` : out;
}

/** `options`: the plugin's own; `deny`: the names of environment variables the flow keeps from agents. */
export function hide(text: string, options: unknown, deny: string[]): string {
  const res = deny.map(globRe);
  const env = Object.entries(process.env).flatMap(([k, v]) => (v && (SECRET_NAME.test(k) || res.some((r) => r.test(k))) ? [v] : []));
  let out = text;
  // the longest first, so no part of one is left
  for (const s of [...env, ...secretsIn(options)].map((x) => x.trim()).filter((x) => x.length >= 6).sort((a, b) => b.length - a.length)) out = out.replaceAll(s, HIDDEN);
  for (const [re, to] of PATTERNS) out = out.replace(re, to);
  return withoutEnds(out);
}

/** The rest of a private key whose first line was cut off, as in the end of a log. */
function withoutEnds(text: string): string {
  if (!KEY_END.test(text)) return text;
  const lines = text.split('\n');
  for (const [i, l] of lines.entries()) {
    if (!KEY_END.test(l)) continue;
    lines[i] = HIDDEN;
    for (let j = i - 1; j >= 0; j--) {
      const last = lines[j].trimEnd().split(/\s/).at(-1) ?? '';
      // full lines of a key are long; only its last one can be short
      if (!/^[A-Za-z0-9+/=]+$/.test(last) || (last.length < 40 && j < i - 1)) break;
      lines[j] = HIDDEN;
    }
  }
  return lines.join('\n');
}

// AGT-11: what a Claude Code session used, read from the conversation file Claude Code keeps.
// tcb starts agent CLIs and never sees a bill, so this counts tokens, not money.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { claudeTranscript } from './claude-trust.ts';

export interface Usage {
  /** tokens the model wrote */
  output: number;
  /** tokens it read that were not served from cache */
  input: number;
  /** tokens it read from cache */
  cached: number;
  /** model turns */
  turns: number;
  model: string | null;
}

const cache = new Map<string, { at: number; size: number; usage: Usage }>();

/** Sums a conversation file, counting each model message once (Claude Code writes one line per content block). */
export function usageOfFile(file: string): Usage | null {
  if (!existsSync(file)) return null;
  const st = statSync(file);
  const hit = cache.get(file);
  if (hit && hit.at === st.mtimeMs && hit.size === st.size) return hit.usage;
  const seen = new Set<string>();
  const u: Usage = { output: 0, input: 0, cached: 0, turns: 0, model: null };
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"usage"')) continue;
    let m: { id?: string; model?: string; usage?: Record<string, unknown> } | undefined;
    try {
      m = (JSON.parse(line) as { message?: typeof m }).message;
    } catch {
      continue;
    }
    if (!m?.usage || !m.id || seen.has(m.id)) continue;
    seen.add(m.id);
    const n = (k: string) => (typeof m?.usage?.[k] === 'number' ? (m.usage[k] as number) : 0);
    u.output += n('output_tokens');
    u.input += n('input_tokens') + n('cache_creation_input_tokens');
    u.cached += n('cache_read_input_tokens');
    u.turns++;
    if (m.model && !m.model.startsWith('<')) u.model = m.model;
  }
  cache.set(file, { at: st.mtimeMs, size: st.size, usage: u });
  return u;
}

export function usageOf(cwd: string, agentSession: string, env: NodeJS.ProcessEnv = process.env): Usage | null {
  return usageOfFile(claudeTranscript(cwd, agentSession, env));
}

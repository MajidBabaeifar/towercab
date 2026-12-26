// AGT-11: what a Claude Code session used, read from the conversation file Claude Code keeps.
// tcb starts agent CLIs and never sees a bill, so this counts tokens, not money. The same file gives
// what an agent that talks with the person said to them (UI-17).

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

/** One reply of an agent to the person: the text of a model message, without its thinking or tool calls. */
export interface Said {
  id: string;
  ts: number;
  text: string;
}

/** UI-17: how many of an agent's latest replies are kept */
export const SAID_KEPT = 60;

const saidCache = new Map<string, { at: number; size: number; said: Said[] }>();

/** What the agent wrote to the person, oldest first: text blocks of its own messages, not those of
 * sub-agents, nor the prompt tcb wrote (a user message). Claude Code writes one line per block. */
export function saidOfFile(file: string): Said[] | null {
  if (!existsSync(file)) return null;
  const st = statSync(file);
  const hit = saidCache.get(file);
  if (hit && hit.at === st.mtimeMs && hit.size === st.size) return hit.said;
  const byId = new Map<string, Said>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.includes('"assistant"') || !line.includes('"text"')) continue;
    let r: { type?: string; isSidechain?: boolean; timestamp?: string; uuid?: string; message?: { id?: string; model?: string; content?: unknown } } | undefined;
    try {
      r = JSON.parse(line) as typeof r;
    } catch {
      continue;
    }
    const m = r?.message;
    if (r?.type !== 'assistant' || r.isSidechain || !m || m.model?.startsWith('<')) continue;
    const blocks = Array.isArray(m.content) ? (m.content as { type?: string; text?: unknown }[]) : [];
    const text = blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => (b.text as string).trim())
      .filter(Boolean)
      .join('\n\n');
    if (!text) continue;
    const id = m.id ?? r.uuid ?? String(byId.size);
    const prev = byId.get(id);
    if (!prev) byId.set(id, { id, ts: Date.parse(r.timestamp ?? '') || 0, text });
    else if (!prev.text.includes(text)) prev.text += `\n\n${text}`;
  }
  const said = [...byId.values()].slice(-SAID_KEPT);
  saidCache.set(file, { at: st.mtimeMs, size: st.size, said });
  return said;
}

export function saidOf(cwd: string, agentSession: string, env: NodeJS.ProcessEnv = process.env): Said[] | null {
  return saidOfFile(claudeTranscript(cwd, agentSession, env));
}

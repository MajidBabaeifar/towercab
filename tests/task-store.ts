// A test store with tasks built straight in it: what the metrics are read from (specs/metrics.md).

import { type Item, Store } from '../src/store.ts';

export const DAY = 86_400_000;
export const NOW = Date.UTC(2026, 11, 25, 12);

// ------------------------------------------------------------ a test store

export interface StepSpec {
  step: string;
  /** how the run ended: the step it went to, or done/dropped/@ask; nothing while it runs */
  to?: string;
  why?: string;
  /** the person sent it back before the step ran (version 3) */
  you?: boolean;
  ms?: number;
  /** an approval before the step: how long it waited and how it was answered */
  approval?: { ms: number; choice?: string; by?: 'level' };
  question?: number;
  agent?: string;
  failed?: boolean;
  numbers?: Record<string, number>;
  tokens?: { written: number; conversation?: string };
}

/** A minimal flow version: what the measures read of it. */
export function flowJson(version: 2 | 3, flows: Record<string, string[]>, extra: { prompt?: string; levels?: string[]; agents?: string[]; steps?: Record<string, object>; more?: object } = {}) {
  const stages: Record<string, unknown> = {};
  for (const steps of Object.values(flows))
    for (const s of steps) stages[s] = { id: s, title: s, steps: [{ id: s, actor: `${s}-agent`, prompt_text: extra.prompt ?? 'do it' }], gate: [], on: {}, ...extra.steps?.[s] };
  const actors = Object.fromEntries([...Object.values(flows).flat().map((s) => `${s}-agent`), ...(extra.agents ?? [])].map((a) => [a, { id: a, kind: 'agent' }]));
  return JSON.stringify({ version, name: 't', workflows: Object.entries(flows).map(([id, st]) => ({ id, title: id, stages: st })), stages, actors, autonomy: { levels: extra.levels ?? ['careful', 'normal'], defs: {} }, ...extra.more });
}

export class TestStore {
  store = new Store(':memory:');
  private n = 0;
  version(json: string, at = NOW - 90 * DAY): number {
    return this.store.addVersion('test', json, at);
  }
  /** One task through its steps, one after another from `at`; each run takes `ms` (an hour by default). */
  task(o: { flow: string; version: number; at: number; level?: string; repo?: string; steps: StepSpec[]; end?: 'done' | 'dropped' | 'cancelled' }): Item {
    const s = this.store;
    const it = s.insertItem({
      key: null, source: 'manual', source_ref: null, title: `t${++this.n}`, name: `t${this.n}`, status: o.end ?? 'active', autonomy: o.level ?? 'normal', route: o.flow,
      stage: o.steps[0].step, step_idx: 0, gate_idx: 0, entry: 0, version_id: o.version, repo: o.repo ?? null, base_branch: 'main', repos: [], branch: null, workspace: null, stage_base: null,
      fields: {}, labels: [], carried: {}, blocked_reason: null, standing_orders: {}, ask: null, escalate: 0, held: null, commands: {}, run_after: [], waits: 0, created_at: o.at, updated_at: o.at,
    } as Omit<Item, 'id' | 'rev'>);
    let t = o.at;
    let reason = 'created';
    for (const st of o.steps) {
      const entry = s.addTrail(it.id, st.step, 1, reason, t);
      const ms = st.ms ?? 3_600_000;
      if (st.approval) {
        const d = s.addDecision({ item_id: it.id, kind: 'approval', stage: st.step, visit: 1, entry, ref: st.step, prompt: null, choices: ['approve', 'send_back'], data: {}, created_at: t, due_at: null });
        s.closeDecision(d.id, st.approval.choice ?? 'approve', st.approval.by === 'level' ? `autonomy ${o.level ?? 'normal'}` : st.you ? 'not like this' : null, t + st.approval.ms);
      }
      if (st.question) {
        const d = s.addDecision({ item_id: it.id, kind: 'question', stage: st.step, visit: 1, entry, ref: 'q', prompt: 'which?', choices: [], data: {}, created_at: t + 1, due_at: null });
        s.closeDecision(d.id, 'answered', 'this one', t + 1 + st.question);
      }
      if (!st.you) {
        const run = s.addStepRun({ item_id: it.id, stage: st.step, visit: 1, entry, step: st.step, actor: st.agent ?? `${st.step}-agent`, attempt: 1, status: st.failed ? 'failed' : 'passed', outcome: null, outputs: st.numbers ? { report: { summary: 's', numbers: st.numbers } } : {}, session_id: null, agent_session: null, error: st.failed ? 'agent exited (code 1) without submitting' : null, nudges: 0, started_at: t, ended_at: t + ms });
        if (st.tokens)
          s.addSession({ id: `s${run.id}`, item_id: it.id, role: 'step', name: st.step, step_run: run.id, actor: st.agent ?? `${st.step}-agent`, adapter: 'claude', state: 'ended', agent_session: st.tokens.conversation ?? `c${run.id}`, log: '', interactive: 1, flags: { usage: { output: st.tokens.written, input: 10, cached: 100, turns: 1, model: null } }, started_at: t, ended_at: t + ms, last_output_at: null, last_input_at: null, exit_code: 0 });
      }
      if (!st.to) return s.item(it.id) as Item;
      t += ms;
      if (st.to === st.step || (st.to !== 'done' && st.to !== 'dropped' && !st.to.startsWith('@') && st.why !== undefined) || st.you) {
        s.addEvent(it.id, 'sent_back', { from: st.step, to: st.to, why: st.why ?? 'no comment', by: st.you ? 'you' : st.step }, t);
        reason = `${st.step}: sent back`;
      } else reason = `${st.step}: pass`;
      if (st.to === 'done' || st.to === 'dropped') s.addTrail(it.id, st.to, 0, reason, t);
      else if (st.to.startsWith('@')) {
        s.addEvent(it.id, 'asks_you', { stage: st.step, why: 'it said no' }, t);
        reason = 'it said no';
      }
    }
    if (o.end === 'cancelled') s.addTrail(it.id, 'cancelled', 0, 'not needed', t);
    return s.item(it.id) as Item;
  }
}

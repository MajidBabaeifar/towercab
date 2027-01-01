// Coordinator, informs, hibernation, child questions, helpers, agent tools and the
// owner's-word rule (AGT-3..AGT-8).

import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildLaunch, noisePatterns, promptPatterns, remoteDenied } from '../adapters.ts';
import { canResume } from '../claude-trust.ts';
import { needsPerson } from '../commands.ts';
import { INTERVIEW_STAGE } from '../config/load.ts';
import type { AgentActor, AgentHostDef } from '../config/types.ts';
import { checkoutNames } from '../repos.ts';
import { FINAL, type Decision, type Item, type SessionRow, type StepRun } from '../store.ts';
import { saidOf, usageOf, type Said, type Usage } from '../usage.ts';
import { cleanTyped, menuPick, newTyping, readTyped, type Typing } from '../util/typed.ts';
import { shownCarried, shownOutputs } from './base.ts';
import { coordinatorId, type Engine, type Post } from './engine.ts';
import { CLOUD_LABELS } from './cloud.ts';
import { Outside } from './outside.ts';
import { activityOf, attentionOf, choiceLabels, entryContext, informLine, informText, linksOf, pullRequestIn, relayedText, runMeaning, stageTitle, summaryOf } from './explain.ts';
import { afterOf, isWaiting, pendingOf, waitedBy } from './order.ts';
import { atPrompt, bottomRows, OpError, runOp, sectionOf, stepsNoLongerAsked, type OpAction, type Section } from './ops.ts';
import { repoStates } from './together.ts';

const IMPORTANT = ['blocked', 'gate_opened', 'child_question', 'talk_required', 'done', 'asks_you'];
const OWN_INITIATIVE: OpAction[] = ['note', 'name', 'escalate', 'ask', 'ask_clear', 'rerun', 'set_autonomy'];
const MAX_HELPERS = 2;
const IDLE_MS = 1500;

export const TOOLS_BY_ROLE: Record<string, string[]> = {
  step: ['tcb_context', 'tcb_submit', 'tcb_message', 'tcb_ask'],
  coordinator: ['tcb_context', 'tcb_item', 'tcb_op', 'tcb_ask', 'tcb_propose', 'tcb_spawn', 'tcb_message', 'tcb_decide', 'tcb_submit'],
  helper: ['tcb_context', 'tcb_item'],
};

export const TOOL_DOCS: Record<string, { description: string; properties: Record<string, unknown>; required?: string[] }> = {
  tcb_context: { description: 'Read the item, stage, step, inputs, required outputs and outcomes for this session.', properties: {} },
  tcb_submit: {
    description: 'Finish the step: submit the declared outputs (JSON values) and, if the step has outcomes, one outcome.',
    properties: { outputs: { type: 'object' }, outcome: { type: 'string' } },
  },
  tcb_message: {
    description:
      "Type a message into another session of this item ('coordinator', a step id or a session id). The coordinator passes the owner's answers on with it; tcb records them in the item's history. keys: true types the text as raw keys (no prefix, no Enter), for example '1' to pick an option at a prompt in the agent's terminal.",
    properties: { to: { type: 'string' }, text: { type: 'string' }, keys: { type: 'boolean' } },
    required: ['to', 'text'],
  },
  tcb_decide: {
    description:
      "Settle what the item waits on for the owner (an approval, a person step's choice, a proposal, a finished agent to release), as the owner told you. owner_quote: the owner's words in your terminal asking for it. decision: the open decision's id from tcb_item (optional when only one takes the choice).",
    properties: { choice: { type: 'string' }, comment: { type: 'string' }, owner_quote: { type: 'string' }, decision: { type: 'number' } },
    required: ['choice', 'owner_quote'],
  },
  tcb_ask: { description: 'Ask a question: a step agent asks the coordinator; the coordinator asks the owner.', properties: { question: { type: 'string' }, item: { type: 'string' } }, required: ['question'] },
  tcb_item: { description: 'Read an item: route, stage, steps, open decisions, sessions, trail.', properties: { item: { type: 'string' } } },
  tcb_op: {
    description:
      "Run an operator action on an item (resume, goto, rerun, start, force, set_autonomy, set_repo, reroute, cancel, stop, note, ask, ask_clear, name, escalate, standing_order, standing_order_clear). When the owner asks you to remember an answer for every item, use standing_order with opts { for: 'all' }. Beyond read/note/rename/escalate/rerun-failed and a level that asks the owner at least as much, you must pass owner_quote: the owner's recent words asking for it; otherwise it becomes a proposal.",
    properties: { item: { type: 'string' }, action: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, opts: { type: 'object' }, reason: { type: 'string' }, owner_quote: { type: 'string' } },
    required: ['action', 'reason'],
  },
  tcb_propose: {
    description: 'Propose an operator action for the owner to confirm.',
    properties: { item: { type: 'string' }, action: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, opts: { type: 'object' }, reason: { type: 'string' } },
    required: ['action', 'reason'],
  },
  tcb_spawn: { description: 'Start a read-only helper session for this item (at most 2).', properties: { prompt: { type: 'string' } }, required: ['prompt'] },
};

interface Pending {
  events: string[];
  firstAt: number;
  /** the item whose coordinator this waits for, when known */
  item?: number;
  important: boolean;
}

/** A gate the autonomy level or a remembered answer passed: tcb's own note, not something the person wrote. */
const isOwnPass = (comment: string) => /^(autonomy |standing order|remembered)/i.test(comment);

export class Hub {
  e: Engine;
  viewers = new Map<string, number>();
  pending = new Map<string, Pending>();
  crashes = new Map<string, number[]>();
  /** what the person is typing in each terminal, not sent yet (AGT-14) */
  lineBuf = new Map<string, Typing>();
  /** sessions known to wait at a prompt, so the page hears each change and the coordinator a child prompt once */
  prompted = new Set<string>();
  /** AGT-10: when a noise dialog was last closed in a session */
  private dismissed = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private sectionsAt = 0;
  /** each open item's reason a second ago */
  reasons = new Map<number, string>();
  private finalTimers = new Map<number, NodeJS.Timeout>();

  constructor(e: Engine) {
    this.e = e;
    e.on('event', (ev: { item: number | null; type: string; data: Record<string, unknown> }) => this.onEvent(ev));
    e.on('item-created', (id: number) => {
      if (this.e.global().coordinator?.start === 'always')
        void this.startCoordinator(id).catch((err) => {
          if (!this.e.stopping) this.e.event(id, 'coordinator_failed', { error: (err as Error).message });
        });
    });
  }

  start() {
    this.timer = setInterval(() => this.tick(), 400);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
    for (const t of this.finalTimers.values()) clearTimeout(t);
  }

  coordId(item: number) {
    return coordinatorId(item);
  }

  // ------------------------------------------------------------ host sessions

  private hostLaunch(role: 'coordinator' | 'helper', host: AgentHostDef, item: Item | null, sid: string, earlier: string | null, extraPrompt?: string) {
    const g = this.e.global();
    const actor = g.actors[host.actor] as AgentActor;
    const adapter = this.e.adapterFor(item, host.actor, actor.adapter);
    // AGT-20: a conversation that holds the personal setup is not gone on with
    const resume = earlier && adapter === 'claude' && !actor.personal_setup && item && this.e.holdsSetup(item.id, earlier) ? null : earlier;
    const base = host.prompt_text ?? (host.prompt && existsSync(resolve(this.e.home, host.prompt)) ? readFileSync(resolve(this.e.home, host.prompt), 'utf8') : '');
    const intro =
      role === 'helper'
        ? `You are a read-only helper for ${item?.name}. Answer and report; do not edit files.`
        : `You coordinate ${item?.name} (WI-${item?.id}). tcb informs you of events; use the tcb_* tools.`;
    const permissions = role === 'helper' || (role === 'coordinator' && host.edits === 'never') ? 'read_only' : actor.permissions;
    const push = actor.push && role !== 'helper';
    const network = actor.network && role !== 'helper';
    return {
      adapter,
      personal_setup: !!actor.personal_setup,
      push,
      network,
      secrets: actor.secrets && role !== 'helper',
      sandbox: !!actor.sandbox,
      launch: buildLaunch({
        actor,
        push,
        network,
        adapter,
        adapterDef: g.adapters[adapter],
        level: item?.autonomy ?? g.autonomy.default,
        permissions,
        prompt: [base.trim(), intro, extraPrompt ?? ''].filter(Boolean).join('\n\n'),
        resume,
        home: this.e.home,
        cwd: item?.workspace ?? this.e.home,
        env: this.e.baseEnv(item, sid, true, { push, secrets: actor.secrets && role !== 'helper', keep: actor.keep_env }),
        disallowed: g.security.agent_disallowed_commands,
        allowed: [...g.security.agent_allowed_commands, ...(actor.allowed_commands ?? [])],
        allowRules: this.e.allowRules(item, permissions === 'read_only' || permissions === 'review', host.actor),
        mockFile: actor.mock,
        role,
      }),
      permissions,
    };
  }

  liveCoordinators(): SessionRow[] {
    return [...this.e.sessions.live.keys()]
      .map((id) => this.e.store.session(id))
      .filter((s) => s?.role === 'coordinator')
      .sort((a, b) => a!.started_at - b!.started_at) as SessionRow[];
  }

  async startCoordinator(itemId: number, wake = false): Promise<void> {
    const g = this.e.global();
    const host = g.coordinator;
    // nothing starts while tcb shuts down (a late inform may still ask to wake a coordinator)
    if (!host || this.e.stopping) return;
    const item = this.e.mustItem(itemId);
    const sid = this.coordId(itemId);
    // ENG-32: an item that waits for others has no coordinator
    if (this.e.sessions.get(sid) || isWaiting(item)) return;
    // max_live_coordinators: hibernate the stalest unviewed one, or wait hibernated
    const live = this.liveCoordinators();
    if (live.length >= this.e.global().limits.max_live_coordinators) {
      const victim = live.filter((s) => !this.viewers.get(s.id)).sort((a, b) => (a.last_output_at ?? 0) - (b.last_output_at ?? 0))[0];
      if (!victim) {
        this.markHibernated(sid, itemId);
        return;
      }
      await this.hibernate(victim.id);
    }
    if (this.e.stopping) return; // shutdown began while another coordinator was put to sleep
    const prev = this.e.store.session(sid);
    let resumeId = wake ? (prev?.agent_session ?? null) : null;
    let l = this.hostLaunch('coordinator', host, item, sid, resumeId);
    // Claude keeps a conversation under the folder it ran in: one never saved, or saved under a workspace
    // tcb has since removed (a finished item), can't be resumed, so the coordinator starts fresh
    if (resumeId && l.adapter === 'claude' && !canResume(item.workspace ?? this.e.home, resumeId)) {
      resumeId = null;
      l = this.hostLaunch('coordinator', host, item, sid, null);
    }
    const { adapter, launch, permissions, personal_setup, push, network, secrets, sandbox } = l;
    this.e.spawnSession(
      { id: sid, item_id: itemId, role: 'coordinator', name: 'coordinator', step_run: null, actor: host.actor, adapter, state: 'running', agent_session: launch.agentSession, interactive: 1, flags: { permissions, personal_setup, push, network, secrets, sandbox, prompt_patterns: promptPatterns(adapter, g.adapters[adapter]?.prompt_patterns) } },
      launch.argv,
      item.workspace ?? this.e.home,
      launch.env,
      wake,
    );
    this.watchCrash(sid);
  }


  private markHibernated(sid: string, itemId: number) {
    const row = this.e.store.session(sid);
    if (row) this.e.store.patchSession(sid, { state: 'hibernated' });
    else
      this.e.store.addSession({
        id: sid,
        item_id: itemId,
        role: 'coordinator',
        name: 'coordinator',
        step_run: null,
        actor: this.e.global().coordinator?.actor ?? null,
        adapter: null,
        state: 'hibernated',
        agent_session: null,
        log: resolve(this.e.runDir, 'sessions', `${sid}.log`),
        interactive: 1,
        flags: {},
        started_at: this.e.now(),
        ended_at: null,
        last_output_at: null,
        last_input_at: null,
        exit_code: null,
      });
    this.e.changed(itemId);
  }

  private watchCrash(sid: string) {
    const live = this.e.sessions.get(sid);
    live?.exited.then((code) => {
      const row = this.e.store.session(sid);
      // tcb shutting down stops its coordinators: that is no crash (ENG-13)
      if (!row || row.state === 'hibernated' || code === 0 || this.e.stopping) return;
      const item = row.item_id ? this.e.store.item(row.item_id) : null;
      if (item && FINAL.includes(item.status)) return;
      const now = this.e.now();
      const recent = (this.crashes.get(sid) ?? []).filter((t) => now - t < 600_000);
      recent.push(now);
      this.crashes.set(sid, recent);
      this.e.store.patchSession(sid, { state: 'crashed' });
      if (recent.length > 3) return this.e.changed(row.item_id ?? undefined);
      setTimeout(() => {
        if (row.item_id) void this.startCoordinator(row.item_id, true);
      }, 1000).unref();
    });
  }

  async hibernate(sid: string) {
    if (!this.e.sessions.get(sid)) return;
    this.e.store.patchSession(sid, { state: 'hibernated' });
    await this.e.sessions.stop(sid, 2000);
    this.e.store.patchSession(sid, { state: 'hibernated' });
    this.e.changed();
  }

  /** Wake a hibernated host session (selecting, attaching, typing, important inform). */
  async wake(sid: string) {
    const row = this.e.store.session(sid);
    if (!row || this.e.sessions.get(sid)) return;
    if (row.role === 'coordinator' && row.item_id) await this.startCoordinator(row.item_id, true);
  }

  coordinatorDown(item: Item): boolean {
    if (!this.e.global().coordinator || FINAL.includes(item.status)) return false;
    const row = this.e.store.session(this.coordId(item.id));
    return !!row && row.state === 'crashed';
  }

  /** The item's section and since when it has been there (ENG-14, CLI-9). */
  section(item: Item, outside?: Outside | null): { section: Section; reason: string; since: number } {
    const sec = sectionOf(this.e, item, this.coordinatorDown(item), undefined, outside);
    const seen = this.e.store.itemSection(item.id);
    if (seen?.section === sec.section) return { ...sec, since: seen.since };
    // first sight of an item from before tracking: its last update if final, else its stage entry
    const since = seen ? this.e.now() : FINAL.includes(item.status) ? item.updated_at : (this.e.store.trail(item.id).at(-1)?.ts ?? item.created_at);
    this.e.store.setItemSection(item.id, sec.section, since);
    return { ...sec, since };
  }

  // ------------------------------------------------------------ informs (AGT-3)

  private onEvent(ev: { item: number | null; type: string; data: Record<string, unknown> }) {
    if (ev.item === null) return;
    const host = this.e.global().coordinator;
    const item = this.e.store.item(ev.item);
    if (!item) return;
    // an item that never got its coordinator (it failed while being created) gets one when the person acts on it
    const sid = this.coordId(item.id);
    const fail = (err: unknown) => {
      if (!this.e.stopping) this.e.event(item.id, 'coordinator_failed', { error: (err as Error).message });
    };
    const always = host?.start === 'always';
    if (ev.type === 'op' && always && item.status === 'active' && !isWaiting(item) && !this.e.store.session(sid)) void this.startCoordinator(item.id).catch(fail);
    const text = informText(this.e, item, ev.type, ev.data);
    const informAs = ev.type === 'child_prompt' ? 'child_question' : ev.type;
    if (ev.type === 'interview_waiting' && host) {
      // ENG-16: the person fills in a form; a coordinator that runs anyway (or always) asks as well
      const queue = () => this.queue(sid, text, true, item.id);
      if (this.e.sessions.get(sid)) queue();
      else if (always) void this.startCoordinator(item.id, !!this.e.store.session(sid)).then(queue, fail);
    } else if (host?.inform.includes(informAs) && (always || this.e.store.session(sid))) this.queue(sid, text, always && IMPORTANT.includes(informAs), item.id);
    if (ev.type === 'done' || ev.type === 'dropped' || ev.type === 'cancelled') {
      const grace = host ? this.e.clock.ms(host.final_grace) : 0;
      const t = setTimeout(() => void this.e.sessions.stop(this.coordId(ev.item as number), 2000), grace);
      t.unref();
      this.finalTimers.set(ev.item, t);
    }
    if (ev.type === 'decided' && ev.data.kind === 'proposal' && ev.data.choice === 'confirm') void this.executeProposal(Number(ev.data.decision));
  }

  queue(sid: string, text: string, important: boolean, item?: number) {
    const p = this.pending.get(sid) ?? { events: [], firstAt: this.e.now(), important: false };
    // one line per item: "[tcb] WI-2 title: a · b"
    const it = item !== undefined ? this.e.store.item(item) : undefined;
    const prefix = it ? `[tcb] WI-${it.id} ${it.title}: ` : '';
    const i = prefix ? p.events.findIndex((x) => x.startsWith(prefix)) : -1;
    if (i >= 0) p.events[i] = `${p.events[i]} · ${text}`;
    else p.events.push(it ? informLine(it, [text]) : text);
    p.important ||= important;
    p.item ??= item;
    this.pending.set(sid, p);
  }

  private tick() {
    const now = this.e.now();
    for (const [sid, p] of this.pending) {
      const live = this.e.sessions.get(sid);
      // ENG-35: a sleeping or ended coordinator is read again only after something about its item changed
      const row = live || p.item === undefined ? this.e.store.session(sid) : this.e.store.keep(p.item, 'coordinator', () => this.e.store.session(sid));
      const host = this.e.global().coordinator;
      if (!row || !host) {
        this.pending.delete(sid);
        continue;
      }
      if (!live) {
        if (p.important && row.state === 'hibernated') void this.wake(sid);
        continue;
      }
      if (now - p.firstAt < this.e.clock.ms(host.debounce)) continue;
      const quiet = this.e.clock.ms(this.e.global().defaults.person_quiet);
      if (now - live.lastOutputAt < IDLE_MS || (live.personInputAt && now - live.personInputAt < quiet)) continue;
      // never type into a line the person has started but not sent
      if (this.lineBuf.get(sid)?.line) continue;
      // one line per item, sent one by one so a TUI never receives a bare newline mid-message
      this.e.sessions.type(sid, p.events.join(' | '));
      this.pending.delete(sid);
    }
    // hibernate idle, unviewed hosts
    for (const s of this.liveCoordinators()) {
      const live = this.e.sessions.get(s.id);
      if (!live || this.viewers.get(s.id) || this.pending.has(s.id)) continue;
      const host = this.e.global().coordinator;
      if (host && now - Math.max(live.lastOutputAt, live.lastInputAt) > this.e.clock.ms(host.hibernate_after)) void this.hibernate(s.id);
    }
    // child questions: relay to the person after relay_timeout or when the coordinator is down
    for (const d of this.e.store.openDecisions()) {
      if (d.kind !== 'question' || d.data.relayed) continue;
      const item = this.e.store.item(d.item_id);
      // AGT-5: only a coordinator that starts with every item gets the first try at a question; one
      // that is still starting counts as there, one that crashed or ended does not
      const row = item ? this.e.store.session(this.coordId(item.id)) : undefined;
      const down = !!row && !this.e.sessions.get(row.id) && row.state !== 'hibernated';
      if ((d.due_at && now >= d.due_at) || down || this.e.global().coordinator?.start !== 'always') {
        this.e.store.patchDecision(d.id, { data: { ...d.data, relayed: true } });
        this.e.changed(d.item_id);
      }
    }
    // when each open item entered its section, noticed within a second even if nobody looks (CLI-9)
    if (now - this.sectionsAt >= 1000) {
      this.sectionsAt = now;
      const reasons = new Map<number, string>();
      for (const it of [...this.e.store.openItems(), ...this.e.store.finishedUnseen()]) {
        const { reason } = this.section(it);
        reasons.set(it.id, reason);
        // an agent goes quiet, or waits on, without anything being written: tell the page (AGT-16)
        const was = this.reasons.get(it.id);
        if (was !== undefined && was !== reason) this.e.changed(it.id);
      }
      this.reasons = reasons;
    }
    // a session that stops at a prompt in its terminal, or leaves one: the page hears it at once, and
    // the coordinator is told once about a child's (UI-13)
    for (const [id, l] of this.e.sessions.live) {
      const row = this.e.store.session(id);
      if (!row || row.item_id === null) continue;
      const waiting = atPrompt(l, (row.flags.prompt_patterns as string[] | undefined) ?? []);
      if (waiting === this.prompted.has(id)) continue;
      if (waiting) this.prompted.add(id);
      else this.prompted.delete(id);
      // ENG-40: how long a run stood still at a prompt in its terminal
      if (row.role === 'step') {
        if (waiting) this.e.store.openWait(row.item_id, row.step_run, 'prompt', now);
        else this.e.store.closeWait(row.item_id, row.step_run, 'prompt', now);
      }
      if (waiting && row.role === 'step') this.e.event(row.item_id, 'child_prompt', { from: row.name, session: id, screen: bottomRows(l.screen(), 6).map((r) => r.trim()).join(' | ') });
      else this.e.changed(row.item_id);
    }
    // AGT-10: close dialogs that ask nothing about the work, so typed text is never lost in one
    for (const [id, l] of this.e.sessions.live) {
      const row = this.e.store.session(id);
      const noise = noisePatterns(row?.adapter ?? null);
      if (!row || !noise.length || now - (this.dismissed.get(id) ?? 0) < 2000) continue;
      const hit = noise.find((p) => atPrompt(l, [p]));
      if (!hit) continue;
      this.dismissed.set(id, now);
      l.write('\x1b');
      if (row.item_id !== null) this.e.event(row.item_id, 'dialog_closed', { session: id, from: row.name, dialog: hit });
    }
    // sessions' output times for the store (used by sections and the UI)
    for (const [id, l] of this.e.sessions.live) {
      const row = this.e.store.session(id);
      if (row && row.last_output_at !== l.lastOutputAt) this.e.store.patchSession(id, { last_output_at: l.lastOutputAt });
    }
  }

  // ------------------------------------------------------------ person input

  /** A person typed into a session: wake it, remember whole lines as owner prompts (AGT-8). What the
   * terminal sent by itself (mouse, focus, answers to queries) is passed on and nothing else (AGT-14). */
  personInput(sid: string, data: string) {
    const row = this.e.store.session(sid);
    if (!row) return false;
    const typing = this.lineBuf.get(sid) ?? newTyping();
    if (!this.e.sessions.get(sid)) {
      if (readTyped({ ...typing }, data).typed) void this.wake(sid);
      return false;
    }
    const { lines, typed } = readTyped(typing, data);
    this.lineBuf.set(sid, typing);
    if (!typed) return this.e.sessions.pass(sid, data);
    this.e.sessions.write(sid, data, true);
    this.e.store.patchSession(sid, { last_input_at: this.e.now() });
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      this.e.store.addOwnerPrompt(sid, line, this.e.now());
      // UI-12: the owner answering in the coordinator's terminal settles the coordinator's question
      const it = row.role === 'coordinator' && row.item_id !== null ? this.e.store.item(row.item_id) : undefined;
      if (it?.ask) {
        this.e.store.patchItem(it.id, { ask: null }, this.e.now());
        this.e.event(it.id, 'ask_answered', { text: line });
      }
      // a person answering a child agent closes its question, with a single key ('1', 'y') too
      for (const d of this.e.store.openDecisions(row.item_id ?? -1)) if (d.kind === 'question' && d.data.from === sid) this.e.store.closeDecision(d.id, 'answered', line, this.e.now());
      // UI-17: what the person tells an agent is part of the item's history; one key and Enter (a
      // menu pick) is kept as keys, not shown as a message
      if (row.role !== 'coordinator' && row.item_id !== null) this.e.event(row.item_id, 'relayed', { from: 'you', to: row.name, session: sid, text: line, keys: menuPick(line) });
    }
    this.e.changed(row.item_id ?? undefined);
    return true;
  }

  /** UI-17: the person's message to one agent, typed into its terminal and kept in the history.
   * Several lines go in as one paste, so a TUI does not send the first line alone. */
  tell(sid: string, text: string): void {
    const row = this.e.store.session(sid);
    const body = text.trim();
    if (!row || !body) throw new OpError(400, 'nothing to send');
    const cloud = this.e.cloud.of(sid);
    const mute = cloud && this.e.cloud.mute(cloud);
    if (mute) throw new OpError(409, mute);
    if (cloud ? !this.e.cloud.listens(cloud) : !this.e.sessions.get(sid)) throw new OpError(409, `${row.name} is not running, so it cannot read a message`);
    const now = this.e.now();
    // a whole message, not someone mid-sentence: it must not hold back an agent that is finishing (ENG-6)
    if (cloud) this.e.cloud.tell(cloud, body);
    else this.e.sessions.type(sid, body.includes('\n') ? `\x1b[200~${body}\x1b[201~` : body);
    this.e.store.patchSession(sid, { last_input_at: now });
    this.e.store.addOwnerPrompt(sid, body.replace(/\s+/g, ' '), now);
    if (row.item_id === null) return;
    const it = this.e.store.item(row.item_id);
    if (row.role === 'coordinator' && it?.ask) {
      this.e.store.patchItem(it.id, { ask: null }, now);
      this.e.event(it.id, 'ask_answered', { text: body });
    }
    for (const d of this.e.store.openDecisions(row.item_id)) if (d.kind === 'question' && d.data.from === sid) this.e.store.closeDecision(d.id, 'answered', body, now);
    this.e.event(row.item_id, 'relayed', { from: 'you', to: row.name, session: sid, text: body, keys: false, page: true });
    this.e.changed(row.item_id);
  }

  /** UI-16: the person answers what an item asks, straight from the page or `tcb answer`: an agent's
   * question goes to that agent, the coordinator's own question to the coordinator. */
  answer(item: Item, text: string, decision?: number): { to: string } {
    const open = this.e.store.openDecisions(item.id).filter((d) => d.kind === 'question');
    const d = decision !== undefined ? open.find((x) => x.id === decision) : open.at(-1);
    if (d) {
      const sid = String(d.data.from);
      this.tell(sid, text);
      return { to: this.e.store.session(sid)?.name ?? sid };
    }
    if (decision !== undefined) throw new OpError(409, `WI-${item.id} has no open question ${decision}`);
    if (item.ask) {
      this.tell(this.coordId(item.id), text);
      return { to: 'coordinator' };
    }
    // nothing asked: the message goes to the agent working on the item now
    const run = this.e.store.activeStepRuns(item.id).find((r) => r.session_id && (this.e.sessions.get(r.session_id) || this.e.cloud.of(r.session_id)));
    if (!run?.session_id) throw new OpError(409, `WI-${item.id} has no question open and no agent running`);
    this.tell(run.session_id, text);
    return { to: this.e.store.session(run.session_id)?.name ?? run.session_id };
  }

  // ------------------------------------------------------------ tools (AGT-7)

  private itemArg(row: SessionRow, arg: unknown): Item {
    if (row.item_id === null) throw new OpError(400, 'this session has no item');
    if (arg !== undefined && parseItemId(String(arg)) !== row.item_id) throw new OpError(403, 'this session can only act on its own item');
    return this.e.mustItem(row.item_id);
  }

  /** `outside`: for an agent, with what cloud agents wrote marked (AGT-19); null for the page. */
  describe(item: Item, outside: Outside | null = null) {
    const sec = this.section(item, outside);
    const wf = this.e.flow(item.version_id);
    const stage = wf.stages[item.stage];
    const ctx = entryContext(this.e.store, wf, item, outside);
    const route = wf.workflows.find((w) => w.id === item.route);
    const way = this.e.store.trail(item.id);
    const trail = outside?.trail(way) ?? way;
    const runs = this.e.store.stepRuns(item.id).map((r) => outside?.run(r) ?? r);
    const sessions = this.e.store.sessions(item.id).map((s) => this.sessionView(s));
    const said = this.agentSaid(item);
    const open = this.e.store.openDecisions(item.id).map((d) => outside?.decision(d) ?? d).map((d) => ({
      id: d.id,
      kind: d.kind,
      ref: d.ref,
      prompt: d.prompt,
      choices: d.choices,
      labels: d.kind === 'cloud' ? CLOUD_LABELS : d.stage ? choiceLabels(wf, d.stage, d.kind, d.choices, (d.data.map as Record<string, string>) ?? {}) : {},
      comment: d.data.comment ?? null,
      relayed: !!d.data.relayed,
      from: (d.data.from as string | undefined) ?? null,
      title: d.data.title as string | undefined,
      url: (d.data.url as string | undefined) ?? (d.kind === 'question' ? (this.e.cloud.of(String(d.data.from))?.url ?? undefined) : undefined),
      // ENG-57
      posts: d.data.posts as Post[] | undefined,
      from_session: d.kind === 'question' || d.kind === 'cloud' ? ((d.data.from as string | undefined) ?? null) : null,
      by: d.data.by ? (this.e.store.session(String(d.data.by))?.name ?? String(d.data.by)) : null,
    }));
    const stageTitleNow = stageTitle(wf, item.stage);
    return {
      // UI-11: what needs the person, for the box
      attention: attentionOf({
        section: sec.section,
        reason: sec.reason,
        status: item.status,
        blocked_reason: item.blocked_reason,
        ask: item.ask,
        stage_title: stageTitleNow,
        context: ctx,
        open,
        sessions,
        interview: item.stage === INTERVIEW_STAGE && item.status === 'active' ? this.interviewFields(item) : [],
        interview_note:
          typeof item.carried.repo_not_found === 'string'
            ? `No repository your GitHub sign-in reaches is called '${item.carried.repo_not_found}'. Give its full name, like github:<owner>/<name>, or the name as it is on GitHub.${typeof item.carried.repos_named === 'string' ? ` The item named ${item.carried.repos_named}; give all its repositories again.` : ''}`
            : null,
        running: runs
          .filter((r) => r.status === 'running' && r.entry === item.entry)
          .map((r) => ({ step: r.step, session: r.session_id, talk: wf.stages[r.stage]?.steps.find((x) => x.id === r.step)?.session?.talk === 'required' })),
        last_said: (sid) => this.lastSaid(sid),
      }),
      // ENG-18: how freely agents may run commands on this item
      commands: {
        mode: this.e.commandMode(item),
        modes: Object.fromEntries(Object.entries(wf.commands.modes).map(([k, m]) => [k, m.description])),
        allowed: item.commands.allowed ?? [],
      },
      // UI-13, UI-14: questions agents asked and what was passed on to them
      messages: this.messages(item, said, outside),
      // UI-19, UI-20: what to show at a glance, and the history in sentences
      repo: item.repo ? item.repo.replace(/\.git$/, '') : null,
      branch: item.branch,
      // UI-58: only when it works in the person's fork of somebody else's project
      forks: some(Object.values(item.forks ?? {}).map((f) => ({ original: f.original, fork: f.fork }))),
      // UI-54: only on items that have or had some
      artifacts: this.e.store.artifactCount(item.id),
      summary: summaryOf(runs, (r) => !!r.actor && wf.actors[r.actor]?.kind === 'agent'),
      // an agent reads the links of cloud agents in what they handed in
      ...this.reposAndLinks(item, outside ? runs.filter((r) => !outside.wrote(r.session_id)) : runs),
      activity: [
        ...activityOf(wf, this.e.store.events(item.id).map((ev) => (outside ? { ...ev, data: outside.event(ev.type, ev.data as Record<string, unknown>) } : ev)), (sid) => this.e.store.session(sid)?.name ?? sid),
        // UI-20: an agent that talks with the person, in its own words
        ...said.map((m, i) => ({ id: -1 - i, ts: m.ts, who: m.from, text: 'said', detail: m.text, tone: 'plain' as const, said: true })),
      ]
        .sort((a, b) => a.ts - b.ts)
        .slice(-200),
      description: typeof item.fields.description === 'string' ? item.fields.description : typeof item.fields.body === 'string' ? item.fields.body : null,
      acceptance: typeof item.fields.acceptance === 'string' ? item.fields.acceptance : null,
      // UI-29: an item a schedule started says so
      started_by: wf.sources[item.source]?.kind === 'schedule' ? item.source : null,
      // UI-31: only on items with an order
      waits_for: isWaiting(item) ? pendingOf(this.e.store, item) : undefined,
      runs_after: item.run_after.length ? afterOf(this.e.store, item) : undefined,
      waited_by: some(waitedBy(this.e.store, item.id)),
      // UI-53: only on items made from a ticket
      ticket: this.e.tickets.view(item) ?? undefined,
      // ENG-52: nobody has started it, so its order can still be set
      can_line_up: this.e.waitsForFirstPlace(item) || undefined,
      coordinator: { configured: !!this.e.global().coordinator, started: !!this.e.store.session(this.coordId(item.id)) },
      usage: this.usage(sessions),
      created_at: item.created_at,
      id: `WI-${item.id}`,
      key: item.key,
      title: item.title,
      route_title: route?.title ?? item.route,
      stage_title: stageTitle(wf, item.stage),
      stage_description: stage?.description ?? null,
      visit: this.e.store.visits(item.id, item.stage),
      max_visits: stage?.max_visits ?? 'unbounded',
      entered_at: this.e.store.trail(item.id).at(-1)?.ts ?? item.created_at,
      context: ctx,
      blocked_reason: item.blocked_reason,
      ask: item.ask,
      name: item.name,
      status: item.status,
      autonomy: item.autonomy,
      route: item.route,
      stage: item.stage,
      section: sec.section,
      section_since: sec.since,
      reason: sec.reason,
      rev: item.rev,
      carried: shownCarried(outside?.carried(item.carried) ?? item.carried),
      progress: this.e.progress(item),
      steps: runs.slice(-60).map((r) => ({
          // AGT-18: a cloud agent that needs you is not called running
          meaning: sessions.some((s) => s.id === r.session_id && s.cloud && s.glyph === 'needs_you') && r.ended_at === null ? `It waits for you; ${stageTitle(wf, r.stage)} goes on when it finishes.` : runMeaning(wf, item, outside?.trail(way, () => '…') ?? way, runs, r),
          id: r.id,
          stage: r.stage,
          stage_title: stageTitle(wf, r.stage),
          entry: r.entry,
          visit: r.visit,
          step: r.step,
          actor: r.actor,
          kind: wf.stages[r.stage]?.steps.find((x) => x.id === r.step)?.kind ?? null,
          attempt: r.attempt,
          status: r.status,
          outcome: r.outcome,
          error: r.error,
          outputs: shownOutputs(r.outputs),
          session: r.session_id,
          started_at: r.started_at,
          ended_at: r.ended_at,
        })),
      open,
      sessions,
      trail,
      fields: item.fields,
      labels: item.labels,
    };
  }

  /** UI-19, UI-27: the links the item's steps reported. With several repositories, also each one with its
   * pull request and whether that is merged; those links come first, in the order they merge. */
  private reposAndLinks(item: Item, runs: StepRun[]) {
    const links = linksOf(runs);
    if (!item.repos.length) return { links };
    const states = repoStates(runs);
    const repos = item.repos.map((r) => {
      const s = states[r.name] ?? {};
      const state: 'unchanged' | 'open' | 'merged' | null = s.unchanged ? 'unchanged' : !s.pull_request ? null : s.merged && s.merged === s.pushed ? 'merged' : 'open';
      return { name: r.name || checkoutNames([r.repo])[0], pull_request: s.pull_request ?? null, state };
    });
    const own = repos.flatMap((r) => (r.pull_request ? [{ url: r.pull_request, label: `${r.name} #${r.pull_request.split('/').at(-1)}` }] : []));
    return { repos, links: [...own, ...links.filter((l) => !own.some((o) => o.url === l.url))] };
  }

  /** UI-23, UI-52: what the item changed, whole and per repository, each with its pull request. */
  changesOf(item: Item, attempt: boolean, stat: boolean): { diff: string; repos: { name: string; diff: string; pull_request: string | null }[] } {
    const diff = this.e.diffOf(item, attempt, stat);
    if (item.repos.length) {
      const states = this.e.repoStates(item);
      return { diff, repos: this.e.diffsOf(item, attempt, stat).map((r) => ({ ...r, pull_request: states[r.name]?.pull_request ?? null })) };
    }
    if (!item.repo) return { diff, repos: [] };
    const name = checkoutNames([item.repo])[0];
    return { diff, repos: [{ name, diff, pull_request: this.e.lastOutput(item, 'pull_request') ?? pullRequestIn(linksOf(this.e.store.stepRuns(item.id)), name) }] };
  }

  /** ENG-16: the interview's form: what is missing, and the choices where there are only so many. */
  interviewFields(item: Item) {
    const wf = this.e.flow(item.version_id);
    return Object.entries(this.e.interviewMissing(item)).map(([id, what]) => {
      if (id === 'commands') return { id, what: 'How freely may agents run commands on this item?', options: Object.entries(wf.commands.modes).map(([k, m]) => ({ id: k, label: m.description })), free: false };
      if (id === 'repo') return { id, what, options: Object.keys(wf.repos).map((k) => ({ id: k, label: k })), free: true };
      return { id, what, options: [], free: true };
    });
  }

  /** UI-57: the last thing an agent said, from its conversation file; only Claude Code keeps one. */
  private lastSaid(sid: string): string | null {
    const s = this.e.store.session(sid);
    if (s?.adapter !== 'claude' || !s.agent_session || typeof s.flags.cwd !== 'string') return null;
    return saidOf(s.flags.cwd, s.agent_session)?.at(-1)?.text ?? null;
  }

  /** UI-17: what agents that talk with the person said to them, from the conversation file while it is
   * there, else from what was kept when the session ended. A conversation several sessions continued
   * counts once. */
  agentSaid(item: Item): { ts: number; from: string; session: string; text: string }[] {
    const seen = new Set<string>();
    const out: { ts: number; from: string; session: string; text: string }[] = [];
    for (const s of this.e.store.sessions(item.id)) {
      if (s.adapter !== 'claude' || s.flags.talk !== 'required') continue;
      const file = s.agent_session && typeof s.flags.cwd === 'string' ? saidOf(s.flags.cwd, s.agent_session) : null;
      for (const m of file ?? (s.flags.said as Said[] | undefined) ?? []) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        out.push({ ts: m.ts, from: s.name, session: s.id, text: m.text });
      }
    }
    return out;
  }

  /** UI-13, UI-14, UI-17: the item's conversation: agents' questions, what was passed on to them, what
   * the person typed (clean of what the terminal sent by itself, AGT-14) and what agents said back. */
  messages(item: Item, said = this.agentSaid(item), outside: Outside | null = null) {
    const out: { ts: number; kind: 'question' | 'relayed' | 'said'; from: string; to: string; text: string; session: string | null; open: boolean; answer: string | null }[] = [];
    for (const d of this.e.store.decisions(item.id))
      if (d.kind === 'question')
        out.push({ ts: d.created_at, kind: 'question', from: d.ref, to: 'coordinator', text: String((outside?.decision(d) ?? d).prompt ?? ''), session: (d.data.from as string | undefined) ?? null, open: d.status === 'open', answer: d.comment === null ? null : cleanTyped(d.comment) || null });
    for (const m of said) out.push({ ts: m.ts, kind: 'said', from: m.from, to: 'you', text: m.text, session: m.session, open: false, answer: null });
    for (const ev of this.e.store.events(item.id))
      if (ev.type === 'relayed') {
        const data = ev.data as Record<string, unknown>;
        const text = relayedText(data);
        if (!text) continue;
        out.push({ ts: ev.ts, kind: 'relayed', from: String(data.from), to: String(data.to), text, session: (data.session as string | undefined) ?? null, open: false, answer: null });
      }
      // what the person wrote with a decision (a rework note) belongs to the conversation too
      else if (ev.type === 'decided') {
        const data = ev.data as Record<string, unknown>;
        if (data.kind !== 'question' && typeof data.comment === 'string' && data.comment && data.choice !== 'superseded' && !isOwnPass(data.comment))
          out.push({ ts: ev.ts, kind: 'relayed', from: 'you', to: `${String(data.choice)} on ${String(data.ref)}`, text: data.comment, session: null, open: false, answer: null });
      }
    return out.sort((a, b) => a.ts - b.ts).slice(-80);
  }

  /** A session for the UI: state glyph, labels, live or not (UI-5). */
  sessionView(s: SessionRow) {
    const live = this.e.sessions.get(s.id);
    const cloud = this.e.cloud.of(s.id);
    const now = this.e.now();
    let state: 'working' | 'needs_you' | 'idle' | 'done' | 'asleep' | 'crashed' = 'done';
    if (s.state === 'hibernated') state = 'asleep';
    else if (s.state === 'crashed') state = 'crashed';
    else if (cloud && this.e.cloud.goesOn(s)) state = cloud.state === 'asks' || cloud.trouble ? 'needs_you' : 'working';
    else if (live) {
      const patterns = (s.flags.prompt_patterns as string[] | undefined) ?? [];
      if (atPrompt(live, patterns)) state = 'needs_you';
      else state = now - live.lastOutputAt < 3000 ? 'working' : 'idle';
    }
    return {
      id: s.id,
      role: s.role,
      name: s.name,
      state: s.state,
      glyph: state,
      live: !!live || (!!cloud && this.e.cloud.listens(cloud)),
      // UI-58: only for an agent in Claude's cloud
      cloud: this.e.cloud.view(s.id) ?? undefined,
      old_sessions: some(this.e.cloud.old(s)),
      adapter: s.adapter,
      actor: s.actor,
      permissions: (s.flags.permissions as string | undefined) ?? null,
      sandboxed: s.flags.sandbox === true,
      interactive: !!s.interactive,
      step_run: s.step_run,
      started_at: s.started_at,
      ended_at: s.ended_at,
      exit_code: s.exit_code,
      agent_session: s.agent_session,
      // AGT-11: live sessions are read from Claude's conversation file, ended ones from what was kept
      usage: (live && s.adapter === 'claude' && s.agent_session && typeof s.flags.cwd === 'string' ? usageOf(s.flags.cwd, s.agent_session) : null) ?? ((s.flags.usage as Usage | undefined) ?? null),
    };
  }

  /** AGT-11: what the item's agents used in all, counting a conversation that several steps continued once. */
  usage(sessions: { role: string; agent_session: string | null; usage: Usage | null; started_at: number; ended_at: number | null }[]) {
    const by = new Map<string, Usage>();
    for (const s of sessions) if (s.usage && s.agent_session) by.set(s.agent_session, s.usage);
    const sum = { output: 0, input: 0, cached: 0, turns: 0 };
    for (const u of by.values()) {
      sum.output += u.output;
      sum.input += u.input;
      sum.cached += u.cached;
      sum.turns += u.turns;
    }
    const now = this.e.now();
    const agent_ms = sessions.filter((s) => s.role === 'step' || s.role === 'helper').reduce((n, s) => n + Math.max(0, (s.ended_at ?? now) - s.started_at), 0);
    return { ...sum, agent_ms, known: by.size > 0 };
  }

  /** The item for an agent (AGT-19). */
  private forAgent(item: Item) {
    return this.describe(item, Outside.of(this.e, item));
  }

  async tool(sid: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    const row = this.e.store.session(sid);
    if (!row) throw new OpError(403, `unknown session '${sid}'`);
    const role = row.role === 'step' ? 'step' : row.role;
    if (!TOOLS_BY_ROLE[role]?.includes(name) && name !== 'tcb_can_edit') throw new OpError(403, `${role} sessions cannot use ${name}`);
    const e = this.e;
    switch (name) {
      case 'tcb_context': {
        const item = this.itemArg(row, undefined);
        if (row.role !== 'step') {
          // ENG-18: the coordinator leads the interview
          const interview =
            row.role === 'coordinator' && item.stage === INTERVIEW_STAGE && e.submitters.get(sid)
              ? { brief: e.interviewPrompt(item), missing: e.interviewMissing(item), output: { fields: e.outputSchema(INTERVIEW_STAGE, item) } }
              : undefined;
          return { item: this.forAgent(item), interview };
        }
        const run = e.store.stepRun(row.step_run as number);
        const stage = e.flow(item.version_id).stages[run?.stage ?? item.stage];
        const step = stage.steps.find((s) => s.id === run?.step);
        let mockField = (item.fields.mock as Record<string, unknown> | undefined)?.[step?.id ?? ''];
        // a list of results: one per run of the step on this item
        if (Array.isArray(mockField)) {
          const n = e.store.stepRuns(item.id).filter((r) => r.step === step?.id && r.status !== 'skipped' && r.id <= (run?.id ?? 0)).length;
          mockField = mockField[Math.min(Math.max(n, 1) - 1, mockField.length - 1)];
        }
        const outside = Outside.of(e, item);
        return {
          item: { ...e.itemView(item), fields: item.fields },
          stage: stage.id,
          visit: run?.visit,
          attempt: run?.attempt,
          step: step?.id,
          prompt: step ? e.agentPrompt(item, stage, step) : '',
          inputs: step ? e.inputs(item, step, outside) : {},
          carried: shownCarried(outside?.carried(item.carried) ?? item.carried),
          outputs: Object.fromEntries(Object.entries(step?.output ?? {}).map(([k, p]) => [k, e.outputSchema(p, item)])),
          outcomes: step?.outcomes ?? null,
          workspace: item.workspace,
          mock: e.mode === 'mock' || row.adapter === 'mock' ? mockField : undefined,
        };
      }
      case 'tcb_submit': {
        const h = e.submitters.get(sid);
        if (!h && row.role === 'coordinator') return { ok: false, message: 'nothing waits for a submission from the coordinator (only the interview does)' };
        if (!h) return { ok: false, message: 'this step is not waiting for a submission', retry_after_ms: 200 };
        try {
          return h({ outputs: args.outputs as Record<string, unknown>, outcome: args.outcome as string | undefined });
        } catch (err) {
          return { ok: false, message: `tcb could not check the submission: ${(err as Error).message}` };
        }
      }
      case 'tcb_item':
        return this.forAgent(this.itemArg(row, args.item));
      case 'tcb_message': {
        const item = row.item_id ? e.mustItem(row.item_id) : this.itemArg(row, args.item);
        const to = String(args.to ?? '');
        const target = this.resolveTarget(item, to);
        if (!target) throw new OpError(404, `no session '${to}' on WI-${item.id}`);
        const raw = String(args.text ?? '');
        const text = `[from ${row.name}] ${raw}`;
        const keys = args.keys === true;
        const cloud = e.cloud.of(target.id);
        if (keys && !e.sessions.get(target.id)) throw new OpError(409, `session ${target.id} is not running`);
        if (cloud && e.cloud.listens(cloud)) e.cloud.tell(cloud, raw);
        else if (e.sessions.get(target.id)) {
          if (keys) e.sessions.write(target.id, raw);
          else e.sessions.type(target.id, text);
        }
        else if (target.role === 'coordinator') {
          this.queue(target.id, text, true);
          await this.wake(target.id);
        } else if (target.role === 'step' && target.agent_session) {
          // a message to an ended child starts a read-only helper resuming it
          return this.spawnHelper(row, item, text, target.agent_session);
        } else throw new OpError(409, `session ${target.id} is not running`);
        // UI-13: what the coordinator passes on is recorded in the item's history and answers the
        // agent's open question; for talk: required it counts as the owner talking to the agent
        e.event(item.id, 'relayed', { from: row.name, to: target.name, session: target.id, text: raw, keys });
        if (row.role === 'coordinator') e.store.patchSession(target.id, { last_input_at: e.now() });
        if (!keys) for (const d of e.store.openDecisions(item.id)) if (d.kind === 'question' && d.data.from === target.id) e.store.closeDecision(d.id, 'answered', raw, e.now());
        e.changed(item.id);
        return { ok: true };
      }
      case 'tcb_ask': {
        const item = row.item_id ? e.mustItem(row.item_id) : this.itemArg(row, args.item);
        const q = String(args.question ?? '');
        if (row.role === 'step') {
          e.childQuestion(item, row, q);
          return { ok: true, message: 'asked; the answer will be typed into this session' };
        }
        await runOp(e, item.id, { action: 'ask', args: [q], reason: 'agent asks the owner', by: sid });
        return { ok: true };
      }
      case 'tcb_decide':
        return this.decideFor(row, args);
      case 'tcb_op':
        return this.agentOp(row, args, false);
      case 'tcb_propose':
        return this.agentOp(row, args, true);
      case 'tcb_spawn': {
        const item = this.itemArg(row, undefined);
        return this.spawnHelper(row, item, String(args.prompt ?? ''), null);
      }
      case 'tcb_can_edit':
        return this.refusing(row, this.canEdit(row, args));
    }
    throw new OpError(400, `unknown tool ${name}`);
  }

  private resolveTarget(item: Item, to: string): SessionRow | undefined {
    const sessions = this.e.store.sessions(item.id);
    if (to === 'coordinator') return sessions.find((s) => s.role === 'coordinator');
    return sessions.find((s) => s.id === to) ?? sessions.filter((s) => s.role === 'step' && (s.name === to || s.name.startsWith(`${to}/`))).at(-1);
  }

  private async spawnHelper(row: SessionRow, item: Item, prompt: string, resume: string | null) {
    const host = this.e.global().coordinator;
    if (!host) throw new OpError(409, 'no coordinator is configured, so no helpers');
    const live = this.e.store.sessions(item.id).filter((s) => s.role === 'helper' && this.e.sessions.get(s.id));
    if (live.length >= MAX_HELPERS) throw new OpError(409, `at most ${MAX_HELPERS} helpers per item`);
    const n = this.e.store.sessions(item.id).filter((s) => s.role === 'helper').length + 1;
    const sid = `wi${item.id}-helper-${n}`;
    const { adapter, launch, personal_setup, sandbox } = this.hostLaunch('helper', host, item, sid, resume, prompt);
    this.e.spawnSession(
      { id: sid, item_id: item.id, role: 'helper', name: `helper-${n}`, step_run: null, actor: host.actor, adapter, state: 'running', agent_session: launch.agentSession, interactive: 1, flags: { permissions: 'read_only', personal_setup, sandbox, by: row.id } },
      launch.argv,
      item.workspace ?? this.e.home,
      launch.env,
    );
    return { ok: true, session: sid };
  }

  /** ENG-40: notes that a command was refused, never which: a command line may hold secrets. */
  private refusing<T extends { allow: boolean; command?: boolean }>(row: SessionRow, r: T): Omit<T, 'command'> {
    const { command, ...answer } = r;
    if (!r.allow && command && row.item_id !== null) this.e.event(row.item_id, 'refused', { by: row.name });
    return answer;
  }

  /** Writer lock (AGT-6), remote-command deny (SAF-3) and the command mode (ENG-18, ENG-20), asked by
   * the PreToolUse hook. `decision: 'allow'` tells Claude Code to run a command without its own prompt. */
  canEdit(row: SessionRow, args: Record<string, unknown>): { allow: boolean; reason?: string; decision?: 'allow' | 'ask'; command?: boolean } {
    const tool = String(args.tool ?? '');
    const command = String(args.command ?? '');
    if (tool === 'Bash' && command) {
      const push = row.flags.push === true;
      const network = row.flags.network === true;
      const deny = [...remoteDenied(push, network), ...this.e.global().security.agent_disallowed_commands];
      const words = command.split(/[;&|()\s]+/).filter(Boolean);
      const bad = words.find((w) => deny.includes(w.split('/').pop() as string));
      if (bad) return { allow: false, command: true, reason: `tcb: '${bad}' is not allowed for agents` };
      if (!network && /\bgit\s+clone\b/.test(command)) return { allow: false, command: true, reason: 'tcb: this agent may not clone (give its actor network: true to allow it)' };
      if (!push && /\bgit\s+push\b/.test(command)) return { allow: false, command: true, reason: 'tcb: this agent may not push (give its actor push: true to allow it)' };
      if (!push && !network && /\bgit\s+(fetch|pull)\b/.test(command))
        return { allow: false, command: true, reason: 'tcb: this agent may not fetch or pull (give its actor push: true or network: true to allow it)' };
      return this.commandCheck(row, command);
    }
    const editing = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(tool);
    if (!editing) return { allow: true };
    if (row.role === 'helper' || row.flags.permissions === 'read_only' || row.flags.permissions === 'review') return { allow: false, reason: 'tcb: this session is read-only' };
    if (row.role === 'coordinator') {
      const host = this.e.global().coordinator;
      if (host?.edits === 'never') return { allow: false, reason: 'tcb: the coordinator does not edit (edits: never)' };
      const writer = this.e.store.sessions(row.item_id).find((s) => s.role === 'step' && this.e.sessions.get(s.id) && s.flags.permissions !== 'read_only' && s.flags.permissions !== 'review');
      if (writer) return { allow: false, reason: `tcb: ${writer.name} is writing; wait until it finishes` };
    }
    return { allow: true };
  }

  /** ENG-18, ENG-20: run the command, or refuse it with how to ask the owner once. */
  private commandCheck(row: SessionRow, command: string): { allow: boolean; reason?: string; decision?: 'allow' | 'ask'; command?: boolean } {
    const item = row.item_id !== null ? this.e.store.item(row.item_id) : undefined;
    if (!item) return { allow: true };
    const perms = row.flags.permissions;
    const readOnly = row.role === 'helper' || perms === 'read_only' || perms === 'review';
    const part = needsPerson(command, this.e.commandPolicy(item, readOnly, row.actor));
    if (!part) return { allow: true, decision: 'allow' };
    // in Claude's auto mode (AGT-2), auto mode's own check decides the rest
    if (perms === 'auto' || perms === 'review') return { allow: true };
    // a flow without command modes keeps Claude Code's own prompt for everything else
    if (!this.e.hasCommandModes(item)) return { allow: true, decision: 'ask' };
    const mode = this.e.commandMode(item) ?? 'none';
    const how =
      row.role === 'coordinator'
        ? 'Ask the owner in your terminal; if they agree, run tcb_op allow_command with the command prefix and their words as owner_quote, then run it again.'
        : 'Ask the owner once with tcb_ask (the command and why you need it), keep working on anything that does not depend on it, and run it again when the answer says it is allowed.';
    return { allow: false, command: true, reason: `tcb: '${part.slice(0, 120)}' needs the owner's OK on WI-${item.id} (command mode: ${mode}). ${how}` };
  }

  private countOwnAction(row: SessionRow, item: number | null, action: string, own: boolean) {
    const host = this.e.global().coordinator;
    if (own && host) {
      if (!host.own_initiative) throw new OpError(403, 'own_initiative is off for this agent');
      const n = this.e.store.agentActionsSince(row.id, this.e.now() - 3_600_000);
      if (n >= host.max_own_actions_per_hour) throw new OpError(429, `at most ${host.max_own_actions_per_hour} own actions per hour`);
    }
    this.e.store.addAgentAction(row.id, item, action, this.e.now());
  }

  /** UI-11, UI-12: the coordinator settles what waits on the owner, with the owner's words (AGT-8). */
  decideFor(row: SessionRow, args: Record<string, unknown>) {
    const item = this.itemArg(row, undefined);
    const choice = String(args.choice ?? '');
    const quote = String(args.owner_quote ?? '').trim();
    if (!this.quoted(row, quote)) throw new OpError(403, "owner_quote must be the owner's own recent words in your terminal asking for this; ask the owner first");
    const open = this.e.store.openDecisions(item.id).filter((d) => d.kind !== 'question' && (d.kind !== 'wait' || d.choices.length));
    const d = args.decision !== undefined ? open.find((x) => x.id === Number(args.decision)) : open.find((x) => x.choices.includes(choice));
    if (!d) throw new OpError(409, `WI-${item.id} has no open decision taking '${choice}' (open: ${open.map((x) => `${x.id} ${x.kind} ${x.ref} [${x.choices.join('|')}]`).join(', ') || 'none'})`);
    try {
      this.e.decide(d.id, choice, (args.comment as string | undefined) ?? null);
    } catch (err) {
      throw new OpError(400, (err as Error).message);
    }
    this.e.event(item.id, 'relayed', { from: row.name, to: d.ref, text: `the owner said "${quote}": ${choice}${args.comment ? ` (${String(args.comment)})` : ''}`, decision: d.id });
    return { ok: true, item: this.forAgent(this.e.mustItem(item.id)) };
  }

  /** True when the quote is part of a line the owner typed in this session in the last hour (AGT-8). */
  private quoted(row: SessionRow, quote: string): boolean {
    if (row.adapter === 'shell' || quote.length < 2) return false;
    const q = quote.toLowerCase();
    return this.e.store.ownerPrompts(row.id, this.e.now() - 3_600_000).some((p) => cleanTyped(p).toLowerCase().includes(q));
  }

  /** The owner's-word rule (AGT-8). */
  async agentOp(row: SessionRow, args: Record<string, unknown>, propose: boolean): Promise<unknown> {
    const item = this.itemArg(row, args.item);
    const action = String(args.action) as OpAction;
    const opArgs = ((args.args as unknown[]) ?? []).map(String);
    const opts = (args.opts as Record<string, string>) ?? {};
    const reason = String(args.reason ?? '');
    const harmless = (() => {
      if (!OWN_INITIATIVE.includes(action)) return false;
      if (action === 'rerun') return this.e.store.lastStepRun(item.id, opArgs[0] ?? '', item.stage)?.status === 'failed';
      if (action === 'set_autonomy') {
        const wf = this.e.flow(item.version_id);
        const lv = wf.autonomy.levels;
        // ENG-29: version 3 levels may be listed in any order: a level that asks at least as much is harmless
        // a task held on a level the flow does not have waits for the person's pick, never the coordinator's
        if (wf.version === 3) return lv.includes(opArgs[0]) && (item.autonomy === '' || lv.includes(item.autonomy)) && stepsNoLongerAsked(wf, item, opArgs[0]).length === 0;
        return lv.indexOf(opArgs[0]) >= 0 && lv.indexOf(opArgs[0]) < lv.indexOf(item.autonomy);
      }
      return true;
    })();
    const quoted = this.quoted(row, String(args.owner_quote ?? '').trim());
    if (!propose && (harmless || quoted)) {
      this.countOwnAction(row, item.id, action, harmless && !quoted);
      const res = await runOp(this.e, item.id, { action, args: opArgs, opts, reason, by: row.id });
      return { ok: true, item: this.forAgent(res) };
    }
    const d = this.e.store.addDecision({
      item_id: item.id,
      kind: 'proposal',
      stage: item.stage,
      visit: null,
      entry: item.entry,
      ref: `${action} ${opArgs.join(' ')}`.trim(),
      prompt: `${row.name} proposes: ${action} ${opArgs.join(' ')} — ${reason}`,
      choices: ['confirm', 'dismiss'],
      data: { action, args: opArgs, opts, reason, by: row.id },
      created_at: this.e.now(),
      due_at: null,
    });
    this.e.changed(item.id);
    return { ok: true, proposed: d.id, message: propose ? 'proposed to the owner' : 'this needs the owner: no recent owner prompt asks for it, so it became a proposal' };
  }

  private async executeProposal(decisionId: number) {
    const d = this.e.store.decision(decisionId) as Decision;
    try {
      await runOp(this.e, d.item_id, { action: d.data.action as OpAction, args: d.data.args as string[], opts: d.data.opts as Record<string, string>, reason: `${String(d.data.reason)} (confirmed by the owner)`, by: `owner via ${String(d.data.by)}` });
    } catch (err) {
      this.e.event(d.item_id, 'proposal_failed', { decision: d.id, error: (err as Error).message });
    }
  }
}

const some = <T>(list: T[]): T[] | undefined => (list.length ? list : undefined);

export function parseItemId(s: string): number {
  const m = /^(?:WI-|wi)?(\d+)$/i.exec(s.trim());
  if (!m) throw new OpError(400, `'${s}' is not an item id like WI-3`);
  return Number(m[1]);
}

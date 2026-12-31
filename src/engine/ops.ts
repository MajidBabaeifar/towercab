// Operator actions (ENG-15) and sections (ENG-14).

import { INTERVIEW_STAGE } from '../config/load.ts';
import type { Workflow } from '../config/types.ts';
import { joinAnd } from '../config/v3.ts';
import type { Live } from '../sessions.ts';
import { FINAL, type Item } from '../store.ts';
import { span } from '../util/span.ts';
import { coordinatorId, type Engine } from './engine.ts';
import { entryContext } from './explain.ts';
import { outsideLine, type Outside } from './outside.ts';
import { afterOf, circle, isWaiting, parseAfter, pendingOf, waitReason } from './order.ts';

/** ENG-33: actions on running work, refused while the item has not started. */
const NEEDS_START: string[] = ['goto', 'rerun', 'start', 'force', 'reroute', 'stop', 'ask'];

export const OP_ACTIONS = [
  'resume',
  'goto',
  'rerun',
  'start',
  'force',
  'set_autonomy',
  'reroute',
  'cancel',
  'stop',
  'note',
  'ask',
  'ask_clear',
  'name',
  'escalate',
  'standing_order',
  'standing_order_clear',
  'upgrade',
  'reopen',
  'command_mode',
  'allow_command',
  'set_repo',
  'run_after',
  'start_now',
  'update_ticket',
] as const;
export type OpAction = (typeof OP_ACTIONS)[number];

/** ENG-29: the steps of the item's flow before which `level` would no longer ask, compared with the
 * item's level now. An item without a level is asked before every step; one whose level the flow
 * does not have may take any. Empty: `level` asks at least as much. */
export function stepsNoLongerAsked(wf: Workflow, item: Item, level: string): string[] {
  const route = wf.workflows.find((w) => w.id === item.route)?.stages ?? [];
  const known = wf.autonomy.defs[item.autonomy];
  const asked = item.autonomy === '' ? route : known ? (known.ask_before ?? []) : [];
  const next = new Set(wf.autonomy.defs[level]?.ask_before ?? []);
  return asked.filter((s) => !next.has(s) && route.includes(s));
}

export interface OpRequest {
  action: OpAction;
  args?: string[];
  opts?: Record<string, string>;
  reason: string;
  rev?: number;
  by?: string;
}

export class OpError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

export async function runOp(e: Engine, id: number, req: OpRequest): Promise<Item> {
  const item = e.store.item(id);
  if (!item) throw new OpError(404, `no item WI-${id}`);
  if (!OP_ACTIONS.includes(req.action)) throw new OpError(400, `unknown action '${req.action}' (actions: ${OP_ACTIONS.join(', ')})`);
  if (!req.reason?.trim()) throw new OpError(400, 'every action needs a reason');
  if (req.rev !== undefined && req.rev !== item.rev) throw new OpError(409, `WI-${id} changed (revision ${item.rev}, you had ${req.rev}); look again`);
  if (FINAL.includes(item.status) && !['note', 'name', 'reopen', 'update_ticket'].includes(req.action)) throw new OpError(409, `WI-${id} is ${item.status}; only note, name, reopen and update_ticket are accepted`);
  if (isWaiting(item) && NEEDS_START.includes(req.action))
    throw new OpError(409, `WI-${id} has not started yet: it ${waitReason(pendingOf(e.store, item))}. Start it now (start_now) or change what it runs after (run_after) first.`);
  const args = req.args ?? [];
  const opts = req.opts ?? {};
  const now = () => e.now();
  const log = (data: Record<string, unknown> = {}) => e.event(id, 'op', { action: req.action, args, reason: req.reason, by: req.by ?? 'owner', ...data });
  const wf = e.flow(item.version_id);
  const need = (n: number, usage: string) => {
    if (args.length < n) throw new OpError(400, `usage: ${req.action} ${usage}`);
  };

  const setLevel = (lv: string) =>
    e.store.tx(() => {
      e.store.patchItem(id, { autonomy: lv }, now());
      if (lv !== item.autonomy) e.tickets.note(id, 'level_changed', req.reason);
      log({ from: item.autonomy, to: lv });
    });

  switch (req.action) {
    case 'note':
      log({ note: args.join(' ') || req.reason });
      break;
    case 'name':
      need(1, '<name>');
      e.store.patchItem(id, { name: args.join(' ') }, now());
      log();
      break;
    case 'ask':
      need(1, '<question>');
      e.store.patchItem(id, { ask: args.join(' ') }, now());
      log();
      break;
    case 'ask_clear':
      e.store.patchItem(id, { ask: null }, now());
      log();
      break;
    case 'escalate':
      e.store.patchItem(id, { escalate: 1 }, now());
      log();
      break;
    case 'standing_order': {
      need(2, '<stage> <choice> [--if verdict_pass|always] [--for all]');
      const [stage, choice] = args;
      if (!wf.stages[stage]) throw new OpError(400, `unknown stage '${stage}'`);
      const ap = wf.stages[stage].gate.find((g) => g.kind === 'approval');
      if (!ap || ap.kind !== 'approval') throw new OpError(400, `stage ${stage} has no approval`);
      if (!ap.choices.includes(choice)) throw new OpError(400, `'${choice}' is not one of ${ap.choices.join(', ')}`);
      const cond = (opts.if ?? 'verdict_pass') as 'verdict_pass' | 'always';
      if (!['verdict_pass', 'always'].includes(cond)) throw new OpError(400, '--if is verdict_pass or always');
      if (opts.for !== undefined && opts.for !== 'all') throw new OpError(400, '--for takes only all');
      // ENG-17: remembered for every item, not only this one
      if (opts.for === 'all') e.store.remember(stage, choice, cond, now());
      else e.store.patchItem(id, { standing_orders: { ...item.standing_orders, [stage]: { choice, if: cond } } }, now());
      log();
      break;
    }
    case 'standing_order_clear': {
      if (opts.for === 'all') {
        e.store.forget(args[0]);
        log();
        break;
      }
      const orders = { ...item.standing_orders };
      if (args[0]) delete orders[args[0]];
      e.store.patchItem(id, { standing_orders: args[0] ? orders : {} }, now());
      log();
      break;
    }
    case 'set_autonomy': {
      need(1, '<level>');
      const lv = args[0];
      const levels = wf.autonomy.levels;
      if (!levels.includes(lv)) throw new OpError(400, `unknown level '${lv}' (${levels.join(', ')})`);
      if (wf.version === 3) {
        // ENG-29: once work has started, only to a level that asks at least as much; an item without a
        // level is asked before every step of its flow, and one with an unknown level may take any
        // Towercab's own stages (the interview, "Your call") are not work on the task
        const started = e.store.stepRuns(id).some((r) => r.status !== 'skipped' && !r.stage.startsWith('@'));
        const lost = stepsNoLongerAsked(wf, item, lv);
        if (started && lost.length)
          throw new OpError(409, `Work on WI-${id} has started, so its level can only change to one that asks you at least as much. '${lv}' does not ask before ${joinAnd(lost)}.`);
        setLevel(lv);
        // a task waiting for its level to be picked takes this one
        for (const d of e.store.openDecisions(id)) if (d.kind === 'person' && d.ref.startsWith('level:') && d.choices.includes(lv)) e.decide(d.id, lv, 'level changed');
        break;
      }
      if (!item.waits && levels.indexOf(lv) > levels.indexOf(item.autonomy) && e.global().autonomy.raise_after_start === 'refuse')
        throw new OpError(409, 'raising autonomy after start is refused by autonomy.raise_after_start');
      setLevel(lv);
      break;
    }
    case 'resume': {
      if (item.status !== 'blocked') throw new OpError(409, `WI-${id} is not blocked`);
      await e.restartItem(id, () => {
        e.store.patchItem(id, { status: 'active', blocked_reason: null }, now());
        log();
      });
      break;
    }
    case 'goto': {
      need(1, '<stage> [--carry n=ref]');
      const to = args[0];
      if (!wf.stages[to] && !['done', 'dropped', '@start'].includes(to)) throw new OpError(400, `unknown stage '${to}'`);
      const carry: Record<string, string> = {};
      for (const c of (opts.carry ?? '').split(',').filter(Boolean)) {
        const [k, ref] = c.split('=');
        carry[k] = ref;
      }
      await e.restartItem(id, () => {
        e.store.patchItem(id, { status: 'active', blocked_reason: null }, now());
        e.follow(e.mustItem(id), { to, carry }, `goto ${to}: ${req.reason}`);
        log();
      });
      break;
    }
    case 'reopen': {
      // a finished item goes back to work, for example when it was closed as done by mistake
      if (!FINAL.includes(item.status)) throw new OpError(409, `WI-${id} is ${item.status}, not finished`);
      const to = args[0] ?? item.stage;
      if (!wf.stages[to]) throw new OpError(400, `unknown stage '${to}'`);
      if (item.waits && !args[0]) {
        // ENG-33: cancelled before it started: it waits again, or starts when its order is through
        e.store.tx(() => {
          e.store.patchItem(id, { status: 'active', blocked_reason: null }, now());
          e.tickets.note(id, 'reopened', req.reason);
          log();
        });
        e.releaseWaiting();
        break;
      }
      e.store.tx(() => {
        e.store.patchItem(id, { status: 'active', blocked_reason: null, waits: 0 }, now());
        e.tickets.note(id, 'reopened', req.reason);
        e.enterStage(e.mustItem(id), to, `reopen: ${req.reason}`);
        e.tickets.note(id, 'started', 'Work on it goes on.');
        log();
      });
      e.startDriver(id);
      e.changed(id);
      break;
    }
    case 'upgrade': {
      // move the item to the latest flow version, so a flow fix reaches items already under way
      const latest = e.latest?.id;
      if (!latest || latest === item.version_id) throw new OpError(409, 'the item is already on the latest flow version');
      const nwf = e.flow(latest);
      if (!nwf.workflows.some((w) => w.id === item.route) || !nwf.stages[item.stage])
        throw new OpError(409, `the latest flow has no ${item.route}/${item.stage}: use reroute or goto`);
      await e.restartItem(id, () => {
        e.store.patchItem(id, { version_id: latest, status: 'active', blocked_reason: null }, now());
        log();
      });
      break;
    }
    case 'reroute': {
      need(1, '<workflow> [--to stage]');
      const route = wf.workflows.find((w) => w.id === args[0]);
      if (!route) throw new OpError(400, `unknown workflow '${args[0]}'`);
      const to = opts.to ?? route.stages[0];
      if (!route.stages.includes(to)) throw new OpError(400, `stage '${to}' is not on workflow ${route.id}`);
      await e.restartItem(id, () => {
        e.store.patchItem(id, { route: route.id, status: 'active', blocked_reason: null }, now());
        e.enterStage(e.mustItem(id), to, `reroute ${route.id}: ${req.reason}`);
        log();
      });
      break;
    }
    case 'rerun':
    case 'start': {
      need(1, '<step>');
      const stage = wf.stages[item.stage];
      const idx = stage.steps.findIndex((s) => s.id === args[0]);
      if (idx < 0) throw new OpError(400, `step '${args[0]}' is not in stage ${item.stage}`);
      if (req.action === 'start') {
        const last = e.store.lastStepRun(id, args[0], item.stage);
        if (last && !['cancelled', 'skipped'].includes(last.status)) throw new OpError(409, `step ${args[0]} is ${last.status}; start runs only a cancelled or skipped step`);
      }
      await e.restartItem(id, () => {
        // a new attempt from this step
        const last = e.store.lastStepRun(id, args[0], item.stage);
        if (last?.status === 'passed') e.store.patchStepRun(last.id, { status: 'cancelled' });
        e.cloud.restarted(item, args[0]);
        e.store.patchItem(id, { status: 'active', blocked_reason: null, step_idx: idx }, now());
        log();
      });
      break;
    }
    case 'force': {
      need(1, '<outcome>');
      const outcome = args[0];
      const open = e.store.openDecisions(id).find((d) => ['approval', 'person', 'wait', 'held', 'complete'].includes(d.kind));
      // WF-20: a version 3 approval comes before its step: pass approves it, fail sends the work back,
      // and nothing else skips the step
      if (open?.kind === 'approval' && wf.version === 3) {
        const choice = ['pass', 'approve'].includes(outcome) ? 'approve' : ['fail', 'send_back'].includes(outcome) ? 'send_back' : null;
        if (!choice) throw new OpError(400, `WI-${id} waits for approval before "${open.ref}": force pass approves it and force fail sends the work back. To skip the step, use goto.`);
        if (!open.choices.includes(choice)) throw new OpError(409, `WI-${id} cannot be approved as it is: ${open.prompt ?? ''}`);
        e.decide(open.id, choice, choice === 'send_back' ? req.reason : `forced: ${req.reason}`);
        log({ forced: outcome });
        break;
      }
      if (open) {
        const choice = open.choices.includes(outcome) ? outcome : undefined;
        if (open.kind === 'approval' && !choice) {
          // an outcome rather than a choice: settle the approval with it directly
          await e.restartItem(id, () => {
            e.transition(e.mustItem(id), outcome);
            log({ forced: outcome });
          });
          break;
        }
        e.decide(open.id, choice ?? outcome, `forced: ${req.reason}`);
        log({ forced: outcome });
        break;
      }
      await e.restartItem(id, () => {
        e.store.patchItem(id, { status: 'active', blocked_reason: null }, now());
        e.transition(e.mustItem(id), outcome);
        log({ forced: outcome });
      });
      break;
    }
    case 'set_repo': {
      // WF-27: the repository of a task that has not started work in one yet
      need(1, '<repository>');
      // REPO-7: several repositories, as separate arguments or with commas between them
      const chosen = e.repoList(wf, args.length > 1 ? args : args[0].trim());
      const repo = args.join(', ').trim();
      if (item.workspace) throw new OpError(409, `WI-${id} already works in its repository, so it cannot change now; cancel it and create a new item instead`);
      await e.restartItem(id, () => {
        e.store.patchItem(id, { ...chosen, ...(wf.version === 3 || chosen.repos.length ? {} : { base_branch: item.base_branch }), ...(item.status === 'blocked' ? { status: 'active' as const, blocked_reason: null } : {}) }, now());
        log({ repo });
        // a task stopped at the form goes on: to the form again only if something else is missing
        const it = e.mustItem(id);
        if (it.stage === INTERVIEW_STAGE) {
          e.store.resetVisits(id, [INTERVIEW_STAGE]);
          e.enterStage(it, Object.keys(e.interviewMissing(it)).length ? INTERVIEW_STAGE : e.line(it)[0], 'repository set');
        }
      });
      break;
    }
    case 'run_after': {
      // ENG-34: the whole list; without any item nothing is left to wait for, so it starts
      // ENG-52: nor has one that only waits for its first place
      const inLine = !isWaiting(item) && e.waitsForFirstPlace(item);
      if (!isWaiting(item) && !inLine) throw new OpError(409, `WI-${id} has started, so what it runs after cannot change any more`);
      let run_after: Item['run_after'];
      try {
        run_after = parseAfter(e.store, args, Object.keys(e.global().sources), item);
      } catch (err) {
        throw new OpError(400, (err as Error).message);
      }
      const loop = circle(e.store, item, run_after);
      if (loop) throw new OpError(409, loop);
      const names = afterOf(e.store, { source: item.source, run_after }).map((v) => (v.id.startsWith('WI-') || !v.title ? v.id : `'${v.title}'`));
      const changed = () => {
        e.tickets.note(id, 'order_changed', req.reason);
        log({ names });
      };
      if (inLine && pendingOf(e.store, { source: item.source, run_after }).length) {
        await e.lineUp(id, run_after, changed);
        break;
      }
      e.store.tx(() => {
        e.store.patchItem(id, { run_after }, now());
        changed();
      });
      e.releaseWaiting();
      break;
    }
    case 'start_now': {
      if (!isWaiting(item)) throw new OpError(409, `WI-${id} has started already`);
      e.store.tx(() => {
        // WF-40: its ticket keeps the order
        e.tickets.keepOrder(item);
        // it runs after what is finished; the rest it no longer waits for
        e.store.patchItem(id, { run_after: item.run_after.filter((a) => !pendingOf(e.store, { source: item.source, run_after: [a] }).length) }, now());
        log();
      });
      e.begin(id, `start now: ${req.reason}`);
      break;
    }
    case 'update_ticket':
      // ENG-45: only the person says to try again
      e.tickets.again(item);
      log();
      break;
    case 'cancel': {
      await e.restartItem(id, () => {
        e.finish(id, 'cancelled', req.reason);
        log();
      });
      break;
    }
    case 'command_mode': {
      // ENG-18: change how freely the item's agents may run commands
      need(1, '<mode>');
      const modes = Object.keys(wf.commands.modes);
      if (!wf.commands.modes[args[0]]) throw new OpError(400, `unknown command mode '${args[0]}' (modes: ${modes.join(', ') || 'none in this flow'})`);
      e.store.patchItem(id, { commands: { ...item.commands, mode: args[0] } }, now());
      log();
      break;
    }
    case 'allow_command': {
      // ENG-20: the owner allows a command (by prefix) for every agent of this item
      need(1, '<command prefix>');
      const prefix = args.join(' ').trim();
      e.store.patchItem(id, { commands: { ...item.commands, allowed: [...new Set([...(item.commands.allowed ?? []), prefix])] } }, now());
      log();
      break;
    }
    case 'stop': {
      need(1, '<session>');
      const s = e.store.session(args[0]);
      if (!s || s.item_id !== id) throw new OpError(400, `no session ${args[0]} on WI-${id}`);
      await e.sessions.stop(s.id, e.clock.ms(e.global().defaults.cancel_grace));
      log();
      break;
    }
  }
  e.changed(id);
  return e.mustItem(id);
}

export interface UpgradeRow {
  item: string;
  result: 'upgraded' | 'latest' | 'refused';
  detail: string;
}

/** `upgrade` for every active item at once (CLI-12): one row per item, and a refusal never stops the rest. */
export async function upgradeAll(e: Engine, reason: string, by = 'owner'): Promise<UpgradeRow[]> {
  if (!reason?.trim()) throw new OpError(400, 'every action needs a reason');
  const rows: UpgradeRow[] = [];
  for (const item of e.store.items().filter((i) => i.status === 'active')) {
    const key = `WI-${item.id}`;
    if (item.version_id === e.latest?.id) {
      rows.push({ item: key, result: 'latest', detail: 'already on the latest flow version' });
      continue;
    }
    try {
      const it = await runOp(e, item.id, { action: 'upgrade', reason, by });
      rows.push({ item: key, result: 'upgraded', detail: `upgraded to flow version ${it.version_id} · ${it.stage}` });
    } catch (err) {
      rows.push({ item: key, result: 'refused', detail: `not upgraded: ${(err as Error).message}` });
    }
  }
  return rows;
}

/** ENG-24: how long a talking agent's terminal is still before it counts as your turn (real time). */
export const TALK_QUIET_MS = 5000;

/** How the reason of a quiet agent reads after its name (UI-57 finds it by these words). */
export const GONE_QUIET = 'has gone quiet';

export type Section = 'your_move' | 'agent_working' | 'waiting' | 'done';
export const SECTION_TITLES: Record<Section, string> = {
  your_move: 'Needs you',
  agent_working: 'Working',
  waiting: 'Waiting',
  done: 'Done',
};

/** One section per item, with a short reason (ENG-14). With `only`, a session, reasons that are about
 * another session are left out: whether this agent waits for the person (ENG-51). */
export function sectionOf(e: Engine, item: Item, coordinatorDown = false, only?: string, outside?: Outside | null): { section: Section; reason: string } {
  if (FINAL.includes(item.status)) return { section: 'done', reason: item.status };
  if (isWaiting(item)) return { section: 'waiting', reason: waitReason(pendingOf(e.store, item)) };
  // ENG-47: before anything else that waits, because the answer may end the item
  // (its agents go on meanwhile, so none of them waits for that answer)
  if (!only && e.store.openDecisions(item.id).some((d) => d.kind === 'ticket')) return { section: 'your_move', reason: 'its ticket was closed' };
  if (item.status === 'blocked') return { section: 'your_move', reason: `blocked: ${item.blocked_reason ?? ''}` };
  const open = e.store.openDecisions(item.id);
  const pick = (k: string) => open.find((d) => d.kind === k);
  const approval = pick('approval');
  if (approval) return { section: 'your_move', reason: `waits for your approval (${approval.ref})` };
  const person = pick('person');
  if (person?.ref.startsWith('closed:')) return { section: 'your_move', reason: 'the maintainers closed its pull request' };
  if (person) return { section: 'your_move', reason: decisionWhy(e, item, outside) };
  const proposal = pick('proposal');
  if (proposal) return { section: 'your_move', reason: `confirm: ${String(proposal.prompt ?? proposal.ref).slice(0, 60)}` };
  const held = pick('held') ?? pick('complete');
  if (held) return { section: 'your_move', reason: held.kind === 'held' ? `agent finished while you typed (${held.ref})` : `click Done for ${held.ref}` };
  const question = open.find((d) => d.kind === 'question' && d.data.relayed && (!only || d.data.from === only));
  if (question) return { section: 'your_move', reason: `agent asks: ${outside?.wrote(question.data.from) ? outsideLine(String(question.prompt), 60) : String(question.prompt).slice(0, 60)}` };
  if (item.ask) return { section: 'your_move', reason: `asks: ${item.ask.slice(0, 60)}` };
  const cloud = pick('cloud');
  if (cloud && !only) return { section: 'your_move', reason: String(cloud.data.reason) };
  const runs = e.store.activeStepRuns(item.id).filter((r) => !only || r.session_id === only);
  const wf = e.flow(item.version_id);
  let command: string | null = null;
  for (const r of runs) {
    const s = r.session_id ? e.store.session(r.session_id) : undefined;
    const live = r.session_id ? e.sessions.get(r.session_id) : undefined;
    const step = wf.stages[r.stage]?.steps.find((x) => x.id === r.step);
    // ENG-18: the coordinator leads the interview in its own terminal
    if (r.stage === INTERVIEW_STAGE && (s?.role === 'coordinator' || r.session_id === coordinatorId(item.id)))
      return { section: 'your_move', reason: s && e.sessions.get(s.id) ? 'the coordinator interviews you before work starts' : 'a few details are needed before work starts' };
    const far = r.session_id ? e.cloud.of(r.session_id) : undefined;
    if (far && r.status === 'running') command ??= e.cloud.reason(far);
    const patterns = (s?.flags.prompt_patterns as string[] | undefined) ?? [];
    if (live && atPrompt(live, patterns)) return { section: 'your_move', reason: withAsk(`${r.step} waits for a permission`, live.screen()) };
    // ENG-24: before your first word, and again each time the agent has stopped writing
    if (step?.session?.talk === 'required' && r.status === 'running' && (!s?.last_input_at || (live && Date.now() - live.lastOutputAt > TALK_QUIET_MS)))
      return { section: 'your_move', reason: `talk to ${r.step}: ${s?.last_input_at ? 'it waits for your reply in its terminal' : 'it wants to go through this with you'}` };
    const idle = e.clock.ms(step?.idle_timeout ?? e.global().defaults.idle_timeout);
    if (live && r.status === 'running' && step?.kind === 'agent' && e.now() - live.lastOutputAt > idle) {
      // AGT-16: it may only wait for a command; one that hangs does not count
      const busy = e.busy.of(live, s?.adapter ?? null);
      const ago = busy && span(e.now() - busy.since);
      if (!busy || busy.silent) return { section: 'your_move', reason: `${r.step} ${GONE_QUIET}${busy ? `: a command it started ${ago} ago writes nothing` : ''}` };
      command ??= `${r.step} waits for a command it started ${ago} ago`;
    }
  }
  if (coordinatorDown) return { section: 'your_move', reason: 'the coordinator stopped' };
  const coord = only ? undefined : e.store.sessions(item.id).find((s) => s.role === 'coordinator');
  const coordLive = coord ? e.sessions.get(coord.id) : undefined;
  const coordPatterns = (coord?.flags.prompt_patterns as string[] | undefined) ?? [];
  if (coordLive && atPrompt(coordLive, coordPatterns)) return { section: 'your_move', reason: withAsk('coordinator waits for a permission', coordLive.screen()) };
  const wait = pick('wait');
  if (wait) return wait.data.on === 'person' ? { section: 'waiting', reason: `waits for ${wait.ref}` } : { section: 'agent_working', reason: `polling ${wait.ref}${wait.data.last ? `, last said: ${wait.data.last}` : ''}` };
  const queued = runs.find((r) => r.status === 'queued');
  if (queued) return { section: 'waiting', reason: `${queued.step} waits for a free slot${e.cloud.queued(item.id) ? ' in the cloud' : ''}${inLine(e.cloud.queued(item.id) ? e.cloud.places.ahead(item.id) : e.admission.ahead(item.id))}` };
  const running = runs.find((r) => r.status === 'running');
  if (typeof running?.outputs.waiting_for === 'string') return { section: 'waiting', reason: running.outputs.waiting_for };
  if (running) return { section: 'agent_working', reason: command ?? `${running.step} running` };
  return { section: 'agent_working', reason: 'starting' };
}

/** ENG-50: how many items get a free slot before this one. */
function inLine(ahead: number | null): string {
  return ahead === null ? '' : ahead ? `, ${ahead} ahead` : ', next in line';
}

/** Terminal output without escape codes, with cursor moves read as spaces (TUIs place words by moving the cursor). */
export function stripAnsi(s: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: ANSI
  return s.replace(/\x1b\[\d*C/g, ' ').replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b[()][0-9A-B]/g, '');
}

/** How many rows with text at the bottom of a terminal a prompt can take: Claude Code's prompts end
 * in their question, choices and a hint, and the trust prompt's explanation sits between them.
 * A pattern higher up is text that only mentions a prompt, such as a file the agent printed. */
export const PROMPT_ROWS = 12;

/** The rows with text at the bottom of a screen, at most `n`. */
export function bottomRows(screen: string[], n = PROMPT_ROWS): string[] {
  return screen
    .map((l) => l.trimEnd())
    .filter((l) => l.trim())
    .slice(-n);
}

/** True when a live terminal is at one of its prompts now (UI-9): the pattern shows in the bottom
 * rows of the screen. The one test for "waits for the person" everywhere: sections, the coordinator,
 * the step timer (ENG-19), informs and the session dots; AGT-10 reads dialogs the same way. It reads
 * the rendered screen, so output that only redraws (a blinking dot) never hides a prompt. */
export function atPrompt(live: Pick<Live, 'screen'> | undefined, patterns: string[]): boolean {
  if (!live || !patterns.length) return false;
  return waitsForPerson(bottomRows(live.screen()).join('\n'), patterns);
}

/** True when the text shows one of the prompt patterns. TUIs often draw words without
 * space characters, so spaces are ignored on both sides; patterns are case-insensitive regexes. */
export function waitsForPerson(text: string, patterns: string[]): boolean {
  if (!patterns.length) return false;
  const screen = stripAnsi(text).replace(/\s+/g, '');
  return patterns.some((p) => {
    try {
      return new RegExp(p.replace(/\s+/g, ''), 'i').test(screen);
    } catch {
      return screen.toLowerCase().includes(p.replace(/\s+/g, '').toLowerCase());
    }
  });
}

/** Why a person decision is open, in a few words: "Build asks: which VAT table?". */
export function decisionWhy(e: Engine, item: Item, outside?: Outside | null): string {
  const c = entryContext(e.store, e.flow(item.version_id), item);
  const seen = outside ? entryContext(e.store, e.flow(item.version_id), item, outside) : c;
  const text = c.text ? `: ${seen.text !== c.text ? outsideLine(c.text, 80) : c.text.replace(/\s+/g, ' ').slice(0, 80)}` : '';
  if (c.reason.startsWith('exhausted ')) return `${c.reason.slice(10)} hit its visit cap`;
  if (!c.fromTitle) return seen.reason || 'needs your decision';
  if (c.outcome === 'question') return `${c.fromTitle} asks${text}`;
  return `${c.fromTitle} ended with ${c.outcome}${text}`;
}

function withAsk(reason: string, screen: string[]): string {
  const ask = permissionAsk(screen);
  return ask ? `${reason}: ${ask}` : reason;
}

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const shortPath = (p: string) => (p.split('/').filter(Boolean).length > 2 ? `/…/${p.split('/').filter(Boolean).at(-1)}` : p);

/** A short form of what a Claude Code permission prompt on screen asks (ENG-22), or null when none
 * is shown. Read only: the prompt is never answered. The box runs from a solid rule to the question;
 * dashed rules split it into header (tool, description), content (the command or path) and why. */
export function permissionAsk(screen: string[]): string | null {
  const lines = screen.map((l) => l.trimEnd());
  const q = lines.findLastIndex((l) => /^\s*Do you want to /.test(l));
  if (q < 0) return lines.some((l) => /trust the files in this folder|project you created or one you trust/i.test(l)) ? 'trust this folder' : null;
  let start = q;
  while (start > 0 && !/^\s*─{10,}/.test(lines[start - 1])) start--;
  if (start === 0) return null; // the top of the box is off screen
  const parts: string[][] = [[]];
  for (const l of lines.slice(start, q)) {
    if (/^\s*╌{10,}/.test(l)) parts.push([]);
    else if (l.trim() && !/^\s*Tip:/.test(l)) parts.at(-1)?.push(l.replace(/^\s*│/, '').trim());
  }
  const [head = [], content = [], why = []] = parts;
  const tool = (head[0] ?? '').replace(/\s*·.*$/, '').trim();
  const kind = /^bash/i.test(tool) ? 'run' : /^read/i.test(tool) ? 'read' : /^(edit|write|create)/i.test(tool) ? 'edit' : '';
  // the description and the why, not the command, which may name anything
  const note = [...head.slice(1), ...why].join(' ').replace(/\s+/g, ' ');
  const question = lines[q].trim().replace(/\?$/, '');
  const edit = /^Do you want to (make this edit to|create|overwrite) (.+)$/i.exec(question);
  if (edit) return `${edit[1] === 'make this edit to' ? 'edit' : edit[1].toLowerCase()} ${edit[2]}`;
  // the outside path is the last one named before "outside"
  const outside = note.match(/^(.*?)\boutside\b/i)?.[1].match(/\/[^\s,()]+/g)?.at(-1);
  if (outside) return `${kind === 'run' || !kind ? 'use' : kind} ${shortPath(outside.replace(/[.,]$/, ''))} outside the workspace`;
  const body = content.join(' ').replace(/\s+/g, ' ');
  if (kind === 'run') {
    const cmd = body ? `run ${clip(body, 48)}` : 'run a command';
    if (/shell operators/i.test(note)) return `${cmd} (shell operators)`;
    if (/variable/i.test(note)) return `${cmd} (a variable it can't check)`;
    return cmd;
  }
  if (kind === 'read') return `read ${clip(body.replace(/^Read\((.*)\)$/, '$1'), 60)}`;
  if (!tool) return null;
  return clip(body ? `${tool.toLowerCase()}: ${body}` : tool.toLowerCase(), 70);
}

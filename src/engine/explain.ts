// Plain-language context for people (UI-4, UI-8, AGT-3): why an item is where it is, what a
// choice leads to, and informs as sentences instead of JSON.

import type { Post } from './engine.ts';
import { Outside, outsideLine } from './outside.ts';
import type { Edge, Workflow } from '../config/types.ts';
import { joinAnd } from '../config/v3.ts';
import { FINAL, type Item, type Store, type StepRun } from '../store.ts';
import { plainWhen } from '../util/schedule.ts';
import { cleanTyped, menuPick } from '../util/typed.ts';
import type { Engine } from './engine.ts';

export function stageTitle(wf: Workflow, id: string): string {
  if (id === 'done') return 'Done';
  if (id === 'dropped') return 'Dropped';
  if (id === 'blocked') return 'Blocked';
  if (id === '@start') return 'Start over';
  return wf.stages[id]?.title ?? id;
}

/** The text a step produced: a report summary, verdict notes, a question, or its error. */
export function runText(run: StepRun | undefined): string | null {
  if (!run) return null;
  for (const v of Object.values(run.outputs)) {
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>;
      for (const k of ['question', 'summary', 'notes', 'message']) if (typeof o[k] === 'string' && o[k]) return String(o[k]);
    } else if (typeof v === 'string' && v) return v;
  }
  return run.error;
}

export interface EntryContext {
  /** stage the item came from, if any */
  from: string | null;
  fromTitle: string | null;
  outcome: string | null;
  /** the trail reason of this stage entry */
  reason: string;
  /** what the step that decided the outcome said */
  text: string | null;
  /** a step agent's open question, if any */
  question: string | null;
  /** the step whose result brought the item here */
  step: string | null;
}

/** Why the item entered its current stage. With `outside`, for an agent: what cloud agents wrote is marked (AGT-19). */
export function entryContext(store: Store, wf: Workflow, item: Item, outside?: Outside | null): EntryContext {
  const entry = store.trail(item.id).at(-1);
  const reason = entry?.reason ?? '';
  const m = /^([\w-]+): ([\w@-]+)/.exec(reason);
  const from = m && wf.stages[m[1]] ? m[1] : null;
  const outcome = m ? m[2] : null;
  // the last run of the previous stage visit that ended with this outcome (or any run of it)
  const runs = store.stepRuns(item.id).filter((r) => r.stage === from && r.entry < item.entry && r.status !== 'skipped');
  const deciding = runs.filter((r) => r.outcome === outcome).at(-1) ?? runs.at(-1);
  const q = store.openDecisions(item.id).find((d) => d.kind === 'question');
  return { from, fromTitle: from ? stageTitle(wf, from) : null, outcome, reason: entry && outside ? outside.trail([entry])[0].reason : reason, text: runText(deciding && (outside?.run(deciding) ?? deciding)), question: q ? String((outside?.decision(q) ?? q).prompt) : null, step: deciding?.step ?? null };
}

/** What each choice of a decision leads to, as a short label: "Rework → Spec". */
export function choiceLabels(wf: Workflow, stage: string, kind: string, choices: string[], map: Record<string, string> = {}): Record<string, string> {
  const def = wf.stages[stage];
  const out: Record<string, string> = {};
  const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/_/g, ' ');
  for (const c of choices) {
    const outcome = kind === 'approval' ? (map[c] ?? (c === 'approve' ? 'pass' : c)) : c;
    const edge: Edge | undefined = def?.on[outcome];
    let target: string | undefined;
    if (edge) target = 'branches' in edge ? undefined : edge.to;
    if (!edge && outcome === 'pass') {
      out[c] = cap(c);
      continue;
    }
    if (kind === 'approval') out[c] = target && target !== stage ? `${cap(c)} → ${stageTitle(wf, target)}` : cap(c);
    else out[c] = target ? stageTitle(wf, target) : cap(c);
  }
  return out;
}

function short(s: string, n = 140): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** UI-11: what needs the person, in a form the page can answer from: a headline, the text behind
 * it, the buttons to press and whether a written reply is taken. */
export interface Attention {
  kind: 'blocked' | 'prompt' | 'approval' | 'person' | 'proposal' | 'held' | 'question' | 'ask' | 'interview' | 'talk' | 'idle' | 'cloud' | 'other';
  what: string;
  who: string;
  why: string | null;
  /** the agent to talk to or watch, if one is involved */
  session: string | null;
  /** the open decision the buttons settle */
  decision: number | null;
  choices: { id: string; label: string; primary: boolean }[];
  /** choices that need a comment saying what to change */
  comment_for: string[];
  /** a written reply is taken (and sent to `session`, or settles `decision`) */
  reply: boolean;
  /** UI-57: the last thing a quiet agent said, in its own words */
  said?: string | null;
  /** ENG-16: the fields of the interview form */
  fields: InterviewField[];
  /** UI-58: the page of the session in Claude's cloud */
  url?: string | null;
  /** ENG-57: what the person approves before it appears in somebody else's project */
  posts?: Post[];
}

/** ENG-16: one thing the interview needs, with the choices when there are only so many. */
export interface InterviewField {
  id: string;
  what: string;
  options: { id: string; label: string }[];
  /** other values than the options are fine (a repository not in the list) */
  free: boolean;
}

export interface AttentionInput {
  section: string;
  reason: string;
  status: string;
  blocked_reason: string | null;
  ask: string | null;
  stage_title: string;
  context: EntryContext;
  open: { id: number; kind: string; ref: string; prompt: string | null; relayed: boolean; by: string | null; choices: string[]; labels: Record<string, string>; comment: unknown; from_session?: string | null; title?: string; url?: string | null; posts?: Post[] }[];
  sessions: { id: string; role: string; name: string; glyph: string; cloud?: unknown }[];
  /** ENG-16: what the interview still needs, when the item is in it */
  interview?: InterviewField[];
  /** WF-27: why the form asks again, for example a repository name that matched nothing */
  interview_note?: string | null;
  /** the steps running now, with their sessions */
  running: { step: string; session: string | null; talk: boolean }[];
  /** UI-57: the last thing the agent of a session said, when that is known */
  last_said?: (session: string) => string | null;
}

const POSITIVE = ['approve', 'confirm', 'pass', 'yes', 'done', 'release'];

export function attentionOf(a: AttentionInput): Attention | null {
  if (a.section !== 'your_move') return null;
  const c = a.context;
  const cameFrom = c.fromTitle ? `${c.fromTitle} ended with ${c.outcome}${c.text ? `:\n\n${c.text}` : '.'}` : c.reason || null;
  const about = c.step ?? a.running[0]?.step ?? 'the item';
  const base = { session: null, decision: null, choices: [], comment_for: [], reply: false, fields: [] } satisfies Partial<Attention>;
  const buttons = (o: AttentionInput['open'][number]) => {
    const need = (o.comment as { required_if?: string[] } | null)?.required_if ?? [];
    return {
      decision: o.id,
      choices: o.choices.map((id, i) => ({ id, label: o.labels[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replace(/_/g, ' '), primary: POSITIVE.includes(id) || (i === 0 && !o.choices.some((x) => POSITIVE.includes(x))) })),
      comment_for: need,
    };
  };
  const ticket = a.open.find((o) => o.kind === 'ticket');
  if (ticket) return { ...base, ...buttons(ticket), kind: 'person', what: 'Its ticket was closed. Keep working?', who: 'the ticket', why: ticket.prompt };
  if (a.status === 'blocked') return { ...base, kind: 'blocked', what: 'This item is blocked', who: about, why: a.blocked_reason };
  const waiting = a.sessions.find((s) => s.glyph === 'needs_you' && !s.cloud);
  if (waiting) {
    const ask = a.reason.includes(': ') ? a.reason.slice(a.reason.indexOf(': ') + 2) : null;
    return { ...base, kind: 'prompt', what: `${waiting.name} asks for permission in its terminal`, who: waiting.name, why: ask, session: waiting.id };
  }
  const pick = (k: string) => a.open.find((o) => o.kind === k);
  const approval = pick('approval');
  if (approval?.posts?.length) {
    const many = approval.posts.length > 1;
    const b = buttons(approval);
    return {
      ...base,
      ...b,
      choices: b.choices.map((x) => (x.id === 'approve' ? { ...x, label: many ? 'Open pull requests' : 'Open pull request' } : x)),
      kind: 'approval',
      what: many ? 'Open these pull requests?' : `Open this pull request in ${approval.posts[0].repo}?`,
      who: about,
      why: approval.prompt && !/: approve\?$/.test(approval.prompt) ? approval.prompt : null,
      posts: approval.posts,
    };
  }
  if (approval) return { ...base, ...buttons(approval), kind: 'approval', what: /^approve\b/i.test(a.stage_title) ? `${a.stage_title}?` : `Approve ${a.stage_title}?`, who: about, why: approval.prompt && !/: approve\?$/.test(approval.prompt) ? approval.prompt : null };
  const person = pick('person');
  // ENG-29, WF-27: version 3 asks for a level, a repository, or what to do after a stop, with its own words
  const asks: Record<string, string> = { level: 'Pick a level for this item', repo: 'Which repository is this item for?', 'your call': 'What should happen now?', closed: 'The maintainers closed the pull request' };
  const ask = person ? asks[/^(level|repo|closed):/.exec(person.ref)?.[1] ?? person.ref] : undefined;
  if (person && ask) return { ...base, ...buttons(person), kind: 'person', what: ask, who: about, why: person.prompt };
  if (person) return { ...base, ...buttons(person), kind: 'person', what: 'Where should this go next?', who: about, why: cameFrom ?? person.prompt };
  const proposal = pick('proposal');
  if (proposal) return { ...base, ...buttons(proposal), kind: 'proposal', what: `${proposal.by ?? 'An agent'} wants to ${proposal.ref.replace(/_/g, ' ')}`, who: proposal.by ?? 'an agent', why: proposal.prompt };
  const held = pick('held') ?? pick('complete');
  if (held) return { ...base, ...buttons(held), kind: 'held', what: held.kind === 'held' ? `${held.ref} finished while you were typing` : `Is ${held.ref} finished?`, who: held.ref, why: held.prompt };
  const question = a.open.find((o) => o.kind === 'question' && o.relayed);
  if (question) return { ...base, ...(question.url ? { url: question.url } : {}), kind: 'question', what: `A question from ${question.ref}`, who: question.ref, why: question.prompt, session: question.from_session ?? null, decision: question.id, reply: true };
  if (a.ask) return { ...base, kind: 'ask', what: 'The coordinator has a question', who: 'the coordinator', why: a.ask, session: a.sessions.find((s) => s.role === 'coordinator')?.id ?? null, reply: true };
  const cloud = pick('cloud');
  if (cloud) {
    // nothing here is the obvious answer, so none is filled in for the person
    const b = buttons(cloud);
    return { ...base, ...b, choices: b.choices.map((x) => ({ ...x, primary: false })), kind: 'cloud', what: cloud.title ?? 'The cloud agent needs you', who: about, why: cloud.prompt, session: cloud.from_session ?? null, url: cloud.url ?? null };
  }
  const coord = a.sessions.find((s) => s.role === 'coordinator');
  if (a.interview?.length)
    return { ...base, kind: 'interview', what: 'A few details before work starts', who: 'the flow', why: a.interview_note ?? null, session: coord?.id ?? null, fields: a.interview };
  const talk = a.running.find((r) => r.talk);
  if (talk && a.reason.startsWith('talk to')) return { ...base, kind: 'talk', what: a.reason.includes('waits for your reply') ? `${talk.step} waits for your reply` : `${talk.step} wants to talk it through with you`, who: talk.step, why: null, session: talk.session };
  const quiet = / has gone quiet(?:: (.+))?$/.exec(a.reason);
  if (quiet) {
    const r = a.running.find((x) => a.reason.startsWith(`${x.step} `)) ?? a.running[0];
    const said = r?.session ? (a.last_said?.(r.session) ?? null) : null;
    // AGT-16: a command that hangs is worth knowing; else what the agent said is enough
    const why = quiet[1] ? `${quiet[1].charAt(0).toUpperCase()}${quiet[1].slice(1)}.` : said ? null : 'It is running but has not written anything for a while.';
    return { ...base, kind: 'idle', what: `${r?.step ?? 'An agent'} has gone quiet`, who: r?.step ?? 'an agent', why, session: r?.session ?? null, reply: true, said };
  }
  return { ...base, kind: 'other', what: a.reason.charAt(0).toUpperCase() + a.reason.slice(1), who: a.running[0]?.step ?? 'the item', why: null };
}

/** The last thing a step of the item reported, for lists (UI-19). */
export function summaryOf(runs: StepRun[], isAgent: (r: StepRun) => boolean = () => true): string | null {
  const of = (list: StepRun[], min = 1) => {
    for (const r of list.slice().reverse()) {
      if (r.status !== 'passed') continue;
      for (const v of Object.values(r.outputs)) {
        const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
        if (o && typeof o.summary === 'string' && o.summary.replace(/https?:\/\/\S+/g, '').trim().length >= min) return o.summary;
      }
    }
    return null;
  };
  // what an agent wrote says more than a script's one line ("… is merged"), and a report that
  // says something more than one that is only a link ("opened <url>")
  const agents = runs.filter(isAgent);
  return of(agents, 60) ?? of(agents) ?? of(runs);
}

/** UI-18: what happened across items lately that a person coming back would want to know. */
export function notable(a: Activity): boolean {
  if (a.who === 'you') return false;
  // what waits for the person is on its card already, so the feed leaves it out
  return a.tone === 'bad' || a.text === 'Done' || a.text === 'Dropped' || a.text === 'Cancelled' || a.text.startsWith('gave the verdict');
}

/** Web links the item's steps reported (a pull request, a preview), newest first, each once (UI-19). */
export function linksOf(runs: StepRun[]): { url: string; label: string }[] {
  const out = new Map<string, string>();
  const label = (url: string) => {
    const pr = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
    if (pr) return `Pull request #${pr[2]}`;
    const mr = /\/merge_requests\/(\d+)/.exec(url);
    if (mr) return `Merge request !${mr[1]}`;
    try {
      return new URL(url).host;
    } catch {
      return url;
    }
  };
  const walk = (v: unknown, depth: number) => {
    if (typeof v === 'string') for (const m of v.matchAll(/https?:\/\/[^\s)>\]"'`]+/g)) out.set(m[0].replace(/[.,;:]+$/, ''), '');
    else if (v && typeof v === 'object' && depth < 4) for (const x of Object.values(v)) walk(x, depth + 1);
  };
  for (const r of runs.slice().reverse()) walk(r.outputs, 0);
  return [...out.keys()].slice(0, 6).map((url) => ({ url, label: label(url) }));
}

/** UI-52: the newest pull or merge request among an item's links that is in the repository with this
 * name. A flow's own script may have opened it, and a report may also link one of another repository. */
export function pullRequestIn(links: { url: string }[], name: string): string | null {
  const repoIn = (url: string) => /\/([^/]+)\/(?:pull|(?:-\/)?merge_requests)\/\d+$/.exec(url)?.[1];
  return links.find((l) => repoIn(l.url)?.toLowerCase() === name.toLowerCase())?.url ?? null;
}

export interface Activity {
  id: number;
  ts: number;
  /** who or what it concerns: `you`, an agent's name, or `tcb` */
  who: string;
  text: string;
  /** the longer text behind it (a question, an answer, a report), if any */
  detail: string | null;
  tone: 'good' | 'bad' | 'you' | 'ask' | 'plain';
  /** what an agent that talks with the person said to them (UI-20) */
  said?: boolean;
}

/** UI-17: a `relayed` event's text as the conversation and the history show it, or null when it is no
 * message: only what a terminal sent by itself (AGT-14), or one key and Enter typed in a terminal (a
 * menu pick). A reply sent from the page or with `tcb answer` (`page`) shows however short it is. */
export function relayedText(d: Record<string, unknown>): string | null {
  if (d.keys) return null;
  const text = cleanTyped(String(d.text ?? ''));
  return !text || (d.from === 'you' && !d.page && menuPick(text)) ? null : text;
}

/** ENG-56 */
const mergedText = (urls: unknown) => (((urls as string[] | undefined) ?? []).length > 1 ? 'The pull requests were merged on GitHub' : 'The pull request was merged on GitHub');

const codeList = (v: unknown) => ((v as string[] | undefined) ?? []).map((x) => `- ${x}`).join('\n') || null;

/** UI-20: the item's history as sentences a person can skim; bookkeeping events are left out. */
const CLOUD_TROUBLE: Record<string, string> = {
  not_started: 'did not start in the cloud',
  silent: 'has been silent in the cloud',
  gone: 'has lost its cloud session',
  unsent: 'could not be sent a message in the cloud',
  unfit: 'made commits in the cloud that do not fit this item',
  invalid: 'keeps sending a report from the cloud that is not valid',
  unreachable: 'could not be followed, because GitHub did not answer',
  unlinked: 'works in the cloud, but Towercab cannot write to it',
};

export function activityOf(wf: Workflow, events: { id: number; ts: number; type: string; data: unknown }[], names: (session: string) => string): Activity[] {
  const out: Activity[] = [];
  for (const ev of events) {
    const d = (ev.data ?? {}) as Record<string, unknown>;
    const add = (who: string, text: string, tone: Activity['tone'] = 'plain', detail: string | null = null) => out.push({ id: ev.id, ts: ev.ts, who, text, detail, tone });
    const str = (k: string) => String(d[k] ?? '');
    switch (ev.type) {
      case 'created':
        if (wf.sources[str('source')]?.kind === 'schedule') add('tcb', `Started by the schedule ${str('source')}`);
        else add('tcb', `Created${d.source && d.source !== 'manual' ? ` from ${str('source')}` : ''}`);
        break;
      case 'ticket_followed':
        add('tcb', `Took over from its ticket: ${joinAnd((d.what as string[]) ?? [])}`);
        break;
      case 'ticket_closed':
        add('tcb', `Its ticket was ${str('how')} in ${str('source')}`, 'ask');
        break;
      case 'ticket_update': {
        const why = str('why') || null;
        if (d.state === 'done') add('tcb', 'Updated its ticket');
        else if (d.state === 'on_its_way') add('tcb', 'The ticket update is on its way', 'plain', str('link') || null);
        else if (d.state === 'refused') add('tcb', 'The ticket was not updated', 'bad', why);
        else if (d.state === 'conflict') add('tcb', 'The ticket was not updated, because it changed too', 'bad', why);
        else add('tcb', 'Could not update its ticket yet', 'bad', why);
        break;
      }
      case 'waits':
        add('tcb', `Waits for ${((d.for as string[]) ?? []).join('; ')}`);
        break;
      case 'released':
        add('tcb', 'Everything it runs after is finished, so it starts', 'good');
        break;
      case 'schedule_skipped':
        // ENG-31: a due time that started nothing while this item was unfinished
        add('tcb', `The schedule ${str('source')} came due again (${plainWhen(Date.parse(str('due')), ev.ts)}) and started no second item, because this one is not finished`);
        break;
      case 'stage': {
        const title = stageTitle(wf, str('stage'));
        const m = /^([\w-]+): ([\w@-]+)/.exec(str('reason'));
        const from = m && wf.stages[m[1]] && !(wf.version === 3 && m[2] === 'conflict') ? `${stageTitle(wf, m[1])} ended with ${m[2]}` : null;
        if (['done', 'dropped', 'blocked'].includes(str('stage'))) break;
        add('tcb', `${Number(d.visit) > 1 ? `Back to ${title} (visit ${String(d.visit)})` : `Started ${title}`}${from ? `: ${from}` : ''}`);
        break;
      }
      case 'step_done':
        add(str('step'), d.outcome && d.outcome !== 'pass' ? `finished with ${str('outcome')}` : 'finished', d.outcome === 'pass' || !d.outcome ? 'good' : 'plain');
        break;
      case 'step_failed':
        add(str('step'), `failed on try ${str('attempt')}`, 'bad', str('error') || null);
        break;
      case 'verdict':
        add(str('step'), `gave the verdict ${str('value')}`, d.value === 'pass' ? 'good' : 'bad');
        break;
      case 'gate_opened':
        add('tcb', 'Waits for your decision', 'ask');
        break;
      case 'decided':
        if (d.kind === 'wait') break;
        if (d.on_github) {
          add('tcb', `${mergedText(d.on_github)}, which counts as your approval`, 'good', (d.on_github as string[]).join('\n'));
          break;
        }
        if (d.kind === 'ticket') {
          add('you', d.choice === 'close_item' ? 'closed it, because its ticket was closed' : 'kept working, although its ticket was closed', 'you');
          break;
        }
        if (typeof d.comment === 'string' && /^(autonomy |standing order|remembered)/i.test(d.comment)) break;
        add(d.choice === 'superseded' ? 'tcb' : 'you', d.kind === 'question' ? 'answered a question' : `chose ${str('choice')}${d.ref ? ` on ${str('ref').replace(/_/g, ' ')}` : ''}`, 'you', typeof d.comment === 'string' ? cleanTyped(d.comment) || null : null);
        break;
      case 'sent_back':
        // ENG-53: Towercab found it, not the step; the line about the base says it
        if (d.conflict) break;
        add(d.by === 'you' ? 'you' : str('from'), `sent it back to ${stageTitle(wf, str('to'))}`, d.by === 'you' ? 'you' : 'bad', str('why') || null);
        break;
      case 'asks_you':
        add('tcb', 'Asks you: try again, skip or drop', 'ask', str('why') || null);
        break;
      case 'skipped':
        add('you', `skipped ${stageTitle(wf, str('stage'))}`, 'you');
        break;
      case 'level_picked':
        add('you', `picked the level ${str('to')}`, 'you');
        break;
      case 'repo_lookup':
        add('tcb', `Looking up the repository ${str('name')} on GitHub`);
        break;
      case 'repo_lookup_failed':
        add('tcb', `Could not ask GitHub about ${str('name')} (try ${str('try')} of ${str('tries')})`, 'bad', str('error') || null);
        break;
      case 'repo_found':
        add('tcb', `Found ${str('name')} on GitHub: ${str('repo').replace(/^github:/, '')}, main branch ${str('base')}`);
        break;
      case 'pull_request':
        add('tcb', `Opened or updated the pull request${d.repo ? ` in ${str('repo')}` : ''}`, 'good', str('url'));
        break;
      case 'base_moved': {
        const base = `${str('base')} moved${d.repo ? ` in ${str('repo')}` : ''}`;
        if (d.did === 'combined') add('tcb', `${base}, so Towercab updated the branch with it${d.checks ? ' and runs the checks again' : ''}`);
        else if (d.did === 'conflict') add('tcb', `${base} and conflicts with this work${d.to ? `, so it goes back to ${stageTitle(wf, str('to'))}` : ''}`, 'bad', str('why') || null);
        else if (d.did === 'fetched') add('tcb', `${base}, so Towercab fetched it for ${stageTitle(wf, str('stage'))}`);
        else add('tcb', `${base}, but Towercab left the branch as it was, because ${str('why')}`, 'plain', str('todo') || null);
        break;
      }
      case 'merged_on_github':
        add('tcb', `${mergedText(d.on_github)}, so ${stageTitle(wf, str('stage'))} does not wait any longer`, 'good', ((d.on_github as string[]) ?? []).join('\n'));
        break;
      case 'merged':
        add('tcb', `Merged the pull request in ${str('repo')}`, 'good', str('url'));
        break;
      case 'autonomy_passed':
        add('tcb', `Passed ${str('ref').replace(/_/g, ' ')} on its own (autonomy ${str('level')})`);
        break;
      case 'remembered_answer':
        add('tcb', `Used your remembered answer: ${str('choice')}`);
        break;
      case 'child_question':
        add(names(str('from')), 'asked you', 'ask', str('question'));
        break;
      case 'relayed': {
        const text = relayedText(d);
        if (!text) break;
        add(str('from') === 'you' ? 'you' : str('from'), `told ${str('to')}`, str('from') === 'you' ? 'you' : 'plain', text);
        break;
      }
      case 'ask_answered': {
        const text = cleanTyped(str('text'));
        if (text) add('you', 'answered the coordinator', 'you', text);
        break;
      }
      case 'fork_asked':
        add('tcb', `Asked GitHub for your fork of ${str('original')}`);
        break;
      case 'fork':
        add('tcb', `Works in your fork ${str('fork')}, because you may not push to ${str('original')}`);
        break;
      case 'cloud_started':
        add(str('step'), "started in Claude's cloud", 'plain', str('url') || null);
        break;
      case 'cloud_sent':
        add('tcb', d.first ? `Sent ${str('step')} its task in the cloud` : `Sent ${str('step')} a message in the cloud`, 'plain');
        break;
      case 'cloud_trouble':
        add(str('step'), CLOUD_TROUBLE[str('why')] ?? 'needs you', 'bad', str('text') || null);
        break;
      case 'cloud_here':
        add('you', `moved ${joinAnd((d.agents as string[]) ?? [])} to this computer`, 'you');
        break;
      case 'cloud_files':
        add('tcb', `Files that ${str('step')} made outside git, such as pictures, stayed in the cloud`, 'plain', str('url') || null);
        break;
      case 'talk_required':
        add(str('step'), 'wants to talk it through with you', 'ask');
        break;
      case 'interview':
        add('tcb', `Needs to know first: ${((d.missing as string[]) ?? []).join(', ')}`, 'ask');
        break;
      case 'interviewed':
        add('you', `answered the interview (${((d.fields as string[]) ?? []).join(', ')})`, 'you');
        break;
      case 'blocked':
        add('tcb', 'Blocked', 'bad', str('reason'));
        break;
      case 'done':
        add('tcb', 'Done', 'good');
        break;
      case 'dropped':
      case 'cancelled':
        add('tcb', ev.type === 'dropped' ? 'Dropped' : 'Cancelled', 'plain', str('reason') || null);
        break;
      case 'op':
        if (['note'].includes(str('action'))) add(d.by === 'owner' ? 'you' : names(str('by')), 'noted', 'you', ((d.args as string[]) ?? []).join(' '));
        else if (d.action === 'start_now') add(d.by === 'owner' ? 'you' : names(str('by')), 'started it without waiting any longer', 'you', str('reason') || null);
        else if (d.action === 'run_after') {
          const list = ((d.names ?? d.args) as string[] | undefined) ?? [];
          add(d.by === 'owner' ? 'you' : names(str('by')), list.length ? `changed what it runs after to ${list.join(', ')}` : 'removed everything it runs after', 'you', str('reason') || null);
        } else add(d.by === 'owner' ? 'you' : names(str('by')), `ran ${str('action').replace(/_/g, ' ')}${(d.args as string[] | undefined)?.length ? ` ${(d.args as string[]).join(' ')}` : ''}`, d.by === 'owner' ? 'you' : 'plain', str('reason') || null);
        break;
      case 'proposal_failed':
        add('tcb', 'Could not carry out the confirmed action', 'bad', str('error'));
        break;
      case 'coordinator_failed':
        add('tcb', 'The coordinator could not start', 'bad', str('error'));
        break;
      case 'trust_failed':
        add('tcb', 'Could not mark the workspace as trusted', 'bad', str('error'));
        break;
      case 'dialog_closed':
        add('tcb', `Closed a dialog in ${str('from')}'s terminal that asked nothing about the work`, 'plain', str('dialog'));
        break;
      case 'artifacts_kept':
        add(str('step'), `made ${str('count')} ${d.count === 1 ? 'artifact' : 'artifacts'}`);
        break;
      case 'artifacts_none':
        add('tcb', `Found no artifacts of ${str('step')}: no file matches ${((d.patterns as string[]) ?? []).join(', ')}`);
        break;
      case 'artifacts_outside':
        add('tcb', `Did not keep ${d.count === 1 ? 'a link' : `${str('count')} links`} of ${str('step')}, because ${d.count === 1 ? 'it points' : 'they point'} outside the workspace`, 'bad', codeList(d.links));
        break;
      case 'artifacts_left_out':
        add('tcb', `Did not keep ${str('count')} ${d.count === 1 ? 'file' : 'files'} of ${str('step')}`, 'bad', codeList(d.files));
        break;
      case 'artifacts_failed':
        add('tcb', `Could not keep the artifacts of ${str('step')}`, 'bad', str('error') || null);
        break;
      case 'artifacts_removed':
        add('tcb', d.most === 0 ? 'Removed its artifacts, because this flow keeps none of finished items' : `Removed its artifacts, because only the last ${d.most === 1 ? 'finished item' : `${str('most')} finished items`} of a flow ${d.most === 1 ? 'keeps' : 'keep'} them`);
        break;
      case 'setup':
        add('tcb', `Prepared the workspace${d.repo ? ` of ${str('repo')}` : ''} (${str('command')})`);
        break;
      default:
        break;
    }
  }
  return out;
}

/** UI-15: what a step run meant for the item, in a sentence. */
export function runMeaning(wf: Workflow, item: Item, trail: { id: number; stage: string; reason: string }[], runs: StepRun[], run: StepRun): string {
  if (run.status === 'queued') return 'Waiting for a free slot.';
  if (run.status === 'running' || run.status === 'waiting') return `Still running; ${stageTitle(wf, run.stage)} goes on when it finishes.`;
  if (run.status === 'skipped') return 'Skipped: its condition was false.';
  if (run.status === 'cancelled') return 'Stopped before it finished.';
  const verdict = Object.values(run.outputs).find((v) => v && typeof v === 'object' && typeof (v as Record<string, unknown>).verdict === 'string') as Record<string, unknown> | undefined;
  const did =
    run.status === 'failed'
      ? `It failed${run.error ? ` (${short(run.error, 120)})` : ''}`
      : run.outputs.conflict
        ? 'The base moved and conflicts with this work'
        : run.outcome === 'base_moved'
        ? 'The base moved, so Towercab updated the branch'
        : verdict
        ? `It gave the verdict ${String(verdict.verdict)}`
        : run.outcome && run.outcome !== 'pass'
          ? `It ended with ${run.outcome}`
          : 'It finished';
  if (runs.some((r) => r.entry === run.entry && r.step === run.step && r.attempt > run.attempt)) return `${did}, so Towercab tried it again.`;
  const next = trail.find((t) => t.id > run.entry);
  if (!next) {
    if (item.status === 'blocked') return `${did}; the item is blocked.`;
    if (FINAL.includes(item.status)) return `${did}; the item is ${item.status}.`;
    return `${did}; ${stageTitle(wf, run.stage)} is still open.`;
  }
  const moved = next.reason.startsWith(`${run.stage}:`) || next.reason.startsWith('interview:');
  const where = ['done', 'dropped', 'cancelled'].includes(next.stage) ? `the item was ${next.stage}` : next.stage === run.stage ? `${stageTitle(wf, run.stage)} ran again` : `the item went to ${stageTitle(wf, next.stage)}`;
  return moved ? `${did}, so ${where}.` : `${did}. Later ${where} (${short(next.reason, 80)}).`;
}

/** One inform as a sentence (AGT-3). */
export function informText(e: Engine, item: Item, type: string, raw: Record<string, unknown>): string {
  const wf = e.flow(item.version_id);
  // AGT-19: words of a cloud agent are marked for the agent that hears them, and shortened before that
  const data = Outside.of(e, item)?.event(type, raw, outsideLine) ?? raw;
  const say = (v: unknown, n?: number) => (data === raw ? short(String(v ?? ''), n) : String(v ?? ''));
  switch (type) {
    case 'gate_opened': {
      const choices = (data.choices as string[] | undefined) ?? [];
      return `${stageTitle(wf, item.stage)} is open and waits for the owner (${choices.join(' | ')})`;
    }
    case 'blocked':
      return `blocked: ${say(data.reason)}`;
    case 'step_failed':
      return `${String(data.step)} failed on try ${String(data.attempt)}: ${say(data.error)}`;
    case 'verdict':
      return `${String(data.step)} gave verdict ${String(data.value)}${data.outcome !== data.value ? ` (→ ${String(data.outcome)})` : ''}`;
    case 'child_question':
      return `${String(data.from)} asks: "${say(data.question)}". Answer it yourself if you can, else ask the owner here; pass the answer on with tcb_message to "${String(data.from)}"`;
    case 'child_prompt':
      return `${String(data.from)} stopped at a prompt in its terminal ("${say(data.screen, 200)}"). Ask the owner if needed, then answer it with tcb_message to "${String(data.from)}" and keys: true`;
    case 'interview_waiting': {
      const missing = (data.missing as string[] | undefined) ?? [];
      return `before work starts, interview the owner in this terminal for: ${missing.join(', ')}. Read the brief with tcb_context (interview), ask one short question at a time, then call tcb_submit with outputs { fields: { ${missing.map((m) => `${m}: ...`).join(', ')} } }`;
    }
    case 'talk_required':
      return `${String(data.step)} needs the owner to talk to it before it can finish`;
    case 'done':
      return `finished (${say(data.reason)})`;
    case 'sent_back':
      if (data.conflict) return `the base moved and conflicts with this work, so it went back to ${stageTitle(wf, String(data.to))}: ${say(data.why)}`;
      return `${data.by === 'you' ? `the owner sent the work back before ${stageTitle(wf, String(data.from))}` : `${stageTitle(wf, String(data.from))} said no and sent the work back`} to ${stageTitle(wf, String(data.to))}: ${say(data.why)}`;
    case 'asks_you':
      return `stopped at ${stageTitle(wf, String(data.stage))} and asks the owner to try again, skip the step or drop the item: ${say(data.why)}`;
    case 'dropped':
    case 'cancelled':
      return `${type} (${say(data.reason)})`;
    default:
      return `${type} ${short(JSON.stringify(data))}`;
  }
}

/** A batch of informs as one line: "[tcb] WI-2 order export as CSV: a · b". */
export function informLine(item: Item, sentences: string[]): string {
  return `[tcb] WI-${item.id} ${item.title}: ${sentences.join(' · ')}`;
}

// Reading a version 3 flow (WF-19..WF-23, WF-26..WF-30): workflow.yaml (levels and flows),
// settings.yaml (sources, coordinator, limits, commands) and agents/<name>.md, turned into the
// stages, gates and routes the engine already runs. One step is one stage, named after the step.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { LineCounter, parseDocument } from 'yaml';
import { badPattern } from '../artifacts.ts';
import { V3_ALLOWED } from '../commands.ts';
import { isDuration, parseDuration, plainDuration } from '../util/duration.ts';
import { EVERY_FORMS, type PlainTime, readEvery } from '../util/schedule.ts';
import { buildDefaults, buildSecurity, Ctx, INTERVIEW_STAGE, interviewStage, isObj, isPlaybookNumber, type Obj, type Path } from './load.ts';
import { PLAYBOOK_NUMBERS } from './types.ts';
import type { AgentActor, AgentHostDef, Command, Diagnostic, FactsDef, GateCond, GitHubStepDef, LevelDef, RouteDef, SourceDef, StageDef, StepDef, Where, Workflow } from './types.ts';
import { CLOUD_AGENTS, isWhere, onlyHere, whereProblem } from './where.ts';

/** ENG-29: the stage where an item asks the person: try again, skip this step, or drop. */
export const ASK_STAGE = '@ask';
export const ASK_CHOICES = ['try_again', 'skip', 'drop'];
/** ENG-28: a technical problem is tried this many more times, after a pause that doubles each time */
export const RETRIES = 3;
export const RETRY_PAUSE = 'PT10S';
/** WF-22: the folders each cache gets under <home>/run/sandbox-cache, by environment variable */
export const CACHES: Record<string, Record<string, string>> = {
  cargo: { CARGO_HOME: 'cargo' },
  go: { GOCACHE: 'go-build', GOMODCACHE: 'go-mod' },
  zig: { ZIG_GLOBAL_CACHE_DIR: 'zig' },
};
/** MET-43: numbers a step may report about its own work, shown under the step in the stats */
const NUMBERS = { type: 'object', additionalProperties: { type: 'number' }, description: 'optional: numbers about your work, by name, for example {"findings": 3}' };
/** WF-21: the outputs Towercab asks of agents; no schema files are needed in the flow folder */
export const BUILTIN_SCHEMAS: Record<string, Record<string, unknown>> = {
  '@report': {
    type: 'object',
    required: ['summary'],
    properties: { summary: { type: 'string', minLength: 1, description: 'what you did, in a few sentences' }, numbers: NUMBERS },
  },
  '@pr': {
    type: 'object',
    required: ['summary', 'title', 'body'],
    properties: {
      summary: { type: 'string', minLength: 1, description: 'what you did, in a few sentences' },
      title: { type: 'string', minLength: 1, description: 'the title of the pull request' },
      body: { type: 'string', minLength: 1, description: 'the text of the pull request' },
      numbers: NUMBERS,
    },
  },
  '@verdict': {
    type: 'object',
    required: ['verdict', 'notes'],
    properties: {
      verdict: { enum: ['pass', 'fail'], description: 'pass, or fail when the work must go back' },
      notes: { type: 'string', description: 'what is wrong and what to change; required with fail' },
    },
    if: { properties: { verdict: { const: 'fail' } } },
    then: { properties: { notes: { minLength: 1 } } },
  },
};

/** ENG-44: after a built-in output's name: its report also names the ticket the agent wrote */
export const WITH_TICKET = '+ticket';

/** WF-26: what the coordinator hears of: approvals, problems, results, questions, work sent back, a stop at "Your call", and the end */
export const V3_INFORM = ['gate_opened', 'blocked', 'step_failed', 'verdict', 'child_question', 'talk_required', 'done', 'sent_back', 'asks_you', 'dropped', 'cancelled'];

const TOP_KEYS = ['version', 'name', 'description', 'autonomy', 'flows'];
const SETTINGS_KEYS = ['sources', 'coordinator', 'limits', 'allowed_commands', 'facts', 'numbers', 'offer_metrics', 'personal_setup'];
const AGENT_KEYS = ['runs_on', 'model', 'remembers', 'caches', 'read_only', 'talks_to_me', 'network', 'sandbox', 'keep_env', 'allowed_commands', 'may_push', 'where', 'personal_setup'];
/** WF-46: what Claude's cloud settings decide instead */
const NOT_IN_CLOUD = ['network', 'sandbox', 'keep_env', 'caches', 'may_push', 'allowed_commands', 'personal_setup'];
const RUNS_ON = ['claude', 'mock', 'codex', 'opencode'];
const STEP_KEYS = { agent: ['name', 'agent', 'writes_ticket_for', 'artifacts'], script: ['name', 'script', 'repeat_every', 'give_up_after', 'may_push', 'network', 'each_repository', 'artifacts'], github: ['name', 'github', 'give_up_after', 'method'] };
const GITHUB_ACTIONS = ['open_pull_request', 'wait_for_checks', 'merge'];
const MERGE_METHODS = ['squash', 'merge', 'rebase'];
/** an agent file's settings: a `---` line, the settings, and a closing `---` on a line of its own */
const FRONT = /^---[ \t]*\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)/;

export interface V3Result {
  workflow?: Workflow;
  diagnostics: Diagnostic[];
  source: string;
}

/** "a", "a and b", "a, b and c" */
export function joinAnd(xs: string[]): string {
  return xs.length < 2 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}

/** WF-20: what the page says about a level. */
export function describeLevel(ask: string[]): string {
  return ask.length ? `Asks you before: ${joinAnd(ask)}` : 'Never asks you before a step';
}

/** A small reader for one file: plain-sentence errors placed in that file. */
class Reader {
  c: Ctx;
  constructor(c: Ctx) {
    this.c = c;
  }
  say(path: Path, code: string, message: string) {
    this.c.say(path, code, message);
  }
  /** something to know that is no mistake */
  note(path: Path, rule: string, message: string) {
    this.c.diags.push({ code: `W:${rule}`, message, file: this.c.file, ...this.c.pos(path), severity: 'warning' });
  }
  keys(path: Path, o: Obj, allowed: string[], who: string) {
    for (const k of Object.keys(o))
      if (!allowed.includes(k)) this.say([...path, k], 'E101', `${who} has '${k}', which Towercab does not know. Use one of: ${allowed.join(', ')}.`);
  }
  text(path: Path, v: unknown, what: string): string | undefined {
    if (v === undefined || v === null) return undefined;
    if (typeof v === 'string' || typeof v === 'number') return String(v);
    this.say(path, 'E103', `${what} must be text.`);
    return undefined;
  }
  flag(path: Path, v: unknown, fallback: boolean, what: string): boolean {
    if (v === undefined || v === null) return fallback;
    if (typeof v !== 'boolean') {
      this.say(path, 'E103', `${what} must be true or false.`);
      return fallback;
    }
    return v;
  }
  list(path: Path, v: unknown, what: string): string[] {
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string' || typeof x === 'number')) {
      this.say(path, 'E103', `${what} must be a list, one item per line starting with "- ".`);
      return [];
    }
    return v.map(String);
  }
  /** WF-46 */
  where(path: Path, v: unknown, who: string): Where | undefined {
    if (v === undefined || v === null) return undefined;
    if (isWhere(v)) return v;
    this.say(path, 'E103', `${who}: ${whereProblem(v)}`);
    return undefined;
  }
  duration(path: Path, v: unknown, what: string): string | undefined {
    if (v === undefined || v === null) return undefined;
    const iso = plainDuration(v) ?? (isDuration(v) ? (v as string) : undefined);
    if (!iso) this.say(path, 'E105', `${what} must be a length of time like 30s, 5m, 1h or 2d.`);
    return iso;
  }
  /** A name the owner chooses (WF-19): any words, but no dots, and not one of Towercab's own targets. */
  name(path: Path, n: string, what: string): boolean {
    if (!n.trim() || n.includes('.') || n.startsWith('@') || ['done', 'dropped', 'blocked'].includes(n)) {
      this.say(path, 'E103', `${what} '${n}' cannot be used: a name may not be empty, contain a dot, start with @, or be done, dropped or blocked.`);
      return false;
    }
    return true;
  }
}

function readYaml(file: string, home: string, text: string, lineOffset = 0): { r: Reader; raw: unknown; ok: boolean } {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });
  const c = new Ctx(doc, lc, file, home, lineOffset);
  for (const e of doc.errors) {
    const { line, col } = lc.linePos(e.pos[0]);
    c.diags.push({ code: 'E100', message: e.message.split('\n')[0], file, line: line + lineOffset, col, severity: 'error' });
  }
  return { r: new Reader(c), raw: doc.errors.length ? undefined : doc.toJS({ maxAliasCount: 100 }), ok: !doc.errors.length };
}

interface AgentFile {
  actor: AgentActor;
  remembers: boolean;
  talks: boolean;
  r: Reader;
  /** settings in its file that have no effect in the cloud (WF-46) */
  not_in_cloud: string[];
}

/** WF-22: agents/<name>.md: settings between --- lines, the instructions below. */
function readAgents(home: string, readers: Reader[], files: string[], personal: boolean): Record<string, AgentFile> {
  const out: Record<string, AgentFile> = {};
  const dir = join(home, 'agents');
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.md')).sort()) {
    const name = f.slice(0, -3);
    const file = join(dir, f);
    const text = readFileSync(file, 'utf8');
    files.push(`# agents/${f}\n${text}`);
    // a byte order mark and blank lines may come before the settings
    const lead = /^\uFEFF?(?:[ \t]*\r?\n)*/.exec(text)?.[0] ?? '';
    const rest = text.slice(lead.length);
    const leadLines = (lead.match(/\n/g) ?? []).length;
    const m = FRONT.exec(rest);
    const { r, raw, ok } = readYaml(file, home, m ? (m[1] ?? '') : '', 1 + leadLines);
    readers.push(r);
    if (!m && /^---[ \t]*(?:\r?\n|$)/.test(rest)) {
      // without it every setting (read_only, sandbox, …) would silently be read as instructions
      r.c.lineOffset = leadLines;
      r.say([], 'E102', `The agent '${name}' has no closing --- line after its settings. Add a line with only --- below them.`);
      continue;
    }
    if (!ok) continue;
    const a = raw === undefined || raw === null ? {} : raw;
    const who = `The agent '${name}'`;
    if (!isObj(a)) {
      r.say([], 'E103', `${who}: the settings between the --- lines must be settings like "model: opus", one per line.`);
      continue;
    }
    r.keys([], a, AGENT_KEYS, who);
    const runsOn = r.text(['runs_on'], a.runs_on, `${who}: runs_on`) ?? 'claude';
    if (!RUNS_ON.includes(runsOn)) r.say(['runs_on'], 'E103', `${who} runs on '${runsOn}', which Towercab cannot start. Use one of: ${RUNS_ON.join(', ')}.`);
    const env: Record<string, string> = {};
    for (const [i, c] of r.list(['caches'], a.caches, `${who}: caches`).entries()) {
      if (!CACHES[c]) r.say(['caches', i], 'E103', `${who} has a cache for '${c}', which Towercab does not know. Use any of: ${Object.keys(CACHES).join(', ')}.`);
      else for (const [k, d] of Object.entries(CACHES[c])) env[k] = join(home, 'run', 'sandbox-cache', d);
    }
    const readOnly = r.flag(['read_only'], a.read_only, false, `${who}: read_only`);
    const where = r.where(['where'], a.where, who);
    const talks = r.flag(['talks_to_me'], a.talks_to_me, false, `${who}: talks_to_me`);
    const why = runsOn !== 'claude' ? `it runs on ${runsOn}` : talks ? 'it talks with you while it works (talks_to_me)' : undefined;
    if (where === 'cloud' && why) r.say(['where'], 'E103', `${who} cannot work in Claude's cloud, because ${why}. Remove where: cloud from its file.`);
    out[name] = {
      r,
      not_in_cloud: NOT_IN_CLOUD.filter((k) => a[k] !== undefined && a[k] !== null),
      remembers: r.flag(['remembers'], a.remembers, false, `${who}: remembers`),
      talks,
      actor: {
        id: name,
        kind: 'agent',
        adapter: runsOn,
        model: r.text(['model'], a.model, `${who}: model`),
        // WF-22: read_only runs commands without stopping and never edits; the rest work in Claude's auto mode
        permissions: readOnly ? 'review' : 'auto',
        args: [],
        per_level: {},
        env,
        push: r.flag(['may_push'], a.may_push, false, `${who}: may_push`),
        network: r.flag(['network'], a.network, false, `${who}: network`),
        secrets: false,
        keep_env: r.list(['keep_env'], a.keep_env, `${who}: keep_env`),
        sandbox: r.flag(['sandbox'], a.sandbox, true, `${who}: sandbox`),
        allowed_commands: r.list(['allowed_commands'], a.allowed_commands, `${who}: allowed_commands`),
        instructions: (m ? rest.slice(m[0].length) : text).trim(),
        // these are left out unless they say something, so an update alone makes no new version of the flow
        ...(where ? { where } : {}),
        ...(r.flag(['personal_setup'], a.personal_setup, personal, `${who}: personal_setup`) ? { personal_setup: true as const } : {}),
        ...(talks && runsOn === 'claude' ? { only_here: why } : {}),
      },
    };
  }
  return out;
}

export function buildV3(raw: Obj, ctx: Ctx, text: string): V3Result {
  const home = resolve(ctx.home);
  const files = [`# workflow.yaml\n${text}`];
  const w = new Reader(ctx);
  const readers: Reader[] = [w];
  w.keys([], raw, TOP_KEYS, 'workflow.yaml');
  const name = w.text(['name'], raw.name, 'name');
  if (!name) w.say(['name'], 'E102', 'workflow.yaml needs a name, like "name: my flow".');

  // settings.yaml
  let settings: Obj = {};
  let s = w;
  const settingsFile = join(home, 'settings.yaml');
  if (!existsSync(settingsFile)) w.say([], 'E001', 'settings.yaml is missing next to workflow.yaml. Create it: it says where items come from (sources).');
  else {
    const t = readFileSync(settingsFile, 'utf8');
    files.push(`# settings.yaml\n${t}`);
    const y = readYaml(settingsFile, home, t);
    readers.push(y.r);
    s = y.r;
    if (isObj(y.raw)) settings = y.raw;
    else if (y.ok && y.raw !== undefined && y.raw !== null) s.say([], 'E103', 'settings.yaml must hold settings like "sources:" and "limits:", one per line.');
  }
  s.keys([], settings, SETTINGS_KEYS, 'settings.yaml');
  const personal = s.flag(['personal_setup'], settings.personal_setup, false, 'settings.yaml: personal_setup');
  const agents = readAgents(home, readers, files, personal);

  // levels (WF-20)
  const levels: string[] = [];
  const defs: Record<string, LevelDef> = {};
  let defaultLevel = '';
  if (raw.autonomy !== undefined && raw.autonomy !== null && !isObj(raw.autonomy))
    w.say(['autonomy'], 'E103', 'autonomy must list your levels, each with ask_me_before.');
  for (const [lv, d0] of Object.entries(isObj(raw.autonomy) ? raw.autonomy : {})) {
    const p = ['autonomy', lv];
    const d = d0 === null || d0 === undefined ? {} : d0;
    if (!w.name(p, lv, 'The level name')) continue;
    if (!isObj(d)) {
      w.say(p, 'E103', `The level '${lv}' must have settings: ask_me_before, and default: true for one level.`);
      continue;
    }
    w.keys(p, d, ['ask_me_before', 'default'], `The level '${lv}'`);
    const ask = w.list([...p, 'ask_me_before'], d.ask_me_before, `ask_me_before of the level '${lv}'`);
    if (w.flag([...p, 'default'], d.default, false, `default of the level '${lv}'`)) {
      if (defaultLevel) w.say([...p, 'default'], 'E103', `Only one level can be the default, and '${defaultLevel}' already is. Remove default: true from one of them.`);
      else defaultLevel = lv;
    }
    levels.push(lv);
    defs[lv] = { description: describeLevel(ask), passes: [], ask_before: ask };
  }

  // flows and their steps (WF-21)
  const stages: Record<string, StageDef> = {};
  const routes: RouteDef[] = [];
  const startsFrom = new Map<string, { flow: string; path: Path }>();
  const flows = raw.flows;
  const inCloud = new Set<string>();
  if (!isObj(flows) || !Object.keys(flows).length) w.say(['flows'], 'E102', 'workflow.yaml needs flows: at least one flow, with the steps an item goes through.');
  for (const [fname, f] of Object.entries(isObj(flows) ? flows : {})) {
    const p = ['flows', fname];
    if (!w.name(p, fname, 'The flow name')) continue;
    if (!isObj(f)) {
      w.say(p, 'E103', `The flow '${fname}' must have settings: starts_from and steps.`);
      continue;
    }
    w.keys(p, f, ['starts_from', 'needs', 'steps', 'on_fail', 'max_tries', 'where'], `The flow '${fname}'`);
    const starts = w.list([...p, 'starts_from'], f.starts_from, `starts_from of the flow '${fname}'`);
    if (!starts.length) w.say([...p, 'starts_from'], 'E102', `The flow '${fname}' needs starts_from: the sources in settings.yaml its items come from.`);
    starts.forEach((src, i) => {
      const had = startsFrom.get(src);
      if (had) w.say([...p, 'starts_from', i], 'E103', `The source '${src}' starts both '${had.flow}' and '${fname}'. A source starts one flow; remove it from one of them.`);
      else startsFrom.set(src, { flow: fname, path: [...p, 'starts_from', i] });
    });
    const needs: Record<string, string> = {};
    if (f.needs !== undefined && f.needs !== null && !isObj(f.needs)) w.say([...p, 'needs'], 'E103', `needs of the flow '${fname}' must list fields, each with what it is.`);
    for (const [k, v] of Object.entries(isObj(f.needs) ? f.needs : {})) needs[k] = String(v ?? k);
    let maxTries: number | 'unbounded' = 'unbounded';
    if (f.max_tries !== undefined) {
      if (Number.isInteger(f.max_tries) && (f.max_tries as number) > 0) maxTries = f.max_tries as number;
      else w.say([...p, 'max_tries'], 'E103', `max_tries of the flow '${fname}' must be a whole number above 0.`);
    }
    const ids: string[] = [];
    if (!Array.isArray(f.steps) || !f.steps.length) w.say([...p, 'steps'], 'E102', `The flow '${fname}' needs steps: a list of steps, each with a name and one of agent, script or github.`);
    (Array.isArray(f.steps) ? f.steps : []).forEach((st, i) => {
      const stage = buildStage(w, [...p, 'steps', i], st, i + 1, fname, agents, maxTries);
      if (!stage) return;
      if (stages[stage.id]) {
        w.say([...p, 'steps', i, 'name'], 'E112', `Two steps are called '${stage.id}'. Give each step its own name, also across flows.`);
        return;
      }
      if (i === 0) stage.needs = needs;
      stages[stage.id] = stage;
      ids.push(stage.id);
    });
    // WF-21: the agent that edits before an open_pull_request step writes the pull request's title and body
    for (const [i, id] of ids.entries()) {
      const gh = stages[id].steps[0].github;
      if (gh?.action !== 'open_pull_request') continue;
      const writer = ids
        .slice(0, i)
        .reverse()
        .find((x) => {
          const st = stages[x].steps[0];
          return st.kind === 'agent' && agents[st.actor as string]?.actor.permissions !== 'review';
        });
      if (!writer) {
        w.say([...p, 'steps', i], 'E102', `The step '${id}' opens a pull request, so a step before it must run an agent that edits (not read_only), to write the pull request's title and body.`);
        continue;
      }
      gh.pr_from = writer;
      stages[writer].steps[0].output = { report: '@pr' };
    }
    if (f.on_fail !== undefined) {
      const back = w.text([...p, 'on_fail'], f.on_fail, `on_fail of the flow '${fname}'`);
      if (back && !ids.includes(back)) w.say([...p, 'on_fail'], 'E104', `on_fail of the flow '${fname}' names '${back}', which is no step of this flow. Use one of: ${ids.join(', ')}.`);
      else if (back) for (const id of ids) stages[id].on_fail = back;
    }
    const where = w.where([...p, 'where'], f.where, `The flow '${fname}'`);
    if (where === 'cloud')
      for (const an of new Set(ids.map((id) => stages[id].steps[0].actor)))
        if (an && !agents[an].actor.where) {
          const why = onlyHere(agents[an].actor);
          if (why) w.say([...p, 'where'], 'E103', `The flow '${fname}' works in Claude's cloud, but its agent '${an}' cannot, because ${why}. Add where: computer to agents/${an}.md, or remove where: cloud here.`);
        }
    for (const id of ids) {
      const an = stages[id].steps[0].actor;
      if (an && (agents[an].actor.where ?? where) === 'cloud') inCloud.add(an);
    }
    routes.push({ id: fname, title: fname, stages: ids, ...(where ? { where } : {}) });
  }
  for (const an of inCloud) {
    const { r, not_in_cloud: keys } = agents[an];
    if (keys.length) r.note([keys[0]], 'cloud-settings', `The agent '${an}' works in Claude's cloud, where ${joinAnd(keys)} ${keys.length === 1 ? 'has' : 'have'} no effect: Claude's cloud settings decide there.`);
  }
  const stepNames = Object.keys(stages);
  for (const [lv, d] of Object.entries(defs))
    (d.ask_before ?? []).forEach((n, i) => {
      if (!stages[n]) w.say(['autonomy', lv, 'ask_me_before', i], 'E104', `The level '${lv}' asks before '${n}', but no flow has a step called '${n}'. Steps: ${stepNames.join(', ') || 'none yet'}.`);
    });

  // ENG-44: a step that writes a ticket names it in its report, and the source that will list it
  for (const [fname, f] of Object.entries(isObj(flows) ? flows : {}))
    (isObj(f) && Array.isArray(f.steps) ? f.steps : []).forEach((st, i) => {
      const step = isObj(st) && st.writes_ticket_for !== undefined ? stages[String(st.name)]?.steps[0] : undefined;
      if (!step || step.kind !== 'agent') return;
      const at = ['flows', fname, 'steps', i, 'writes_ticket_for'];
      const src = w.text(at, st.writes_ticket_for, `writes_ticket_for of '${step.id}'`);
      const def = src && isObj(settings.sources) ? settings.sources[src] : undefined;
      if (!src) return;
      if (!isObj(def) || !def.plugin) {
        w.say(at, 'E104', `The step '${step.id}' writes a ticket for '${src}', but settings.yaml has no source with a plugin called that.`);
        return;
      }
      step.ticket_source = src;
      step.output = { ...step.output, report: `${step.output.report}${WITH_TICKET}` };
    });

  // sources (WF-27)
  const sources: Record<string, SourceDef> = {};
  if (!isObj(settings.sources) || !Object.keys(settings.sources).length)
    s.say(['sources'], 'E102', 'settings.yaml needs sources: where items come from, for example a source with a title that New item offers.');
  for (const [sid, src0] of Object.entries(isObj(settings.sources) ? settings.sources : {})) {
    const p = ['sources', sid];
    const src = src0 === null || src0 === undefined ? {} : src0;
    if (!s.name(p, sid, 'The source name')) continue;
    if (!isObj(src)) {
      s.say(p, 'E103', `The source '${sid}' must have settings like title and description, plugin, or every and task.`);
      continue;
    }
    const who = `The source '${sid}'`;
    const flow = startsFrom.get(sid)?.flow;
    if (!flow) s.say(p, 'E104', `No flow starts from the source '${sid}'. Add it to starts_from of a flow in workflow.yaml, or remove it.`);
    if (src.every !== undefined || src.task !== undefined) {
      const route = routes.find((r) => r.id === flow);
      sources[sid] = readSchedule(s, p, sid, src, flow, Object.keys(stages[route?.stages[0] ?? '']?.needs ?? {}), levels);
      continue;
    }
    s.keys(p, src, ['title', 'description', 'repo', 'ask_for', 'plugin', 'options', 'check_every', 'every'], who);
    const plugin = s.text([...p, 'plugin'], src.plugin, `${who}: plugin`);
    if (plugin) {
      if (isAbsolute(plugin) || relative(home, resolve(home, plugin)).startsWith('..')) s.say([...p, 'plugin'], 'E106', `${who}: the plugin must be a file in the flow's folder.`);
      else if (!existsSync(resolve(home, plugin))) s.say([...p, 'plugin'], 'E104', `${who}: there is no file ${plugin} in the flow's folder.`);
      if (src.ask_for !== undefined) s.say([...p, 'ask_for'], 'E103', `${who} is a plugin, so nothing asks for anything: remove ask_for.`);
    } else if (src.check_every !== undefined) s.say([...p, 'check_every'], 'E103', `${who} has no plugin to check: remove check_every.`);
    // WF-39: how a change looks in the tracker is the plugin's and its options' business
    if (src.options !== undefined && (!plugin || !isObj(src.options))) s.say([...p, 'options'], 'E103', plugin ? `${who}: options must be settings by name, as its plugin knows them.` : `${who} has no plugin to give options to: remove options.`);
    const poll = s.duration([...p, 'check_every'], src.check_every, `check_every of the source '${sid}'`);
    if (poll && parseDuration(poll) < 60_000) s.say([...p, 'check_every'], 'E111', `${who}: check_every must be at least 1m.`);
    const repo = s.text([...p, 'repo'], src.repo, `${who}: repo`);
    const askFor = src.ask_for === undefined ? (plugin ? [] : repo ? ['autonomy'] : ['repo', 'autonomy']) : s.list([...p, 'ask_for'], src.ask_for, `ask_for of the source '${sid}'`);
    askFor.forEach((a, i) => {
      if (a !== 'repo' && a !== 'autonomy') s.say([...p, 'ask_for', i], 'E103', `${who} asks for '${a}'. New item can ask for repo and autonomy.`);
      else if (a === 'repo' && repo) s.say([...p, 'ask_for', i], 'E103', `${who} has a fixed repo, so it cannot ask for one too. Remove repo from ask_for, or the repo setting.`);
    });
    sources[sid] = {
      id: sid,
      kind: plugin ? 'plugin' : 'manual',
      title: s.text([...p, 'title'], src.title, `${who}: title`),
      description: s.text([...p, 'description'], src.description, `${who}: description`),
      choose: askFor.filter((a) => a === 'repo' || a === 'autonomy') as SourceDef['choose'],
      module: plugin,
      options: plugin && isObj(src.options) ? src.options : undefined,
      // WF-27: a plugin's ticket may carry its level and a reason that keeps it out
      autonomy_from: plugin ? { field: 'autonomy' } : undefined,
      require_autonomy: false,
      accept: plugin ? '!item.refuse_reason' : undefined,
      accept_reason: plugin ? '{item.refuse_reason}' : undefined,
      defaults: { repo },
      branch: 'tcb/{id}-{slug}',
      actor_overrides: {},
      workflow: flow,
      poll,
    };
  }
  for (const [src, at] of startsFrom) if (!sources[src] && isObj(settings.sources)) w.say(at.path, 'E104', `The flow '${at.flow}' starts from '${src}', but settings.yaml has no source called '${src}'.`);

  // the coordinator (WF-26)
  let coordinator: AgentHostDef | undefined;
  if (settings.coordinator !== undefined) {
    const cn = s.text(['coordinator'], settings.coordinator, 'coordinator');
    const a = cn ? agents[cn] : undefined;
    if (cn && !a) s.say(['coordinator'], 'E104', `The coordinator is '${cn}', but there is no agents/${cn}.md.`);
    if (cn && a)
      coordinator = {
        actor: cn,
        prompt: '',
        prompt_text: a.actor.instructions,
        inform: V3_INFORM,
        debounce: 'PT5S',
        relay_timeout: 'PT5M',
        hibernate_after: 'PT15M',
        final_grace: 'PT10M',
        own_initiative: true,
        max_own_actions_per_hour: 6,
        edits: 'never',
        start: 'on_demand',
      };
  }

  // limits and commands (WF-28, WF-22)
  const lim = isObj(settings.limits) ? settings.limits : {};
  if (settings.limits !== undefined && !isObj(settings.limits)) s.say(['limits'], 'E103', 'limits must have running_agents, coordinators, waiting_agents, keep_artifacts_of, cloud_agents or cloud_silence.');
  s.keys(['limits'], lim, ['running_agents', 'coordinators', 'waiting_agents', 'keep_artifacts_of', 'cloud_agents', 'cloud_silence'], 'limits');
  const count = (k: string, fallback: number, least = 1) => {
    const v = lim[k];
    if (v === undefined) return fallback;
    if (Number.isInteger(v) && (v as number) >= least) return v as number;
    s.say(['limits', k], 'E103', `limits: ${k} must be a whole number${least ? ' above 0' : ', 0 or more'}.`);
    return fallback;
  };
  // left out unless set, so an update alone makes no new version of the flow
  const keepOf = lim.keep_artifacts_of;
  const keepOk = Number.isInteger(keepOf) && (keepOf as number) >= 0;
  if (keepOf !== undefined && !keepOk) s.say(['limits', 'keep_artifacts_of'], 'E103', 'limits: keep_artifacts_of must be a whole number, 0 or more: how many finished items of each flow keep their artifacts.');
  const silence = s.duration(['limits', 'cloud_silence'], lim.cloud_silence, 'limits: cloud_silence');
  // read here, before the problems are counted; waiting_agents is left out unless set, as above
  const limits = {
    max_running_sessions: count('running_agents', 4),
    max_live_coordinators: count('coordinators', 8),
    finishing_slots: 1,
    ...(lim.waiting_agents === undefined ? {} : { waiting_agents: count('waiting_agents', 2, 0) }),
    ...(keepOk ? { keep_artifacts_of: keepOf as number } : {}),
    ...(lim.cloud_agents === undefined ? {} : { cloud_agents: count('cloud_agents', CLOUD_AGENTS) }),
    ...(silence ? { cloud_silence: silence } : {}),
  };
  const allowed = s.list(['allowed_commands'], settings.allowed_commands, 'allowed_commands');
  const facts = readFacts(s, settings.facts, home);
  const stands_for = readNumbers(s, settings.numbers);
  const offered = s.flag(['offer_metrics'], settings.offer_metrics, false, 'offer_metrics');

  const actors = Object.fromEntries(Object.entries(agents).map(([k, a]) => [k, a.actor]));
  const security = buildSecurity(ctx, {});
  security.agent_allowed_commands = [...V3_ALLOWED, ...allowed];
  security.sandbox = { agents: true, write: [], hide: [] };
  const defaults = buildDefaults(ctx, {});

  // ENG-16: a flow's needs are asked for by the coordinator
  const needy = routes.find((r) => Object.keys(stages[r.stages[0]]?.needs ?? {}).length);
  let interview: Workflow['interview'];
  if (needy) {
    if (!coordinator) w.say(['flows', needy.id, 'needs'], 'E102', `The flow '${needy.id}' has needs, so someone must ask you for them: name a coordinator in settings.yaml.`);
    else {
      interview = { actor: coordinator.actor, max_visits: 3 };
      stages[INTERVIEW_STAGE] = interviewStage(interview);
    }
  }
  stages[ASK_STAGE] = askStage();

  const diagnostics = readers.flatMap((r) => r.c.diags).sort((a, b) => (a.file === b.file ? a.line - b.line || a.col - b.col : 0));
  return {
    diagnostics,
    source: files.join('\n'),
    workflow: {
      version: 3,
      name: name ?? '',
      description: w.text(['description'], raw.description, 'description'),
      variables: {},
      sources,
      facts,
      stands_for,
      // left out when off, so an update alone makes no new version of the flow
      ...(offered ? { offer_metrics: true as const } : {}),
      actors,
      adapters: {},
      autonomy: { levels, defs, default: defaultLevel, raise_after_start: 'allow' },
      limits,
      security,
      defaults,
      workflows: routes,
      coordinator,
      stages,
      repos: {},
      hosts: {},
      interview,
      commands: { modes: {}, ask: false },
    },
  };
}

/** WF-36: `facts`: plugins that bring in incidents and findings, checked at intervals. */
function readFacts(s: Reader, v: unknown, home: string): Record<string, FactsDef> {
  const out: Record<string, FactsDef> = {};
  if (v === undefined || v === null) return out;
  if (!isObj(v)) {
    s.say(['facts'], 'E103', 'facts must list plugins by name, each with plugin and check_every.');
    return out;
  }
  for (const [id, f] of Object.entries(v)) {
    const p = ['facts', id];
    const who = `The facts '${id}'`;
    if (!isObj(f)) {
      s.say(p, 'E103', `${who} must have settings: plugin, and if you like title and check_every.`);
      continue;
    }
    s.keys(p, f, ['title', 'plugin', 'check_every'], who);
    const module = s.text([...p, 'plugin'], f.plugin, `${who}: plugin`);
    if (!module) {
      s.say([...p, 'plugin'], 'E102', `${who} need plugin: a file in the flow's folder that says what happened.`);
      continue;
    }
    if (isAbsolute(module) || relative(home, resolve(home, module)).startsWith('..')) s.say([...p, 'plugin'], 'E106', `${who}: the plugin must be a file in the flow's folder.`);
    else if (!existsSync(resolve(home, module))) s.say([...p, 'plugin'], 'E104', `${who}: there is no file ${module} in the flow's folder.`);
    const every = s.duration([...p, 'check_every'], f.check_every, `check_every of the facts '${id}'`) ?? 'PT15M';
    if (parseDuration(every) < 60_000) s.say([...p, 'check_every'], 'E111', `${who}: check_every must be at least 1m.`);
    out[id] = { id, title: s.text([...p, 'title'], f.title, `${who}: title`), module, every };
  }
  return out;
}

/** WF-36: `numbers`: which playbook metric a number a step reports stands for. */
function readNumbers(s: Reader, v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (v === undefined || v === null) return out;
  if (!isObj(v)) {
    s.say(['numbers'], 'E103', 'numbers must have one line per number, like "matches_plan: plan_match".');
    return out;
  }
  for (const [name, m] of Object.entries(v)) {
    const metric = String(m);
    if (!isPlaybookNumber(metric)) s.say(['numbers', name], 'E103', `The number '${name}' stands for '${metric}', which Towercab does not know. Use one of: ${PLAYBOOK_NUMBERS.join(', ')}.`);
    else out[name] = metric;
  }
  return out;
}

/** WF-30: a schedule: when it runs (`every`), the title of the task it starts (`task`), and what else the task is given. */
function readSchedule(s: Reader, p: Path, sid: string, src: Obj, flow: string | undefined, needs: string[], levels: string[]): SourceDef {
  const who = `The schedule '${sid}'`;
  s.keys(p, src, [...new Set(['every', 'task', 'repo', 'autonomy', 'paused', ...needs])], who);
  const raw = src.every;
  const list = Array.isArray(raw) ? raw : raw === undefined || raw === null ? [] : [raw];
  if (!list.length) s.say([...p, 'every'], 'E102', `${who} needs every: when it runs, like ${EVERY_FORMS}.`);
  const plain: PlainTime[] = [];
  list.forEach((v, i) => {
    const at = Array.isArray(raw) ? [...p, 'every', i] : [...p, 'every'];
    const t = readEvery(v);
    if (!t) s.say(at, 'E103', `${who} runs every '${String(v)}', which Towercab cannot read. Write it like one of: ${EVERY_FORMS}.`);
    else if ('every' in t && parseDuration(t.every) < 60_000) s.say(at, 'E111', `${who}: every must be at least 1m.`);
    else plain.push(t);
  });
  const task = s.text([...p, 'task'], src.task, `${who}: task`);
  if (!task?.trim()) s.say([...p, 'task'], 'E102', `${who} needs task: the title of the item it starts, like "Write this week's post about {date}".`);
  const repo = s.text([...p, 'repo'], src.repo, `${who}: repo`);
  const autonomy = s.text([...p, 'autonomy'], src.autonomy, `${who}: autonomy`);
  if (autonomy !== undefined && !levels.includes(autonomy))
    s.say([...p, 'autonomy'], 'E104', `${who} starts items at the level '${autonomy}', which workflow.yaml does not have. Levels: ${levels.join(', ') || 'none yet'}.`);
  const fields: Record<string, unknown> = {};
  for (const k of needs) {
    if (k === 'repo' || k === 'autonomy' || src[k] === undefined || src[k] === null) continue;
    const v = s.text([...p, k], src[k], `${who}: ${k}`);
    if (v !== undefined) fields[k] = v;
  }
  return {
    id: sid,
    kind: 'schedule',
    title: sid,
    choose: [],
    require_autonomy: false,
    defaults: { repo },
    branch: 'tcb/{id}-{slug}',
    actor_overrides: {},
    workflow: flow,
    schedule: {
      plain,
      paused: s.flag([...p, 'paused'], src.paused, false, `${who}: paused`),
      item: { title: task ?? '', repo, labels: [], autonomy, fields },
    },
  };
}

function buildStage(w: Reader, p: Path, st: unknown, n: number, flow: string, agents: Record<string, AgentFile>, maxTries: number | 'unbounded'): StageDef | undefined {
  if (!isObj(st)) {
    w.say(p, 'E103', `Step ${n} of the flow '${flow}' must have settings: a name and one of agent, script or github.`);
    return undefined;
  }
  const name = w.text([...p, 'name'], st.name, `the name of step ${n} of '${flow}'`);
  if (!name) {
    w.say(p, 'E102', `Step ${n} of the flow '${flow}' needs a name.`);
    return undefined;
  }
  if (!w.name([...p, 'name'], name, 'The step name')) return undefined;
  const kinds = (['agent', 'script', 'github'] as const).filter((k) => st[k] !== undefined);
  if (kinds.length !== 1) {
    w.keys(p, st, [...new Set(Object.values(STEP_KEYS).flat())], `The step '${name}'`);
    w.say(p, 'E110', `The step '${name}' needs exactly one of agent, script or github${kinds.length ? ` (it has ${joinAnd([...kinds])})` : ''}.`);
    return undefined;
  }
  const kind = kinds[0];
  w.keys(p, st, STEP_KEYS[kind], `The step '${name}'`);
  const base = { id: name, args: [], retry: RETRIES, retry_pause: RETRY_PAUSE, allow_failure: false, output: {}, inputs: {} };
  let step: StepDef;
  let gate: GateCond[] = [];
  if (kind === 'agent') {
    const an = w.text([...p, 'agent'], st.agent, `the agent of '${name}'`) ?? '';
    const a = agents[an];
    if (!a) {
      w.say([...p, 'agent'], 'E104', `The step '${name}' runs the agent '${an}', but there is no agents/${an}.md.`);
      return undefined;
    }
    const readOnly = a.actor.permissions === 'review';
    step = {
      ...base,
      kind: 'agent',
      actor: an,
      prompt_text: a.actor.instructions,
      session: { context: a.remembers ? 'continue' : 'fresh', ...(a.talks ? { talk: 'required' as const } : {}) },
      on_restart: 'resume',
      // WF-21: every agent reports a summary; a read-only one also says pass or fail with notes
      output: readOnly ? { report: '@report', verdict: '@verdict' } : { report: '@report' },
    };
    if (readOnly) gate = [{ kind: 'verdict', step: name, output: 'verdict', field: 'verdict', map: { pass: 'pass', fail: 'fail' } }];
  } else if (kind === 'script') {
    const run = st.script;
    let cmd: Command = [];
    if (typeof run === 'string' && run.trim()) cmd = run;
    else if (Array.isArray(run) && run.length && run.every((x) => typeof x === 'string' || typeof x === 'number')) cmd = run.map(String);
    else w.say([...p, 'script'], 'E103', `The step '${name}' needs a command to run: a line of shell, or a list of words.`);
    const every = w.duration([...p, 'repeat_every'], st.repeat_every, `repeat_every of '${name}'`);
    if (every && parseDuration(every) < 10_000) w.say([...p, 'repeat_every'], 'E111', `repeat_every of '${name}' must be at least 10s.`);
    step = {
      ...base,
      kind: 'command',
      on_restart: 'rerun',
      command: {
        run: cmd,
        repeat_every: every,
        give_up_after: w.duration([...p, 'give_up_after'], st.give_up_after, `give_up_after of '${name}'`) ?? 'PT1H',
        push: w.flag([...p, 'may_push'], st.may_push, false, `may_push of '${name}'`),
        network: w.flag([...p, 'network'], st.network, false, `network of '${name}'`),
        ...(w.flag([...p, 'each_repository'], st.each_repository, false, `each_repository of '${name}'`) ? { each_repository: true } : {}),
      },
    };
  } else {
    const action = w.text([...p, 'github'], st.github, `github of '${name}'`) ?? '';
    if (!GITHUB_ACTIONS.includes(action)) {
      w.say([...p, 'github'], 'E103', `The step '${name}' does '${action}' on GitHub, which Towercab cannot do. Use one of: ${GITHUB_ACTIONS.join(', ')}.`);
      return undefined;
    }
    if (st.method !== undefined && action !== 'merge') w.say([...p, 'method'], 'E103', `Only a merge step has a method; remove it from '${name}'.`);
    if (st.give_up_after !== undefined && action !== 'wait_for_checks') w.say([...p, 'give_up_after'], 'E103', `Only a wait_for_checks step gives up; remove give_up_after from '${name}'.`);
    const method = w.text([...p, 'method'], st.method, `method of '${name}'`) ?? 'squash';
    if (!MERGE_METHODS.includes(method)) w.say([...p, 'method'], 'E103', `The step '${name}' merges by '${method}'. Use one of: ${MERGE_METHODS.join(', ')}.`);
    const github: GitHubStepDef = {
      action: action as GitHubStepDef['action'],
      method: method as GitHubStepDef['method'],
      give_up_after: w.duration([...p, 'give_up_after'], st.give_up_after, `give_up_after of '${name}'`) ?? 'PT1H',
    };
    step = { ...base, kind: 'github', on_restart: 'rerun', github };
  }
  // WF-42: a github step has no such key, which the check of its keys has said already
  if (kind !== 'github') {
    const artifacts = w.list([...p, 'artifacts'], st.artifacts, `artifacts of '${name}'`);
    artifacts.forEach((a, i) => {
      const bad = badPattern(a);
      if (bad) w.say([...p, 'artifacts', i], 'E106', `artifacts of '${name}': '${a}' ${bad}. Name files in the workspace, like social/**.`);
    });
    if (artifacts.length) step.artifacts = artifacts;
  }
  return {
    id: name,
    title: name,
    phase: name,
    progress: 'show',
    ...(step.github && step.github.action !== 'wait_for_checks' ? { finishing: true } : {}),
    steps: [step],
    gate,
    on: {},
    max_visits: maxTries,
    needs: {},
  };
}

/** ENG-29: where an item asks the person after a "no" with nowhere to go, too many tries, or a technical problem. */
function askStage(): StageDef {
  return {
    id: ASK_STAGE,
    title: 'Your call',
    phase: 'Your call',
    progress: 'hide',
    steps: [{ id: 'your call', kind: 'human', args: [], retry: 0, allow_failure: false, on_restart: 'resume', output: {}, outcomes: ASK_CHOICES, inputs: {} }],
    gate: [],
    on: {},
    max_visits: 'unbounded',
    needs: {},
  };
}

// Reading and validating workflow.yaml (WF-1..WF-15). Errors carry file:line:col.

import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { isMap, LineCounter, parseDocument, type Document } from 'yaml';
import { ExprError, names, parse as parseExpr } from '../expr.ts';
import { isDuration, parseDuration } from '../util/duration.ts';
import { parseLocal, WEEKDAYS } from '../util/schedule.ts';
import { buildV3 } from './v3.ts';
import { PLAYBOOK_NUMBERS } from './types.ts';
import type {
  FactsDef,
  Access,
  HostDef,
  InterviewDef,
  CommandsDef,
  LevelDef,
  RepoDef,
  ActorDef,
  AgentHostDef,
  Command,
  Defaults,
  Diagnostic,
  Edge,
  EdgeTarget,
  GateCond,
  RouteDef,
  ScheduleDef,
  SessionDef,
  SourceDef,
  StageDef,
  StepDef,
  Workflow,
} from './types.ts';

export type Path = (string | number)[];
export type Obj = Record<string, unknown>;

const TOP_KEYS = [
  'version',
  'name',
  'description',
  'templates',
  'variables',
  'sources',
  'actors',
  'adapters',
  'autonomy',
  'limits',
  'security',
  'defaults',
  'workflows',
  'coordinator',
  'naming',
  'stages',
  'repos',
  'hosts',
  'interview',
  'commands',
  'facts',
  'numbers',
  'offer_metrics',
];
/** Keys kept for later versions of tcb; using them now is E900. */
const RESERVED_KEYS = ['plugins', 'hooks', 'triggers', 'secrets', 'schedules', 'teams', 'remotes'];
/** ENG-16: the stage tcb puts before the route when a ticket lacks what the flow needs */
export const INTERVIEW_STAGE = '@interview';
export const INFORM_EVENTS = ['gate_opened', 'blocked', 'step_failed', 'verdict', 'child_question', 'talk_required', 'done'];
export const SPECIAL_TARGETS = ['@start', 'done', 'dropped', 'blocked'];
const BUILTIN_ADAPTERS = ['claude', 'shell', 'mock', 'codex', 'opencode'];

export interface LoadResult {
  workflow?: Workflow;
  diagnostics: Diagnostic[];
  source: string;
}

export class Ctx {
  diags: Diagnostic[] = [];
  doc: Document;
  lc: LineCounter;
  file: string;
  home: string;
  lint: Record<string, string> = {};
  /** lines before the parsed text in its file (an agent file's settings start on line 2) */
  lineOffset: number;
  constructor(doc: Document, lc: LineCounter, file: string, home: string, lineOffset = 0) {
    this.doc = doc;
    this.lc = lc;
    this.file = file;
    this.home = home;
    this.lineOffset = lineOffset;
  }
  pos(path: Path): { line: number; col: number } {
    for (let p = path; p.length >= 0; p = p.slice(0, -1)) {
      const node = p.length ? this.doc.getIn(p, true) : this.doc.contents;
      const range = (node as { range?: [number, number, number] } | undefined)?.range;
      if (range) {
        const { line, col } = this.lc.linePos(range[0]);
        return { line: line + this.lineOffset, col };
      }
      // a key with a null value: find the pair in the parent map
      if (p.length) {
        const parent = p.length > 1 ? this.doc.getIn(p.slice(0, -1), true) : this.doc.contents;
        if (isMap(parent)) {
          const pair = parent.items.find((it) => (it.key as { value?: unknown })?.value === p[p.length - 1]);
          const kr = (pair?.key as { range?: [number, number, number] })?.range;
          if (kr) {
            const { line, col } = this.lc.linePos(kr[0]);
            return { line: line + this.lineOffset, col };
          }
        }
      }
      if (!p.length) break;
    }
    return { line: 1 + this.lineOffset, col: 1 };
  }
  err(path: Path, code: string, message: string) {
    this.diags.push({ code, message: `${path.join('.') || '<root>'}: ${message}`, file: this.file, ...this.pos(path), severity: 'error' });
  }
  /** WF-19: a plain sentence, placed at the path but without the path in the message */
  say(path: Path, code: string, message: string) {
    this.diags.push({ code, message, file: this.file, ...this.pos(path), severity: 'error' });
  }
  warn(path: Path, rule: string, message: string) {
    const level = this.lint[rule] ?? 'warn';
    if (level === 'off') return;
    this.diags.push({
      code: `W:${rule}`,
      message: `${path.join('.')}: ${message}`,
      file: this.file,
      ...this.pos(path),
      severity: level === 'error' ? 'error' : 'warning',
    });
  }
}

export function isObj(v: unknown): v is Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function loadWorkflowFile(home: string, file = 'workflow.yaml'): LoadResult {
  const abs = isAbsolute(file) ? file : resolve(home, file);
  if (!existsSync(abs))
    return {
      diagnostics: [{ code: 'E001', message: `no workflow file at ${abs}`, file: abs, line: 1, col: 1, severity: 'error' }],
      source: '',
    };
  return loadWorkflowText(readFileSync(abs, 'utf8'), home, abs);
}

export function loadWorkflowText(text: string, home: string, file = 'workflow.yaml'): LoadResult {
  const lc = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lc, prettyErrors: false, uniqueKeys: true });
  const ctx = new Ctx(doc, lc, file, home);
  for (const e of doc.errors) {
    const { line, col } = lc.linePos(e.pos[0]);
    ctx.diags.push({ code: 'E100', message: e.message.split('\n')[0], file, line, col, severity: 'error' });
  }
  if (doc.errors.length) return { diagnostics: ctx.diags, source: text };
  const raw = doc.toJS({ maxAliasCount: 100 }) as unknown;
  if (!isObj(raw)) {
    ctx.err([], 'E103', 'the file must be a mapping of keys');
    return { diagnostics: ctx.diags, source: text };
  }
  // WF-19: version 3 has its own reader, and its settings and agents live in files of their own
  if (raw.version === 3) {
    const r = buildV3(raw, ctx, text);
    const errors = r.diagnostics.filter((d) => d.severity === 'error');
    return { workflow: errors.length ? undefined : r.workflow, diagnostics: r.diagnostics, source: r.source };
  }
  const wf = build(raw, ctx);
  const errors = ctx.diags.filter((d) => d.severity === 'error');
  ctx.diags.sort((a, b) => a.line - b.line || a.col - b.col);
  return { workflow: errors.length ? undefined : wf, diagnostics: ctx.diags, source: text };
}

// ---------------------------------------------------------------- helpers

export function str(ctx: Ctx, path: Path, v: unknown, required = false): string | undefined {
  if (v === undefined || v === null) {
    if (required) ctx.err(path, 'E102', 'is required');
    return undefined;
  }
  if (typeof v !== 'string' && typeof v !== 'number') {
    ctx.err(path, 'E103', 'must be a string');
    return undefined;
  }
  return String(v);
}

export function dur(ctx: Ctx, path: Path, v: unknown, fallback: string): string {
  if (v === undefined || v === null) return fallback;
  if (!isDuration(v)) {
    ctx.err(path, 'E105', `'${String(v)}' is not an ISO 8601 duration like PT30M or P2D`);
    return fallback;
  }
  return v as string;
}

export function cmd(ctx: Ctx, path: Path, v: unknown): Command | undefined {
  if (typeof v === 'string') return v;
  if (Array.isArray(v) && v.length && v.every((x) => typeof x === 'string' || typeof x === 'number')) return v.map(String);
  ctx.err(path, 'E103', 'must be a command: an argv list or a shell string');
  return undefined;
}

function homePath(ctx: Ctx, path: Path, v: unknown): string | undefined {
  const s = str(ctx, path, v);
  if (s === undefined) return undefined;
  if (isAbsolute(s) || relative(ctx.home, resolve(ctx.home, s)).startsWith('..')) {
    ctx.err(path, 'E106', `path '${s}' leaves the home folder`);
    return undefined;
  }
  return s;
}

export function expr(ctx: Ctx, path: Path, v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'boolean') return String(v);
  if (typeof v !== 'string') {
    ctx.err(path, 'E103', 'must be an expression string');
    return undefined;
  }
  try {
    const n = parseExpr(v);
    for (const p of names(n)) {
      if (!['item', 'autonomy', 'mode', 'var', 'stage', 'visit', 'carried', 'steps', 'approvals', 'true', 'false'].includes(p[0]) && p.length < 2)
        ctx.warn(path, 'unknown-name', `'${p.join('.')}' is not a known name (item.*, autonomy, mode, var.*, stage, visit, carried.*, <step>.<output>)`);
    }
  } catch (e) {
    ctx.err(path, 'E107', `bad expression: ${(e as ExprError).message}`);
    return undefined;
  }
  return v;
}

export function keys(ctx: Ctx, path: Path, o: Obj, allowed: string[]) {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) ctx.err([...path, k], 'E101', `unknown key '${k}' (allowed: ${allowed.join(', ')})`);
  }
}

export function strList(ctx: Ctx, path: Path, v: unknown): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) {
    ctx.err(path, 'E103', 'must be a list of strings');
    return [];
  }
  return v as string[];
}

export function strMap(ctx: Ctx, path: Path, v: unknown): Record<string, string> {
  if (v === undefined || v === null) return {};
  if (!isObj(v)) {
    ctx.err(path, 'E103', 'must be a mapping');
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) out[k] = String(x);
  return out;
}

/** `${var.x}` substitution in every string, recursively. Runtime `${TCB_*}` stay as they are. */
function substitute(v: unknown, vars: Obj, ctx: Ctx, path: Path): unknown {
  if (typeof v === 'string') {
    const whole = /^\$\{var\.([\w.-]+)\}$/.exec(v);
    if (whole) {
      const val = lookupVar(vars, whole[1]);
      if (val === undefined) ctx.err(path, 'E104', `unknown variable var.${whole[1]}`);
      return val;
    }
    return v.replace(/\$\{var\.([\w.-]+)\}/g, (_, k: string) => {
      const val = lookupVar(vars, k);
      if (val === undefined) ctx.err(path, 'E104', `unknown variable var.${k}`);
      return String(val ?? '');
    });
  }
  if (Array.isArray(v)) return v.map((x, i) => substitute(x, vars, ctx, [...path, i]));
  if (isObj(v)) {
    const out: Obj = {};
    for (const [k, x] of Object.entries(v)) out[k] = substitute(x, vars, ctx, [...path, k]);
    return out;
  }
  return v;
}

function lookupVar(vars: Obj, dotted: string): unknown {
  let cur: unknown = vars;
  for (const p of dotted.split('.')) cur = isObj(cur) ? cur[p] : undefined;
  return cur;
}

/** `extends: <template>` (WF-4); local keys win, mappings merge one level deep. */
function applyTemplates(v: unknown, templates: Obj, ctx: Ctx, path: Path, depth = 0): unknown {
  if (Array.isArray(v)) return v.map((x, i) => applyTemplates(x, templates, ctx, [...path, i], depth));
  if (!isObj(v)) return v;
  let base: Obj = {};
  const ext = v.extends;
  if (ext !== undefined) {
    const names = Array.isArray(ext) ? ext : [ext];
    for (const n of names) {
      const t = templates[String(n)];
      if (!isObj(t)) ctx.err([...path, 'extends'], 'E104', `unknown template '${String(n)}'`);
      else if (depth > 8) ctx.err([...path, 'extends'], 'E104', 'templates extend each other in a loop');
      else base = merge(base, applyTemplates(t, templates, ctx, path, depth + 1) as Obj);
    }
  }
  const own: Obj = {};
  for (const [k, x] of Object.entries(v)) if (k !== 'extends') own[k] = applyTemplates(x, templates, ctx, [...path, k], depth);
  return merge(base, own);
}

function merge(a: Obj, b: Obj): Obj {
  const out: Obj = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = isObj(v) && isObj(out[k]) ? { ...(out[k] as Obj), ...v } : v;
  return out;
}

// ---------------------------------------------------------------- build

function build(raw0: Obj, ctx: Ctx): Workflow {
  for (const k of Object.keys(raw0)) {
    if (RESERVED_KEYS.includes(k)) ctx.err([k], 'E900', `'${k}' is reserved for a later version of tcb`);
    else if (k === 'global') ctx.err([k], 'E101', "the global agent was removed: drive tcb from any shell or Claude session with the tcb CLI ('tcb guide')");
    else if (!TOP_KEYS.includes(k)) ctx.err([k], 'E101', `unknown top-level key '${k}'`);
  }
  const version = raw0.version;
  if (version === undefined) ctx.err(['version'], 'E102', 'is required (1, 2 or 3)');
  else if (version !== 1 && version !== 2) ctx.err(['version'], 'E103', 'must be 1, 2 or 3');
  const vars = isObj(raw0.variables) ? raw0.variables : {};
  const templates = isObj(raw0.templates) ? raw0.templates : {};
  const raw = applyTemplates(substitute(raw0, vars, ctx, []), templates, ctx, []) as Obj;
  if (version === 1) shimV1(raw);

  const defaultsRaw = isObj(raw.defaults) ? raw.defaults : {};
  ctx.lint = strMap(ctx, ['defaults', 'lint'], defaultsRaw.lint) as Record<string, string>;

  const name = str(ctx, ['name'], raw.name, true) ?? '';
  const autonomy = buildAutonomy(ctx, raw.autonomy);
  const defaults = buildDefaults(ctx, defaultsRaw);
  const security = buildSecurity(ctx, raw.security);
  const limitsRaw = isObj(raw.limits) ? raw.limits : {};
  keys(ctx, ['limits'], limitsRaw, ['max_running_sessions', 'max_live_coordinators', 'finishing_slots', 'waiting_agents']);
  const waiting = limitsRaw.waiting_agents;
  if (waiting !== undefined && !(Number.isInteger(waiting) && (waiting as number) >= 0)) ctx.err(['limits', 'waiting_agents'], 'E103', 'must be a whole number, 0 or more');
  const limits = {
    max_running_sessions: Number(limitsRaw.max_running_sessions ?? 4),
    max_live_coordinators: Number(limitsRaw.max_live_coordinators ?? 8),
    finishing_slots: Number(limitsRaw.finishing_slots ?? 1),
    // left out when not given, so an update alone makes no new version of the flow
    ...(waiting === undefined ? {} : { waiting_agents: Number(waiting) }),
  };

  const adapters: Workflow['adapters'] = {};
  if (isObj(raw.adapters))
    for (const [id, a] of Object.entries(raw.adapters)) {
      if (!isObj(a)) {
        ctx.err(['adapters', id], 'E103', 'must be a mapping');
        continue;
      }
      keys(ctx, ['adapters', id], a, ['command', 'extra_args', 'env', 'prompt_patterns']);
      adapters[id] = {
        command: a.command === undefined ? undefined : cmd(ctx, ['adapters', id, 'command'], a.command),
        extra_args: strList(ctx, ['adapters', id, 'extra_args'], a.extra_args),
        env: strMap(ctx, ['adapters', id, 'env'], a.env),
        prompt_patterns: strList(ctx, ['adapters', id, 'prompt_patterns'], a.prompt_patterns),
      };
    }

  const actors = buildActors(ctx, raw.actors, adapters, security, autonomy.levels);
  const sources = buildSources(ctx, raw.sources, autonomy.levels);
  const facts = buildFacts(ctx, raw.facts);
  const stages = buildStages(ctx, raw.stages, actors, defaults);
  const stands_for = strMap(ctx, ['numbers'], raw.numbers);
  for (const [name, metric] of Object.entries(stands_for)) if (!isPlaybookNumber(metric)) ctx.err(['numbers', name], 'E103', `'${metric}' is not one of ${PLAYBOOK_NUMBERS.join(', ')}`);
  const workflows = buildRoutes(ctx, raw.workflows, stages);
  for (const s of Object.values(sources))
    if (s.workflow && !workflows.some((w) => w.id === s.workflow))
      ctx.err(['sources', s.id, 'workflow'], 'E104', `unknown workflow '${s.workflow}'`);

  const coordinator = raw.coordinator === undefined ? undefined : buildHost(ctx, 'coordinator', raw.coordinator, actors);
  if (version === 2 && !coordinator) ctx.err(['coordinator'], 'E102', 'is required in version 2');
  const naming = buildNaming(ctx, raw.naming);
  lintWorkflow(ctx, stages, workflows);
  const hosts = buildHosts(ctx, raw.hosts);
  const repos = buildRepos(ctx, raw.repos, hosts);
  const commands = buildCommands(ctx, raw.commands);
  const interview = buildInterview(ctx, raw.interview, stages, actors, coordinator, commands);
  if (interview) stages[INTERVIEW_STAGE] = interviewStage(interview);
  // WF-16: what a level passes must be an approval id or a stage id with an approval
  const approvals = new Set<string>();
  for (const st of Object.values(stages))
    for (const g of st.gate)
      if (g.kind === 'approval') {
        approvals.add(g.id);
        approvals.add(st.id);
      }
  for (const [lv, d] of Object.entries(autonomy.defs))
    if (Array.isArray(d.passes))
      for (const id of d.passes) if (!approvals.has(id)) ctx.err(['autonomy', 'levels', lv, 'passes'], 'E104', `'${id}' is not an approval id or a stage with an approval`);

  return {
    version: (version === 1 ? 1 : 2) as 1 | 2,
    name,
    description: str(ctx, ['description'], raw.description),
    variables: vars,
    sources,
    facts,
    stands_for,
    ...(bool(ctx, ['offer_metrics'], raw.offer_metrics) ? { offer_metrics: true as const } : {}),
    actors,
    adapters,
    autonomy,
    limits,
    security,
    defaults,
    workflows,
    coordinator,
    naming,
    stages,
    repos,
    hosts,
    interview,
    commands,
  };
}

/** ENG-18: the command modes the person picks from and the default. */
function buildCommands(ctx: Ctx, v: unknown): CommandsDef {
  const out: CommandsDef = { modes: {}, ask: false };
  if (v === undefined) return out;
  if (!isObj(v)) {
    ctx.err(['commands'], 'E103', 'must be a mapping {modes, default, ask}');
    return out;
  }
  keys(ctx, ['commands'], v, ['modes', 'default', 'ask']);
  if (v.modes !== undefined && !isObj(v.modes)) ctx.err(['commands', 'modes'], 'E103', 'must be a mapping of mode ids');
  for (const [id, m] of Object.entries(isObj(v.modes) ? v.modes : {})) {
    const p = ['commands', 'modes', id];
    if (!isObj(m)) {
      ctx.err(p, 'E103', 'must be a mapping {description, allow}');
      continue;
    }
    keys(ctx, p, m, ['description', 'allow']);
    const allow = m.allow === '*' ? '*' : strList(ctx, [...p, 'allow'], m.allow);
    out.modes[id] = { description: str(ctx, [...p, 'description'], m.description) ?? id, allow };
  }
  const ids = Object.keys(out.modes);
  out.default = str(ctx, ['commands', 'default'], v.default);
  if (out.default && !out.modes[out.default]) ctx.err(['commands', 'default'], 'E104', `unknown mode '${out.default}' (modes: ${ids.join(', ') || 'none'})`);
  if (ids.length && !out.default) ctx.err(['commands', 'default'], 'E102', 'is required when modes are listed');
  out.ask = bool(ctx, ['commands', 'ask'], v.ask, ids.length > 1);
  if (out.ask && ids.length < 2) ctx.err(['commands', 'ask'], 'E103', 'needs at least two modes to choose from');
  return out;
}

/** REPO-2 */
function buildHosts(ctx: Ctx, v: unknown): Record<string, HostDef> {
  const out: Record<string, HostDef> = {};
  if (v === undefined) return out;
  if (!isObj(v)) {
    ctx.err(['hosts'], 'E103', 'must be a mapping of host ids');
    return out;
  }
  for (const [id, h] of Object.entries(v)) {
    const p = ['hosts', id];
    if (!isObj(h)) {
      ctx.err(p, 'E103', 'must be a mapping {kind, url}');
      continue;
    }
    keys(ctx, p, h, ['kind', 'url']);
    const kind = str(ctx, [...p, 'kind'], h.kind, true);
    if (kind && kind !== 'github') ctx.err([...p, 'kind'], 'E111', `host kind '${kind}' is not supported yet (only github)`);
    const url = str(ctx, [...p, 'url'], h.url) ?? (kind === 'github' ? 'https://github.com' : '');
    out[id] = { id, kind: 'github', url };
  }
  return out;
}

/** REPO-1 */
function buildRepos(ctx: Ctx, v: unknown, hosts: Record<string, HostDef>): Record<string, RepoDef> {
  const out: Record<string, RepoDef> = {};
  if (v === undefined) return out;
  if (!isObj(v)) {
    ctx.err(['repos'], 'E103', 'must be a mapping of repository names');
    return out;
  }
  for (const [id, r] of Object.entries(v)) {
    const p = ['repos', id];
    if (!isObj(r)) {
      ctx.err(p, 'E103', 'must be a mapping {remote | path, base_branch}');
      continue;
    }
    keys(ctx, p, r, ['remote', 'path', 'base_branch', 'setup']);
    const remote = str(ctx, [...p, 'remote'], r.remote);
    const path = str(ctx, [...p, 'path'], r.path);
    if (!!remote === !!path) ctx.err(p, 'E102', 'needs exactly one of remote or path');
    if (remote) {
      const m = /^([\w.-]+):([\w.-]+\/[\w.-]+)$/.exec(remote);
      if (!m) ctx.err([...p, 'remote'], 'E103', 'must be <host>:<owner>/<name>, like github:octo/shop');
      else if (m[1] !== 'github' && !hosts[m[1]]) ctx.err([...p, 'remote'], 'E104', `unknown host '${m[1]}'`);
    }
    const setup = r.setup === undefined ? undefined : strList(ctx, [...p, 'setup'], r.setup);
    out[id] = { id, remote, path, base_branch: str(ctx, [...p, 'base_branch'], r.base_branch), ...(setup?.length ? { setup } : {}) };
  }
  return out;
}

/** ENG-16: the interview runs only when a stage has needs, or the person picks the command mode (ENG-18). */
function buildInterview(
  ctx: Ctx,
  v: unknown,
  stages: Record<string, StageDef>,
  actors: Record<string, ActorDef>,
  coordinator: AgentHostDef | undefined,
  commands: CommandsDef,
): InterviewDef | undefined {
  const o = isObj(v) ? v : {};
  if (v !== undefined && !isObj(v)) ctx.err(['interview'], 'E103', 'must be a mapping {actor, prompt, max_visits}');
  keys(ctx, ['interview'], o, ['actor', 'prompt', 'max_visits']);
  const actor = str(ctx, ['interview', 'actor'], o.actor) ?? coordinator?.actor;
  if (o.actor !== undefined && actor && actors[actor]?.kind !== 'agent') ctx.err(['interview', 'actor'], 'E104', `'${actor}' is not an agent actor`);
  let prompt: string | undefined;
  if (o.prompt !== undefined) {
    prompt = homePath(ctx, ['interview', 'prompt'], o.prompt);
    if (prompt && !existsSync(resolve(ctx.home, prompt))) ctx.err(['interview', 'prompt'], 'E104', `prompt file '${prompt}' does not exist`);
  }
  const mv = o.max_visits ?? 3;
  if (!(Number.isInteger(mv) && (mv as number) > 0)) ctx.err(['interview', 'max_visits'], 'E103', 'must be a positive integer');
  const needy = Object.values(stages).find((s) => Object.keys(s.needs).length);
  if (!needy && !commands.ask) return undefined;
  if (!actor) {
    const why = needy ? `stage '${needy.id}' has needs` : 'commands.ask is on';
    ctx.err(['interview'], 'E102', `${why}, so an interview actor is required: set interview.actor or a coordinator`);
    return undefined;
  }
  return { actor, prompt, max_visits: Number(mv) };
}

export function interviewStage(iv: InterviewDef): StageDef {
  return {
    id: INTERVIEW_STAGE,
    title: 'Interview',
    phase: 'Interview',
    progress: 'show',
    steps: [
      {
        id: 'interview',
        kind: 'agent',
        actor: iv.actor,
        session: { context: 'fresh' },
        args: [],
        retry: 0,
        allow_failure: false,
        on_restart: 'resume',
        output: { fields: INTERVIEW_STAGE },
        inputs: {},
      },
    ],
    gate: [],
    on: {},
    max_visits: iv.max_visits,
    needs: {},
  };
}

/** WF-2: version 1 had no coordinator and no session context. */
function shimV1(raw: Obj) {
  const actors = isObj(raw.actors) ? raw.actors : {};
  const firstAgent = Object.entries(actors).find(([, a]) => isObj(a) && (a.adapter !== undefined || a.model !== undefined))?.[0];
  if (firstAgent && raw.coordinator === undefined) raw.coordinator = { actor: firstAgent, prompt: '' };
  const d = (raw.defaults = isObj(raw.defaults) ? raw.defaults : {}) as Obj;
  const s = (d.session = isObj(d.session) ? d.session : {}) as Obj;
  if (s.context === undefined) s.context = 'fresh';
}

function buildAutonomy(ctx: Ctx, v: unknown): Workflow['autonomy'] {
  const a = isObj(v) ? v : {};
  keys(ctx, ['autonomy'], a, ['levels', 'default', 'raise_after_start']);
  // WF-16: a mapping `<level>: {description, passes}` (lowest first), or a plain list of names
  const defs: Record<string, LevelDef> = {};
  let levels: string[];
  if (a.levels === undefined) levels = ['a1', 'a2', 'a3', 'a4'];
  else if (isObj(a.levels)) {
    levels = Object.keys(a.levels);
    for (const [lv, d0] of Object.entries(a.levels)) {
      const p = ['autonomy', 'levels', lv];
      const d = d0 === null || d0 === undefined ? {} : d0;
      if (!isObj(d)) {
        ctx.err(p, 'E103', 'must be a mapping {description, passes}');
        continue;
      }
      keys(ctx, p, d, ['description', 'passes']);
      const passes = d.passes === '*' ? '*' : d.passes === undefined ? [] : strList(ctx, [...p, 'passes'], d.passes);
      defs[lv] = { description: str(ctx, [...p, 'description'], d.description), passes };
    }
  } else levels = strList(ctx, ['autonomy', 'levels'], a.levels);
  for (const lv of levels) defs[lv] ??= { passes: [] };
  const def = str(ctx, ['autonomy', 'default'], a.default) ?? levels[0] ?? 'a1';
  if (levels.length && !levels.includes(def)) ctx.err(['autonomy', 'default'], 'E104', `'${def}' is not one of the levels`);
  const raise = a.raise_after_start ?? 'allow';
  if (raise !== 'allow' && raise !== 'refuse') ctx.err(['autonomy', 'raise_after_start'], 'E103', 'must be allow or refuse');
  return { levels, defs, default: def, raise_after_start: raise as 'allow' | 'refuse' };
}

function buildSession(ctx: Ctx, path: Path, v: unknown): SessionDef | undefined {
  if (v === undefined || v === null) return undefined;
  if (!isObj(v)) {
    ctx.err(path, 'E103', 'must be a mapping');
    return undefined;
  }
  keys(ctx, path, v, ['context', 'talk', 'complete', 'available']);
  let context: SessionDef['context'] = 'fresh';
  const c = v.context;
  if (c === 'fresh' || c === 'continue') context = c;
  else if (isObj(c) && typeof c.resume === 'string') context = { resume: c.resume };
  else if (typeof c === 'string' && c.startsWith('resume ')) context = { resume: c.slice(7).trim() };
  else if (c === undefined) ctx.err([...path, 'context'], 'E102', 'is required: fresh, continue or {resume: <step>}');
  else ctx.err([...path, 'context'], 'E103', 'must be fresh, continue or {resume: <step>}');
  if (v.talk !== undefined && v.talk !== 'required') ctx.err([...path, 'talk'], 'E103', 'must be required');
  if (v.complete !== undefined && v.complete !== 'person') ctx.err([...path, 'complete'], 'E103', 'must be person');
  const avail = isObj(v.available) ? v.available : undefined;
  return {
    context,
    talk: v.talk === 'required' ? 'required' : undefined,
    complete: v.complete === 'person' ? 'person' : undefined,
    available_until: avail ? dur(ctx, [...path, 'available', 'until'], avail.until, 'PT1H') : undefined,
  };
}

export function buildDefaults(ctx: Ctx, d: Obj): Defaults {
  keys(ctx, ['defaults'], d, [
    'session',
    'retry',
    'retries',
    'timeout',
    'timeouts',
    'idle_timeout',
    'max_visits',
    'visit_caps',
    'workspace',
    'repo',
    'base_branch',
    'shell',
    'lint',
    'person_quiet',
    'output_nudges',
    'cancel_grace',
  ]);
  const ws = d.workspace ?? 'worktree';
  if (ws !== 'worktree' && ws !== 'none') ctx.err(['defaults', 'workspace'], 'E103', 'must be worktree or none');
  const mv = d.max_visits ?? d.visit_caps ?? 'unbounded';
  return {
    session: buildSession(ctx, ['defaults', 'session'], d.session),
    retry: Number(d.retry ?? d.retries ?? 0),
    timeout: dur(ctx, ['defaults', 'timeout'], d.timeout ?? d.timeouts, 'PT2H'),
    idle_timeout: dur(ctx, ['defaults', 'idle_timeout'], d.idle_timeout, 'PT10M'),
    max_visits: mv === 'unbounded' ? 'unbounded' : Number(mv),
    workspace: ws as 'worktree' | 'none',
    repo: str(ctx, ['defaults', 'repo'], d.repo),
    base_branch: str(ctx, ['defaults', 'base_branch'], d.base_branch) ?? 'main',
    shell: str(ctx, ['defaults', 'shell'], d.shell) ?? '/bin/sh',
    lint: ctx.lint as Defaults['lint'],
    person_quiet: dur(ctx, ['defaults', 'person_quiet'], d.person_quiet, 'PT60S'),
    output_nudges: Number(d.output_nudges ?? 2),
    cancel_grace: dur(ctx, ['defaults', 'cancel_grace'], d.cancel_grace, 'PT10S'),
  };
}

export function bool(ctx: Ctx, path: Path, v: unknown, fallback = false): boolean {
  if (v === undefined) return fallback;
  if (typeof v !== 'boolean') ctx.err(path, 'E103', 'must be true or false');
  return v === true;
}

export function buildSecurity(ctx: Ctx, v: unknown): Workflow['security'] {
  const s = isObj(v) ? v : {};
  keys(ctx, ['security'], s, ['unsafe_agent_args', 'env_deny', 'agent_disallowed_commands', 'agent_allowed_commands', 'allow_push', 'pretrust_workspaces', 'agent_access', 'sandbox', 'personal_setup']);
  const aa = isObj(s.agent_access) ? s.agent_access : {};
  if (s.agent_access !== undefined && !isObj(s.agent_access)) ctx.err(['security', 'agent_access'], 'E103', 'must be a mapping {push, network, secrets}');
  keys(ctx, ['security', 'agent_access'], aa, ['push', 'network', 'secrets']);
  if (s.allow_push !== undefined) ctx.err(['security', 'allow_push'], 'E108', 'pushing is set per actor: give the actor that may push `push: true` (SAF-5)');
  const sb = isObj(s.sandbox) ? s.sandbox : {};
  if (s.sandbox !== undefined && !isObj(s.sandbox)) ctx.err(['security', 'sandbox'], 'E103', 'must be a mapping {agents, write, hide}');
  keys(ctx, ['security', 'sandbox'], sb, ['agents', 'write', 'hide']);
  const u = s.unsafe_agent_args ?? 'refuse';
  if (u !== 'refuse' && u !== 'allow') ctx.err(['security', 'unsafe_agent_args'], 'E103', 'must be refuse or allow');
  return {
    unsafe_agent_args: u as 'refuse' | 'allow',
    env_deny: s.env_deny === undefined ? ['*TOKEN*', '*SECRET*', '*PASSWORD*', '*_KEY', 'AWS_*'] : strList(ctx, ['security', 'env_deny'], s.env_deny),
    agent_disallowed_commands: strList(ctx, ['security', 'agent_disallowed_commands'], s.agent_disallowed_commands),
    agent_allowed_commands: strList(ctx, ['security', 'agent_allowed_commands'], s.agent_allowed_commands),
    pretrust_workspaces: s.pretrust_workspaces !== false,
    // WF-47: left out when off, so an update alone makes no new version of the flow
    ...(bool(ctx, ['security', 'personal_setup'], s.personal_setup) ? { personal_setup: true as const } : {}),
    agent_access: {
      push: bool(ctx, ['security', 'agent_access', 'push'], aa.push),
      network: bool(ctx, ['security', 'agent_access', 'network'], aa.network),
      secrets: bool(ctx, ['security', 'agent_access', 'secrets'], aa.secrets),
    },
    sandbox: {
      agents: bool(ctx, ['security', 'sandbox', 'agents'], sb.agents),
      write: strList(ctx, ['security', 'sandbox', 'write'], sb.write),
      hide: strList(ctx, ['security', 'sandbox', 'hide'], sb.hide),
    },
  };
}

/** SAF-6: an actor's own push/network/secrets keys, else security.agent_access. */
function access(ctx: Ctx, p: Path, a: Obj, security: Workflow['security']): Access {
  const d = security.agent_access;
  return { push: bool(ctx, [...p, 'push'], a.push, d.push), network: bool(ctx, [...p, 'network'], a.network, d.network), secrets: bool(ctx, [...p, 'secrets'], a.secrets, d.secrets) };
}

export const UNSAFE_AGENT_ARGS = ['--dangerously-skip-permissions', '--allow-dangerously-skip-permissions', '--yolo'];

function buildActors(
  ctx: Ctx,
  v: unknown,
  adapters: Workflow['adapters'],
  security: Workflow['security'],
  levels: string[],
): Record<string, ActorDef> {
  const out: Record<string, ActorDef> = {};
  if (!isObj(v) || !Object.keys(v).length) {
    ctx.err(['actors'], 'E102', 'at least one actor is required');
    return out;
  }
  for (const [id, a] of Object.entries(v)) {
    const p = ['actors', id];
    if (!isObj(a)) {
      ctx.err(p, 'E103', 'must be a mapping');
      continue;
    }
    if (a.human === true) {
      keys(ctx, p, a, ['human', 'description']);
      out[id] = { id, kind: 'human', description: str(ctx, [...p, 'description'], a.description) };
    } else if (a.run !== undefined) {
      keys(ctx, p, a, ['run', 'timeout', 'idempotent', 'writes', 'env', 'push', 'network', 'secrets']);
      const run = cmd(ctx, [...p, 'run'], a.run);
      out[id] = {
        id,
        kind: 'script',
        run: run ?? [],
        timeout: dur(ctx, [...p, 'timeout'], a.timeout, 'PT30M'),
        idempotent: a.idempotent === true,
        writes: a.writes === undefined ? undefined : strList(ctx, [...p, 'writes'], a.writes),
        env: strMap(ctx, [...p, 'env'], a.env),
        ...access(ctx, p, a, security),
      };
    } else if (a.adapter !== undefined || a.model !== undefined || a.command !== undefined || a.mock !== undefined) {
      keys(ctx, p, a, ['adapter', 'model', 'permissions', 'args', 'per_level', 'command', 'mock', 'writes', 'env', 'push', 'network', 'secrets', 'keep_env', 'sandbox', 'personal_setup']);
      const adapter = str(ctx, [...p, 'adapter'], a.adapter) ?? 'claude';
      if (!BUILTIN_ADAPTERS.includes(adapter) && !adapters[adapter])
        ctx.err([...p, 'adapter'], 'E104', `unknown adapter '${adapter}'`);
      const perms = a.permissions ?? 'read_only';
      if (!['read_only', 'review', 'edit', 'auto'].includes(perms as string))
        ctx.err([...p, 'permissions'], 'E103', 'must be read_only, review, edit or auto');
      const args = strList(ctx, [...p, 'args'], a.args);
      const perLevel: Record<string, Obj> = isObj(a.per_level) ? (a.per_level as Record<string, Obj>) : {};
      for (const lv of Object.keys(perLevel)) if (!levels.includes(lv)) ctx.err([...p, 'per_level', lv], 'E104', `'${lv}' is not an autonomy level`);
      const allArgs = [...args, ...Object.values(perLevel).flatMap((x) => (Array.isArray(x?.args) ? (x.args as string[]) : []))];
      if (security.unsafe_agent_args === 'refuse')
        for (const u of allArgs.filter((x) => UNSAFE_AGENT_ARGS.includes(x)))
          ctx.err([...p, 'args'], 'E109', `unsafe agent argument '${u}' is refused (security.unsafe_agent_args)`);
      out[id] = {
        id,
        kind: 'agent',
        adapter,
        model: str(ctx, [...p, 'model'], a.model),
        permissions: perms as 'read_only' | 'review' | 'edit' | 'auto',
        args,
        per_level: perLevel as never,
        command: a.command === undefined ? undefined : cmd(ctx, [...p, 'command'], a.command),
        mock: a.mock === undefined ? undefined : homePath(ctx, [...p, 'mock'], a.mock),
        writes: a.writes === undefined ? undefined : strList(ctx, [...p, 'writes'], a.writes),
        env: strMap(ctx, [...p, 'env'], a.env),
        ...access(ctx, p, a, security),
        keep_env: strList(ctx, [...p, 'keep_env'], a.keep_env),
        sandbox: bool(ctx, [...p, 'sandbox'], a.sandbox, security.sandbox.agents),
        ...(bool(ctx, [...p, 'personal_setup'], a.personal_setup, !!security.personal_setup) ? { personal_setup: true as const } : {}),
      };
    } else ctx.err(p, 'E103', 'cannot tell the actor kind: give adapter/model (agent), run (script) or human: true');
  }
  return out;
}

function buildSources(ctx: Ctx, v: unknown, levels: string[]): Record<string, SourceDef> {
  const out: Record<string, SourceDef> = {};
  if (!isObj(v) || !Object.keys(v).length) {
    ctx.err(['sources'], 'E102', 'at least one source is required');
    return out;
  }
  for (const [id, s] of Object.entries(v)) {
    const p = ['sources', id];
    if (!isObj(s)) {
      ctx.err(p, 'E103', 'must be a mapping');
      continue;
    }
    keys(ctx, p, s, [
      'kind',
      'title',
      'description',
      'choose',
      'path',
      'module',
      'options',
      'autonomy_from',
      'require_autonomy',
      'accept',
      'accept_reason',
      'defaults',
      'branch',
      'actor_overrides',
      'workflow',
      'poll',
      'every',
      'start',
      'days',
      'at',
      'item',
    ]);
    const kind = s.kind;
    if (kind !== 'manual' && kind !== 'mock' && kind !== 'plugin' && kind !== 'schedule') {
      ctx.err([...p, 'kind'], 'E103', 'must be manual, mock, plugin or schedule');
      continue;
    }
    if (kind !== 'schedule')
      for (const k of ['every', 'start', 'days', 'at', 'item']) if (s[k] !== undefined) ctx.err([...p, k], 'E103', `only a schedule source has '${k}'`);
    if (kind !== 'manual' && s.choose !== undefined) ctx.err([...p, 'choose'], 'E103', "only a manual source has 'choose'");
    const choose = s.choose === undefined ? ['repo', 'autonomy'] : strList(ctx, [...p, 'choose'], s.choose);
    for (const c of choose) if (c !== 'repo' && c !== 'autonomy') ctx.err([...p, 'choose'], 'E103', `'${c}' is not repo or autonomy`);
    if (kind === 'mock' && typeof s.path !== 'string') ctx.err([...p, 'path'], 'E102', 'a mock source needs a path glob');
    if (kind === 'plugin' && typeof s.module !== 'string') ctx.err([...p, 'module'], 'E102', 'a plugin source needs a module');
    const poll = s.poll === undefined ? undefined : dur(ctx, [...p, 'poll'], s.poll, '');
    if (poll && (kind === 'manual' || kind === 'schedule')) ctx.err([...p, 'poll'], 'E103', `a ${kind} source has nothing to poll`);
    else if (poll && parseDuration(poll) < 60_000) ctx.err([...p, 'poll'], 'E111', 'poll must be at least PT1M');
    const af = isObj(s.autonomy_from) ? s.autonomy_from : undefined;
    if (af?.label !== undefined)
      try {
        new RegExp(String(af.label));
      } catch {
        ctx.err([...p, 'autonomy_from', 'label'], 'E103', 'is not a valid regex');
      }
    const d = isObj(s.defaults) ? s.defaults : {};
    out[id] = {
      id,
      kind,
      title: str(ctx, [...p, 'title'], s.title),
      description: str(ctx, [...p, 'description'], s.description),
      choose: choose as SourceDef['choose'],
      path: kind === 'mock' ? homePath(ctx, [...p, 'path'], s.path) : undefined,
      module: kind === 'plugin' ? homePath(ctx, [...p, 'module'], s.module) : undefined,
      options: isObj(s.options) ? s.options : undefined,
      autonomy_from: af ? { label: af.label as string | undefined, field: af.field as string | undefined } : undefined,
      require_autonomy: s.require_autonomy === true,
      accept: expr(ctx, [...p, 'accept'], s.accept),
      accept_reason: str(ctx, [...p, 'accept_reason'], s.accept_reason),
      defaults: {
        repo: d.repo as string | undefined,
        base_branch: d.base_branch as string | undefined,
        priority: d.priority as number | undefined,
        labels: d.labels === undefined ? undefined : strList(ctx, [...p, 'defaults', 'labels'], d.labels),
      },
      branch: str(ctx, [...p, 'branch'], s.branch) ?? 'tcb/{id}-{slug}',
      actor_overrides: strMap(ctx, [...p, 'actor_overrides'], s.actor_overrides) as Record<string, 'mock'>,
      workflow: str(ctx, [...p, 'workflow'], s.workflow),
      poll: poll || undefined,
      schedule: kind === 'schedule' ? buildSchedule(ctx, p, s, levels) : undefined,
    };
  }
  return out;
}

export const isPlaybookNumber = (name: string) => (PLAYBOOK_NUMBERS as readonly string[]).includes(name);

/** WF-36: plugins that bring in facts from outside: a module, its options and how often to ask. */
function buildFacts(ctx: Ctx, v: unknown): Record<string, FactsDef> {
  const out: Record<string, FactsDef> = {};
  if (v === undefined || v === null) return out;
  if (!isObj(v)) {
    ctx.err(['facts'], 'E103', 'must be a mapping');
    return out;
  }
  for (const [id, f] of Object.entries(v)) {
    const p = ['facts', id];
    if (!isObj(f)) {
      ctx.err(p, 'E103', 'must be a mapping');
      continue;
    }
    keys(ctx, p, f, ['title', 'module', 'options', 'poll']);
    if (typeof f.module !== 'string') ctx.err([...p, 'module'], 'E102', 'facts need the module of a plugin');
    const every = f.poll === undefined ? 'PT15M' : dur(ctx, [...p, 'poll'], f.poll, 'PT15M');
    if (parseDuration(every) < 60_000) ctx.err([...p, 'poll'], 'E111', 'poll must be at least PT1M');
    out[id] = { id, title: str(ctx, [...p, 'title'], f.title), module: homePath(ctx, [...p, 'module'], f.module) ?? '', options: isObj(f.options) ? f.options : undefined, every };
  }
  return out;
}

/** WF-18: `every` [+ `start`] or `days` + `at`, and the item to create. */
function buildSchedule(ctx: Ctx, p: Path, s: Obj, levels: string[]): ScheduleDef {
  const every = s.every === undefined ? undefined : dur(ctx, [...p, 'every'], s.every, '');
  if (every && parseDuration(every) < 60_000) ctx.err([...p, 'every'], 'E111', 'every must be at least PT1M');
  const start = str(ctx, [...p, 'start'], s.start);
  if (start !== undefined && (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(start) || Number.isNaN(parseLocal(start))))
    ctx.err([...p, 'start'], 'E103', `'${start}' is not a local date and time like 2026-01-05T09:00`);
  const days = s.days === undefined ? undefined : strList(ctx, [...p, 'days'], s.days);
  for (const d of days ?? []) if (!WEEKDAYS.includes(d)) ctx.err([...p, 'days'], 'E103', `'${d}' is not a weekday (${WEEKDAYS.join(', ')})`);
  if (days && !days.length) ctx.err([...p, 'days'], 'E102', 'lists at least one weekday');
  const at = str(ctx, [...p, 'at'], s.at);
  if (at !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) ctx.err([...p, 'at'], 'E103', `'${at}' is not a time like 09:00`);
  if (s.every !== undefined && (days || at !== undefined)) ctx.err(p, 'E103', 'a schedule has either every or days and at, not both');
  else if (s.every === undefined && !(days && at !== undefined)) ctx.err(p, 'E102', 'a schedule source needs every, or days and at');
  if (start !== undefined && s.every === undefined) ctx.err([...p, 'start'], 'E103', 'start goes with every');
  const ip = [...p, 'item'];
  const it = isObj(s.item) ? s.item : {};
  if (!isObj(s.item)) ctx.err(ip, 'E102', 'a schedule source needs the item to create: {title, repo, labels, autonomy}');
  else keys(ctx, ip, it, ['title', 'repo', 'base_branch', 'labels', 'autonomy', 'fields']);
  const autonomy = str(ctx, [...ip, 'autonomy'], it.autonomy);
  if (autonomy !== undefined && !levels.includes(autonomy)) ctx.err([...ip, 'autonomy'], 'E104', `'${autonomy}' is not an autonomy level`);
  if (it.fields !== undefined && !isObj(it.fields)) ctx.err([...ip, 'fields'], 'E103', 'must be a mapping');
  return {
    every: every || undefined,
    start,
    days,
    at,
    item: {
      title: (isObj(s.item) ? str(ctx, [...ip, 'title'], it.title, true) : undefined) ?? '',
      repo: str(ctx, [...ip, 'repo'], it.repo),
      base_branch: str(ctx, [...ip, 'base_branch'], it.base_branch),
      labels: strList(ctx, [...ip, 'labels'], it.labels),
      autonomy,
      fields: isObj(it.fields) ? it.fields : {},
    },
  };
}

function buildEdge(ctx: Ctx, path: Path, v: unknown, stageIds: Set<string>): Edge | undefined {
  const target = (p: Path, t: unknown): EdgeTarget | undefined => {
    if (typeof t === 'string') return checkTarget(p, { to: t, carry: {} });
    if (isObj(t)) {
      keys(ctx, p, t, ['to', 'carry', 'reset_visits', 'if']);
      const to = str(ctx, [...p, 'to'], t.to, true);
      if (!to) return undefined;
      const rv = t.reset_visits;
      return checkTarget(p, {
        to,
        carry: strMap(ctx, [...p, 'carry'], t.carry),
        reset_visits: rv === undefined ? undefined : Array.isArray(rv) ? strList(ctx, [...p, 'reset_visits'], rv) : rv === true,
      });
    }
    ctx.err(p, 'E103', 'must be a target stage, {to, carry, reset_visits} or a list of {if, to}');
    return undefined;
  };
  const checkTarget = (p: Path, t: EdgeTarget) => {
    if (!SPECIAL_TARGETS.includes(t.to) && !stageIds.has(t.to)) ctx.err(p, 'E104', `unknown target '${t.to}'`);
    return t;
  };
  if (Array.isArray(v)) {
    const branches: (EdgeTarget & { if?: string })[] = [];
    v.forEach((b, i) => {
      const t = target([...path, i], b);
      if (t) branches.push({ ...t, if: isObj(b) ? expr(ctx, [...path, i, 'if'], b.if) : undefined });
    });
    return { branches };
  }
  return target(path, v);
}

function buildGate(ctx: Ctx, path: Path, v: unknown, stepIds: Set<string>): GateCond | undefined {
  if (!isObj(v)) {
    ctx.err(path, 'E103', 'must be a mapping with check, verdict, any or approval');
    return undefined;
  }
  const when = expr(ctx, [...path, 'when'], v.when);
  if ('check' in v) {
    keys(ctx, path, v, ['check', 'else', 'timeout', 'when']);
    const c = cmd(ctx, [...path, 'check'], v.check);
    if (!c) return undefined;
    return { kind: 'check', when, check: c, else: str(ctx, [...path, 'else'], v.else) ?? 'fail', timeout: v.timeout === undefined ? undefined : dur(ctx, [...path, 'timeout'], v.timeout, 'PT30M') };
  }
  if ('verdict' in v) {
    keys(ctx, path, v, ['verdict', 'map', 'when']);
    const vd = v.verdict;
    const step = typeof vd === 'string' ? vd : isObj(vd) ? String(vd.step) : '';
    if (!stepIds.has(step)) ctx.err([...path, 'verdict'], 'E104', `unknown step '${step}'`);
    return {
      kind: 'verdict',
      when,
      step,
      output: isObj(vd) && vd.output ? String(vd.output) : 'verdict',
      field: isObj(vd) && vd.field ? String(vd.field) : 'verdict',
      map: strMap(ctx, [...path, 'map'], v.map),
    };
  }
  if ('any' in v) {
    keys(ctx, path, v, ['any', 'else', 'when']);
    const list = Array.isArray(v.any) ? v.any : [];
    if (!list.length) ctx.err([...path, 'any'], 'E103', 'must be a non-empty list of checks or verdicts');
    const of = list.map((x, i) => buildGate(ctx, [...path, 'any', i], x, stepIds)).filter((x): x is GateCond => !!x);
    return { kind: 'any', when, of, else: str(ctx, [...path, 'else'], v.else) ?? 'fail' };
  }
  if ('approval' in v) {
    keys(ctx, path, v, ['approval', 'when']);
    const a = isObj(v.approval) ? v.approval : {};
    const p = [...path, 'approval'];
    keys(ctx, p, a, ['id', 'prompt', 'choices', 'map', 'comment', 'by']);
    const choices = a.choices === undefined ? ['approve', 'rework'] : strList(ctx, [...p, 'choices'], a.choices);
    const map = strMap(ctx, [...p, 'map'], a.map);
    for (const k of Object.keys(map)) if (!choices.includes(k)) ctx.err([...p, 'map', k], 'E104', `'${k}' is not one of the choices`);
    let comment: 'optional' | 'required' | { required_if: string[] } = 'optional';
    if (a.comment === 'required') comment = 'required';
    else if (isObj(a.comment)) comment = { required_if: strList(ctx, [...p, 'comment', 'required_if'], a.comment.required_if) };
    return {
      kind: 'approval',
      when,
      id: str(ctx, [...p, 'id'], a.id, true) ?? '',
      prompt: a.prompt === undefined ? undefined : homePath(ctx, [...p, 'prompt'], a.prompt),
      choices,
      map,
      comment,
      by: 'person',
    };
  }
  ctx.err(path, 'E103', 'must have one of check, verdict, any or approval');
  return undefined;
}

function buildStep(ctx: Ctx, path: Path, s: Obj, actors: Record<string, ActorDef>, defaults: Defaults): StepDef | undefined {
  keys(ctx, path, s, [
    'id',
    'actor',
    'actors',
    'wait',
    'prompt',
    'session',
    'args',
    'when',
    'retry',
    'timeout',
    'idle_timeout',
    'allow_failure',
    'on_restart',
    'output',
    'outcomes',
    'inputs',
    'aggregate',
  ]);
  const id = str(ctx, [...path, 'id'], s.id, true);
  if (!id) return undefined;
  const runners = ['actor', 'actors', 'wait'].filter((k) => s[k] !== undefined);
  if (runners.length !== 1) {
    ctx.err(path, 'E110', `a step needs exactly one of actor, actors or wait (has ${runners.length ? runners.join(', ') : 'none'})`);
    return undefined;
  }
  let kind: StepDef['kind'] = 'script';
  let wait: StepDef['wait'];
  let session: SessionDef | undefined;
  if (s.actor !== undefined) {
    const a = actors[String(s.actor)];
    if (!a) {
      ctx.err([...path, 'actor'], 'E104', `unknown actor '${String(s.actor)}'`);
      return undefined;
    }
    kind = a.kind;
    if (kind === 'agent') {
      if (s.prompt === undefined) ctx.err([...path, 'prompt'], 'E102', 'an agent step needs a prompt');
      session = buildSession(ctx, [...path, 'session'], s.session);
      if (!session && !defaults.session) ctx.err([...path, 'session'], 'E102', 'an agent step needs session.context (here or in defaults.session)');
      session = session ? { ...defaults.session, ...session } : defaults.session;
    }
    if (kind === 'human' && (s.outcomes === undefined || !Array.isArray(s.outcomes)))
      ctx.err([...path, 'outcomes'], 'E102', 'a person step lists its outcomes');
  } else if (s.actors !== undefined) {
    kind = 'parallel';
    for (const [i, n] of strList(ctx, [...path, 'actors'], s.actors).entries()) {
      const a = actors[n];
      if (!a) ctx.err([...path, 'actors', i], 'E104', `unknown actor '${n}'`);
      else if (a.kind === 'human') ctx.err([...path, 'actors', i], 'E103', 'parallel steps run agents or scripts, not people');
    }
    if (s.aggregate !== undefined && s.aggregate !== 'all_pass') ctx.err([...path, 'aggregate'], 'E103', 'must be all_pass');
    session = buildSession(ctx, [...path, 'session'], s.session) ?? defaults.session;
  } else {
    kind = 'wait';
    const w = isObj(s.wait) ? s.wait : {};
    const wp = [...path, 'wait'];
    keys(ctx, wp, w, ['until', 'every', 'outcomes', 'person_outcomes', 'timeout', 'retry', 'on']);
    const every = dur(ctx, [...wp, 'every'], w.every, 'PT1M');
    if (parseDuration(every) < 10_000) ctx.err([...wp, 'every'], 'E111', 'every must be at least PT10S');
    const to = isObj(w.timeout) ? w.timeout : undefined;
    const on = w.on ?? 'system';
    if (on !== 'person' && on !== 'system') ctx.err([...wp, 'on'], 'E103', 'must be person or system');
    wait = {
      until: cmd(ctx, [...wp, 'until'], w.until) ?? [],
      every,
      outcomes: strList(ctx, [...wp, 'outcomes'], w.outcomes),
      person_outcomes: strList(ctx, [...wp, 'person_outcomes'], w.person_outcomes),
      timeout: to ? { after: dur(ctx, [...wp, 'timeout', 'after'], to.after, 'P1D'), outcome: String(to.outcome ?? 'timeout') } : undefined,
      on: on as 'person' | 'system',
    };
    if (!wait.outcomes.length) ctx.err([...wp, 'outcomes'], 'E102', 'a wait lists the outcomes its command can print');
  }
  const output: Record<string, string> = {};
  if (isObj(s.output))
    for (const [k, p] of Object.entries(s.output)) {
      const hp = homePath(ctx, [...path, 'output', k], p);
      if (hp) {
        output[k] = hp;
        if (!existsSync(resolve(ctx.home, hp))) ctx.err([...path, 'output', k], 'E104', `schema file '${hp}' does not exist`);
      }
    }
  else if (s.output !== undefined) ctx.err([...path, 'output'], 'E103', 'must map output names to schema files');
  if (typeof s.prompt === 'string') {
    const hp = homePath(ctx, [...path, 'prompt'], s.prompt);
    if (hp && !existsSync(resolve(ctx.home, hp))) ctx.err([...path, 'prompt'], 'E104', `prompt file '${hp}' does not exist`);
  }
  const onRestart = s.on_restart ?? 'resume';
  if (!['rerun', 'resume', 'block'].includes(onRestart as string)) ctx.err([...path, 'on_restart'], 'E103', 'must be rerun, resume or block');
  return {
    id,
    kind,
    actor: s.actor === undefined ? undefined : String(s.actor),
    actors: s.actors === undefined ? undefined : (s.actors as string[]),
    prompt: s.prompt === undefined ? undefined : String(s.prompt),
    session,
    args: strList(ctx, [...path, 'args'], s.args),
    wait,
    when: expr(ctx, [...path, 'when'], s.when),
    retry: Number(s.retry ?? (isObj(s.wait) ? s.wait.retry : undefined) ?? defaults.retry),
    timeout: s.timeout === undefined ? undefined : dur(ctx, [...path, 'timeout'], s.timeout, defaults.timeout),
    idle_timeout: s.idle_timeout === undefined ? undefined : dur(ctx, [...path, 'idle_timeout'], s.idle_timeout, defaults.idle_timeout),
    allow_failure: s.allow_failure === true,
    on_restart: onRestart as StepDef['on_restart'],
    output,
    outcomes: s.outcomes === undefined ? undefined : strList(ctx, [...path, 'outcomes'], s.outcomes),
    inputs: strMap(ctx, [...path, 'inputs'], s.inputs),
  };
}

function buildStages(ctx: Ctx, v: unknown, actors: Record<string, ActorDef>, defaults: Defaults): Record<string, StageDef> {
  const out: Record<string, StageDef> = {};
  if (!Array.isArray(v) || !v.length) {
    ctx.err(['stages'], 'E102', 'at least one stage is required');
    return out;
  }
  const stageIds = new Set(v.filter(isObj).map((s) => String(s.id)));
  v.forEach((s, i) => {
    const p: Path = ['stages', i];
    if (!isObj(s)) {
      ctx.err(p, 'E103', 'must be a mapping');
      return;
    }
    keys(ctx, p, s, ['id', 'title', 'phase', 'description', 'progress', 'finishing', 'steps', 'gate', 'on', 'max_visits', 'on_exhausted', 'needs']);
    const id = str(ctx, [...p, 'id'], s.id, true);
    if (!id) return;
    if (out[id]) ctx.err([...p, 'id'], 'E112', `duplicate stage id '${id}'`);
    if (SPECIAL_TARGETS.includes(id)) ctx.err([...p, 'id'], 'E112', `'${id}' is a reserved target name`);
    const steps: StepDef[] = [];
    const stepIds = new Set<string>();
    (Array.isArray(s.steps) ? s.steps : []).forEach((st, j) => {
      if (!isObj(st)) return ctx.err([...p, 'steps', j], 'E103', 'must be a mapping');
      const step = buildStep(ctx, [...p, 'steps', j], st, actors, defaults);
      if (!step) return;
      if (stepIds.has(step.id)) ctx.err([...p, 'steps', j, 'id'], 'E112', `duplicate step id '${step.id}'`);
      stepIds.add(step.id);
      steps.push(step);
    });
    const gate = (Array.isArray(s.gate) ? s.gate : s.gate === undefined ? [] : [s.gate])
      .map((g, j) => buildGate(ctx, [...p, 'gate', j], g, stepIds))
      .filter((g): g is GateCond => !!g);
    const on: Record<string, Edge> = {};
    if (isObj(s.on))
      for (const [k, e] of Object.entries(s.on)) {
        const edge = buildEdge(ctx, [...p, 'on', k], e, stageIds);
        if (edge) on[k] = edge;
      }
    const mv = s.max_visits ?? defaults.max_visits;
    if (mv !== 'unbounded' && !(Number.isInteger(mv) && (mv as number) > 0))
      ctx.err([...p, 'max_visits'], 'E103', 'must be a positive integer or unbounded');
    const progress = s.progress ?? 'show';
    const title = str(ctx, [...p, 'title'], s.title) ?? id;
    out[id] = {
      id,
      title,
      phase: str(ctx, [...p, 'phase'], s.phase) ?? title,
      description: str(ctx, [...p, 'description'], s.description),
      progress: progress === 'hide' ? 'hide' : 'show',
      ...(s.finishing === true ? { finishing: true } : {}),
      steps,
      gate,
      on,
      max_visits: mv === 'unbounded' ? 'unbounded' : Number(mv),
      on_exhausted: s.on_exhausted === undefined ? undefined : buildEdge(ctx, [...p, 'on_exhausted'], s.on_exhausted, stageIds),
      needs: strMap(ctx, [...p, 'needs'], s.needs),
    };
  });
  // `resume <step>` may name a step of any stage
  const allSteps = new Set(Object.values(out).flatMap((st) => st.steps.map((x) => x.id)));
  v.forEach((s, i) => {
    if (!isObj(s) || !Array.isArray(s.steps)) return;
    const st = out[String(s.id)];
    st?.steps.forEach((x, j) => {
      const c = x.session?.context;
      if (c && typeof c === 'object' && !allSteps.has(c.resume)) ctx.err(['stages', i, 'steps', j, 'session', 'context'], 'E104', `cannot resume unknown step '${c.resume}'`);
    });
  });
  return out;
}

function buildRoutes(ctx: Ctx, v: unknown, stages: Record<string, StageDef>): RouteDef[] {
  if (v === undefined) return [{ id: 'main', title: 'main', stages: Object.keys(stages) }];
  if (!Array.isArray(v) || !v.length) {
    ctx.err(['workflows'], 'E103', 'must be a non-empty list of {id, stages}');
    return [];
  }
  const out: RouteDef[] = [];
  v.forEach((w, i) => {
    const p: Path = ['workflows', i];
    if (!isObj(w)) return ctx.err(p, 'E103', 'must be a mapping');
    keys(ctx, p, w, ['id', 'title', 'when', 'type', 'stages']);
    const id = str(ctx, [...p, 'id'], w.id, true) ?? '';
    const list = strList(ctx, [...p, 'stages'], w.stages);
    if (!list.length) ctx.err([...p, 'stages'], 'E102', 'a workflow lists at least one stage');
    list.forEach((s, j) => {
      if (!stages[s]) ctx.err([...p, 'stages', j], 'E104', `unknown stage '${s}'`);
    });
    const last = i === v.length - 1;
    if (last && w.when !== undefined) ctx.err([...p, 'when'], 'E113', 'the last workflow is the fallback and has no when');
    if (!last && w.when === undefined) ctx.err([...p, 'when'], 'E102', 'only the last workflow may leave out when');
    out.push({ id, title: str(ctx, [...p, 'title'], w.title) ?? id, when: expr(ctx, [...p, 'when'], w.when), type: str(ctx, [...p, 'type'], w.type), stages: list });
  });
  return out;
}

function buildHost(ctx: Ctx, key: 'coordinator', v: unknown, actors: Record<string, ActorDef>): AgentHostDef | undefined {
  if (!isObj(v)) {
    ctx.err([key], 'E103', 'must be a mapping');
    return undefined;
  }
  const allowed = ['actor', 'prompt', 'inform', 'debounce', 'hibernate_after', 'own_initiative', 'max_own_actions_per_hour'];
  if (key === 'coordinator') allowed.push('relay_timeout', 'final_grace', 'edits', 'start');
  keys(ctx, [key], v, allowed);
  const actor = str(ctx, [key, 'actor'], v.actor, true) ?? '';
  if (actor && actors[actor]?.kind !== 'agent') ctx.err([key, 'actor'], 'E104', `'${actor}' is not an agent actor`);
  if (typeof v.prompt === 'string' && v.prompt) {
    const hp = homePath(ctx, [key, 'prompt'], v.prompt);
    if (hp && !existsSync(resolve(ctx.home, hp))) ctx.err([key, 'prompt'], 'E104', `prompt file '${hp}' does not exist`);
  }
  const inform = v.inform === undefined ? INFORM_EVENTS : strList(ctx, [key, 'inform'], v.inform);
  for (const [i, e] of inform.entries()) if (!INFORM_EVENTS.includes(e)) ctx.err([key, 'inform', i], 'E104', `unknown event '${e}'`);
  const edits = v.edits ?? 'never';
  if (edits !== 'never' && edits !== 'while_no_writer') ctx.err([key, 'edits'], 'E103', 'must be never or while_no_writer');
  const start = v.start ?? 'on_demand';
  if (start !== 'on_demand' && start !== 'always') ctx.err([key, 'start'], 'E103', 'must be on_demand or always');
  return {
    actor,
    prompt: String(v.prompt ?? ''),
    inform,
    debounce: dur(ctx, [key, 'debounce'], v.debounce, 'PT5S'),
    relay_timeout: dur(ctx, [key, 'relay_timeout'], v.relay_timeout, 'PT5M'),
    hibernate_after: dur(ctx, [key, 'hibernate_after'], v.hibernate_after, 'PT15M'),
    final_grace: dur(ctx, [key, 'final_grace'], v.final_grace, 'PT10M'),
    own_initiative: v.own_initiative !== false,
    max_own_actions_per_hour: Number(v.max_own_actions_per_hour ?? 6),
    edits: edits as 'never' | 'while_no_writer',
    start: start === 'always' ? 'always' : 'on_demand',
  };
}

function buildNaming(ctx: Ctx, v: unknown): Workflow['naming'] {
  if (v === undefined) return undefined;
  if (!isObj(v)) {
    ctx.err(['naming'], 'E103', 'must be a mapping');
    return undefined;
  }
  keys(ctx, ['naming'], v, ['key', 'type', 'hint']);
  const k = isObj(v.key) ? v.key : undefined;
  const t = isObj(v.type) ? v.type : undefined;
  const h = isObj(v.hint) ? v.hint : undefined;
  return {
    key: k ? { field: String(k.field) } : undefined,
    type: t ? { labels: t.labels as string | undefined, field: t.field as string | undefined, map: strMap(ctx, ['naming', 'type', 'map'], t.map), default: t.default as string | undefined } : undefined,
    hint: h ? { field: String(h.field ?? 'title'), refine: h.refine === 'coordinator' ? 'coordinator' : 'none' } : undefined,
  };
}

function lintWorkflow(ctx: Ctx, stages: Record<string, StageDef>, routes: RouteDef[]) {
  const used = new Set(routes.flatMap((r) => r.stages));
  const targets = new Set<string>();
  const collect = (e?: Edge) => {
    if (!e) return;
    if ('branches' in e) for (const b of e.branches) targets.add(b.to);
    else targets.add(e.to);
  };
  for (const s of Object.values(stages)) {
    Object.values(s.on).forEach(collect);
    collect(s.on_exhausted);
  }
  const idx = new Map(Object.keys(stages).map((k, i) => [k, i]));
  for (const [i, s] of Object.values(stages).entries()) {
    if (!used.has(s.id) && !targets.has(s.id)) ctx.warn(['stages', i, 'id'], 'unused-stage', `stage '${s.id}' is on no workflow and no edge leads to it`);
    if (!s.steps.length && !s.gate.length) ctx.warn(['stages', i], 'empty-stage', `stage '${s.id}' has no steps and no gate`);
    const back = Object.values(s.on).some((e) =>
      ('branches' in e ? e.branches.map((b) => b.to) : [e.to]).some((t) => (idx.get(t) ?? 1e9) <= (idx.get(s.id) ?? 0)),
    );
    if (back && s.max_visits === 'unbounded') ctx.warn(['stages', i], 'unbounded-loop', `stage '${s.id}' has a back-edge but no max_visits`);
  }
}

export function formatDiagnostic(d: Diagnostic): string {
  return `${d.file}:${d.line}:${d.col}: ${d.severity} ${d.code}: ${d.message}`;
}


/** How big a flow is, for `tcb validate` and `tcb doctor`: steps and flows in version 3. */
export function flowSize(wf: Workflow): string {
  const n = (k: number, w: string) => `${k} ${w}${k === 1 ? '' : 's'}`;
  if (wf.version === 3) return `${n(wf.workflows.reduce((k, r) => k + r.stages.length, 0), 'step')}, ${n(wf.workflows.length, 'flow')}`;
  return `${Object.keys(wf.stages).length} stages, ${wf.workflows.length} workflows`;
}

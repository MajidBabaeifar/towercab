// The tcb command (CLI-1..CLI-4, CLI-7, CLI-8, CLI-11, CLI-12, CLI-14, CLI-18, CLI-21). Exit codes: 0 ok, 1 server error, 2 usage, 3 no server running, 4 wait timed out.

import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { WebSocket } from 'ws';
import { flowSize, formatDiagnostic, loadWorkflowFile } from '../config/load.ts';
import { Engine } from '../engine/engine.ts';
import { Hub } from '../engine/hub.ts';
import { offLines, Uptime } from '../engine/uptime.ts';
import { formatSelf, type SelfReport } from '../footprint.ts';
import { formatReport, type Report } from '../observe.ts';
import { parseLine } from '../engine/sources.ts';
import { WfServer } from '../server/server.ts';
import { Sessions } from '../sessions.ts';
import { Store } from '../store.ts';
import { Clock } from '../util/clock.ts';
import { codeCommit, staleNotice } from '../util/commit.ts';
import { formatAge, parseDuration } from '../util/duration.ts';
import { doctor, formatChecks } from './doctor.ts';
import { githubAnnotation, githubSummary } from './github.ts';
import { GUIDE, installSkill, matches, restartServer, type Row, screenText, startServer, stopServer, type WaitFor } from './headless.ts';

class Usage extends Error {}
class NoServer extends Error {}
class ServerError extends Error {}
class TimedOut extends Error {}

interface Args {
  pos: string[];
  flags: Record<string, string | true>;
  multi: Record<string, string[]>;
}

const BOOL_FLAGS = new Set(['json', 'change', 'all', 'open', 'yes', 'ro', 'no-submit', 'attempt', 'stat', 'f', 'follow', 'own-group', 'help', 'h']);

export function parseArgs(argv: string[]): Args {
  const out: Args = { pos: [], flags: {}, multi: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out.pos.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('-') && a.length > 1 && !/^-\d/.test(a)) {
      let k = a.replace(/^--?/, '');
      let v: string | true;
      const eq = k.indexOf('=');
      if (eq >= 0) {
        v = k.slice(eq + 1);
        k = k.slice(0, eq);
      } else if (BOOL_FLAGS.has(k)) v = true;
      else {
        v = argv[++i];
        if (v === undefined) throw new Usage(`--${k} needs a value`);
      }
      out.flags[k] = v;
      (out.multi[k] ??= []).push(String(v));
    } else out.pos.push(a);
  }
  return out;
}

const HELP = `tcb [--home dir] [--json] <command>

  serve [--port 7420] [--open] [--time-scale f] [--adapter-override a=mock] [--workflow f]
  start [serve options] | stop | restart                  (the server in the background)
  app [serve options]                                     (the desktop app; starts the server)
  validate [--workflow f] [--format github]              (github: problems as pull request annotations)
  doctor [--workflow f]                                   (is this machine ready? changes nothing)
  reload | status
  items [--section s] [--stage s] [--status s] [--all]    (--all: also items cancelled over a day ago)
  show <item>
  create --title T [--key K] [--autonomy a2] [--label l] [--repo p] [--workflow w] [--source s] [--where cloud|computer] [--after item ...]
                                                          (--repo a,b: several repositories, the main one first)
  create --line "a3 KEY title" [--after item ...]         (--after: starts when that item, or ticket without an item yet, is finished; may be repeated)
  sync <source> [--yes]                                   (close the tickets of items that ended; lists them and asks first)
  load <source> [--repo p]                                (a version 3 schedule: starts its task now)
  attach <item|session> [--child step] [--ro]             (Ctrl-] detaches)
  answer <item> "text" [--decision n]                     (to the agent that asked, or the one working)
  interview <item> field=value [field=value ...]          (what an item needs before work starts)
  send <target> "text" [--child step] [--no-submit]
  approve <item> [--comment c] | reject <item> --comment c | decide <item> <choice> [--comment c] | done <item>
  op <item> <action> [args...] --reason r [--carry n=ref] [--to stage] [--if verdict_pass|always] [--rev n]
  op <item> run_after [item ...] --reason r               (while it waits for others or for its first place; items, or ids of tickets without an item yet; none: it starts)
  op <item> start_now --reason r                          (start a waiting item without waiting any longer)
  op <item> update_ticket --reason r                      (tell its ticket again what was refused)
  op --all upgrade --reason r                             (every active item to the latest flow)
  stats [--flow f] [--level l] [--repo r] [--agent a] [--since 30d] [--change]   (where the flow is stuck and why, as the Observability tab shows it; --change: since the flow last changed)
  log <item> [-f] | diff <item> [--attempt] [--stat] | purge <item> --yes
  wait [item] [--for your_move|done|blocked] [--timeout PT30M]   (exit 4 on timeout)
  screen <item|session> [--child step] [--lines n]
  guide | skill install [--dir ~/.claude/skills]           (how a Claude session drives wf)
`;

/** The serve options of a start/app command line, passed on to `tcb serve`. */
function serveArgs(argv: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (['--port', '--time-scale', '--adapter-override', '--workflow'].includes(k)) out.push(k, argv[++i]);
    else if (/^--(port|time-scale|adapter-override|workflow)=/.test(k)) out.push(k);
  }
  return out;
}

function homeOf(a: Args): string {
  return resolve(String(a.flags.home ?? process.env.TCB_HOME ?? '.'));
}

// ------------------------------------------------------------ client

function conn(home: string): { base: string; token: string } {
  const sj = join(home, 'run', 'server.json');
  const tf = join(home, 'run', 'server.token');
  if (!existsSync(sj) || !existsSync(tf)) throw new NoServer(`no tcb server is running for ${home}`);
  const { port } = JSON.parse(readFileSync(sj, 'utf8')) as { port: number };
  return { base: `http://127.0.0.1:${port}`, token: readFileSync(tf, 'utf8').trim() };
}

async function api(home: string, method: string, path: string, body?: unknown): Promise<unknown> {
  const c = conn(home);
  let r: Response;
  try {
    r = await fetch(`${c.base}${path}`, {
      method,
      headers: { authorization: `Bearer ${c.token}`, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new NoServer(`no tcb server answers at ${c.base}`);
  }
  const data = (await r.json().catch(() => ({}))) as { error?: string };
  if (!r.ok) throw new ServerError(data.error ?? `HTTP ${r.status}`);
  return data;
}

/** CLI-7: warn when the running server started from other code than this checkout. */
async function warnIfStale(home: string, status?: { commit?: string | null }) {
  const s = status ?? ((await api(home, 'GET', '/api/status').catch(() => null)) as { commit?: string | null } | null);
  const notice = staleNotice(s?.commit, codeCommit());
  if (notice) console.error(`tcb: ${notice}`);
}

function itemRef(s: string | undefined): string {
  if (!s) throw new Usage('an item is needed, like WI-3');
  return /^\d+$/.test(s) ? `WI-${s}` : s;
}

type ItemDetail = {
  id: string;
  name: string;
  status: string;
  autonomy: string;
  route: string;
  stage: string;
  section: string;
  reason: string;
  rev: number;
  progress: { phase: string; state: string; gate: boolean }[];
  steps: { stage: string; visit: number; step: string; attempt: number; status: string; outcome: string | null; error: string | null }[];
  open: { id: number; kind: string; ref: string; prompt: string | null; choices: string[]; posts?: { repo: string; title: string; body: string }[] }[];
  sessions: { id: string; role: string; name: string; state: string; cloud?: { url: string | null }; old_sessions?: string[] }[];
  /** UI-58, REPO-11 */
  forks?: { original: string; fork: string }[];
  /** only on items with an order (UI-31) */
  waits_for?: unknown[];
  runs_after?: { label: string; finished: boolean; url?: string; wrote?: { url?: string } }[];
  waited_by?: { id: string; title: string }[];
  /** UI-53 */
  ticket?: { text: string | null; reason: string | null; link: { url: string } | null; retry: boolean };
};

export function bar(p: { state: string; gate: boolean }[]): string {
  return p.map((x) => (x.state === 'done' ? '█' : x.state === 'current' ? '▓' : '░') + (x.gate ? '·' : '')).join('');
}

function print(a: Args, data: unknown, human: () => string) {
  console.log(a.flags.json ? JSON.stringify(data, null, 2) : human());
}

async function resolveSession(home: string, target: string, child?: string): Promise<string> {
  if (!/^(WI-)?\d+$/i.test(target)) return target;
  const d = (await api(home, 'GET', `/api/items/${itemRef(target)}`)) as ItemDetail;
  if (!child) {
    // the coordinator when the item has one, else the agent working on it now, else its last agent
    const c = d.sessions.find((s) => s.role === 'coordinator') ?? d.sessions.filter((s) => s.state === 'running').at(-1) ?? d.sessions.at(-1);
    if (!c) throw new ServerError(`${d.id} has no agent session yet`);
    return c.id;
  }
  const s = d.sessions.filter((x) => x.name === child || x.name.startsWith(`${child}/`) || x.id === child).at(-1);
  if (!s) throw new ServerError(`${d.id} has no session for '${child}'`);
  return s.id;
}

async function attach(home: string, session: string, ro: boolean) {
  const c = conn(home);
  const ws = new WebSocket(`${c.base.replace('http', 'ws')}/ws?token=${c.token}`, { headers: { origin: c.base } });
  await new Promise<void>((res, rej) => {
    ws.once('open', () => res());
    ws.once('error', () => rej(new NoServer(`no tcb server answers at ${c.base}`)));
  });
  ws.send(JSON.stringify({ t: 'attach', session, ro, direct: true }));
  const stdin = process.stdin;
  const resize = () => ws.send(JSON.stringify({ t: 'resize', cols: process.stdout.columns, rows: process.stdout.rows }));
  await new Promise<void>((res) => {
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw)) as { t: string; data?: string; error?: string };
      if (m.t === 'replay' || m.t === 'data') process.stdout.write(m.data ?? '');
      else if (m.t === 'error') {
        process.stderr.write(`tcb: ${m.error}\n`);
        res();
      }
    });
    ws.on('close', () => res());
    if (stdin.isTTY) stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', (d: Buffer) => {
      if (d.includes(0x1d)) return res();
      if (!ro) ws.send(JSON.stringify({ t: 'input', data: d.toString('utf8') }));
    });
    process.stdout.on('resize', resize);
    if (process.stdout.columns) resize();
  });
  if (stdin.isTTY) stdin.setRawMode(false);
  stdin.pause();
  ws.close();
  process.stdout.write('\r\n[tcb] detached\r\n');
}

// ------------------------------------------------------------ serve

async function serve(a: Args, home: string) {
  const overrides: Record<string, string> = {};
  for (const o of a.multi['adapter-override'] ?? []) {
    const [k, v] = o.split('=');
    if (!k || v !== 'mock') throw new Usage(`--adapter-override takes <actor|*>=mock, got '${o}'`);
    overrides[k] = v;
  }
  const scale = Number(a.flags['time-scale'] ?? 1);
  if (!(scale > 0)) throw new Usage('--time-scale must be a positive number');
  const store = new Store(join(home, 'run', 'tcb.db'));
  const e = new Engine({ home, store, clock: new Clock(scale), sessions: new Sessions(), workflowFile: a.flags.workflow as string | undefined, adapterOverride: overrides });
  const r = e.reload();
  for (const d of r.diagnostics) console.error(formatDiagnostic(d));
  if (!r.ok && !store.latestVersion()) console.error('tcb: the workflow is invalid; serving with a red banner until it is fixed (tcb reload)');
  else if (!r.ok) {
    const last = store.latestVersion();
    if (last) {
      e.latest = { id: last.id, wf: JSON.parse(last.json) };
      e.applyLimits();
    }
  }
  const hub = new Hub(e);
  const server = new WfServer(e, hub);
  const kept = (['time-scale', 'adapter-override', 'workflow'] as const).flatMap((k) => (a.multi[k] ?? []).flatMap((v) => [`--${k}`, v]));
  const port = await server.listen(Number(a.flags.port ?? 7420), kept, !!a.flags['own-group']);
  // UI-56: before the scheduler catches up on what was due
  const uptime = new Uptime(e);
  uptime.start();
  if (e.latest) {
    e.start();
    hub.start();
  }
  console.log(server.url);
  if (a.flags.open) spawn('xdg-open', [server.url], { stdio: 'ignore', detached: true }).unref();
  const stop = async (byPerson: boolean) => {
    uptime.stop(byPerson);
    hub.stop();
    await e.shutdown();
    await server.close();
    store.close();
    process.exit(0);
  };
  process.on('SIGINT', () => void stop(true));
  process.on('SIGTERM', () => void stop(false));
  return port;
}

// ------------------------------------------------------------ main

export async function main(argv: string[]): Promise<number> {
  const a = parseArgs(argv);
  const [cmd, ...rest] = a.pos;
  const home = homeOf(a);
  if (!cmd || a.flags.help || a.flags.h) {
    console.log(HELP);
    return cmd ? 0 : 2;
  }
  switch (cmd) {
    case 'serve':
      await serve(a, home);
      return -1; // keep running
    case 'validate': {
      const format = a.flags.format === undefined ? 'text' : String(a.flags.format);
      if (format !== 'text' && format !== 'github') throw new Usage(`--format takes text or github, not '${format}'`);
      const r = loadWorkflowFile(home, (a.flags.workflow as string) ?? 'workflow.yaml');
      if (format === 'github') {
        // CLI-14: for a CI job, so no server lookup and no git: only the flow's files are read.
        for (const d of r.diagnostics) console.log(githubAnnotation(d, process.cwd()));
        console.log(githubSummary(r.diagnostics, !!r.workflow));
        return r.workflow ? 0 : 1;
      }
      if (a.flags.json) console.log(JSON.stringify({ ok: !!r.workflow, diagnostics: r.diagnostics }, null, 2));
      else {
        for (const d of r.diagnostics) console.log(formatDiagnostic(d));
        console.log(r.workflow ? `ok: ${r.workflow.name} (${flowSize(r.workflow)})` : 'invalid');
      }
      await warnIfStale(home);
      return r.workflow ? 0 : 1;
    }
    case 'doctor': {
      const checks = await doctor(home, (a.flags.workflow as string) ?? 'workflow.yaml');
      const ok = checks.every((c) => c.state !== 'fail');
      print(a, { ok, checks }, () => formatChecks(checks));
      return ok ? 0 : 1;
    }
    case 'start': {
      const s = await startServer(home, serveArgs(argv));
      print(a, { url: s.url, pid: s.pid, started: s.started }, () => `${s.started ? 'started' : 'already running'}: ${s.url}`);
      return 0;
    }
    case 'stop': {
      const stopped = await stopServer(home);
      print(a, { stopped }, () => (stopped ? 'stopped' : 'no server was running'));
      return 0;
    }
    case 'restart': {
      const s = await restartServer(home);
      if (!s) throw new NoServer(`no tcb server is running for ${home}; tcb start starts one`);
      print(a, { url: s.url, pid: s.pid }, () => `restarted: ${s.url}`);
      return 0;
    }
    case 'app': {
      const s = await startServer(home, serveArgs(argv));
      const { installDesktopEntry, launchApp } = await import('./app.ts');
      installDesktopEntry(home);
      const r = await launchApp(s.url, home);
      if (a.flags.json) print(a, { opened: r.opened, log: r.log }, () => '');
      else if (r.message) (r.opened === 'none' ? console.error : console.log)(r.message);
      return r.opened === 'none' ? 1 : 0;
    }
    case 'wait': {
      const what = String(a.flags.for ?? 'your_move') as WaitFor;
      if (!['your_move', 'done', 'blocked'].includes(what)) throw new Usage('--for takes your_move, done or blocked');
      const limit = parseDuration(String(a.flags.timeout ?? 'PT30M'));
      const every = Number(a.flags.every ?? 1000);
      const key = rest[0] ? itemRef(rest[0]) : null;
      const t0 = Date.now();
      for (;;) {
        const rows = (await api(home, 'GET', '/api/items?all=1')) as Row[];
        const hit = rows.filter((r) => (!key || r.key === key) && matches(r, what));
        if (key && !rows.some((r) => r.key === key)) throw new ServerError(`no item ${key}`);
        if (hit.length) {
          print(a, hit, () => hit.map((r) => `${r.key} ${r.name} — ${r.section} · ${r.stage}: ${r.reason}`).join('\n'));
          return 0;
        }
        if (Date.now() - t0 >= limit) throw new TimedOut(`nothing reached ${what} within ${a.flags.timeout ?? 'PT30M'}`);
        await new Promise((r) => setTimeout(r, every));
      }
    }
    case 'screen': {
      if (!rest[0]) throw new Usage('screen <item|session> [--child step] [--lines n]');
      const sid = await resolveSession(home, rest[0], a.flags.child as string | undefined);
      const r = (await api(home, 'GET', `/api/sessions/${sid}/replay`)) as { data: string; live: boolean; cols: number; rows: number };
      const text = await screenText(r.data, r.cols, r.rows, a.flags.lines ? Number(a.flags.lines) : undefined);
      print(a, { session: sid, live: r.live, text }, () => text);
      return 0;
    }
    case 'guide':
      console.log(GUIDE);
      return 0;
    case 'skill': {
      if (rest[0] !== 'install') throw new Usage('skill install [--dir ~/.claude/skills]');
      const file = installSkill(a.flags.dir ? resolve(String(a.flags.dir)) : undefined);
      print(a, { file }, () => `wrote ${file}; any Claude Code session on this machine can now use the tcb skill`);
      return 0;
    }
    case 'reload': {
      const r = (await api(home, 'POST', '/api/reload')) as { ok: boolean; version?: number; diagnostics: Parameters<typeof formatDiagnostic>[0][] };
      print(a, r, () => [...r.diagnostics.map(formatDiagnostic), r.ok ? `reloaded: version ${r.version}` : 'invalid; still on the last valid version'].join('\n'));
      await warnIfStale(home);
      return r.ok ? 0 : 1;
    }
    case 'status': {
      const s = (await api(home, 'GET', '/api/status')) as Record<string, unknown>;
      print(a, s, () =>
        [
          ...Object.entries(s).filter(([k]) => k !== 'waiting' && k !== 'off').map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`),
          ...((s.waiting ?? []) as { item: string; reason: string }[]).map((w) => `${w.item} ${w.reason}`),
          // UI-56
          ...offLines(((s.off ?? []) as { text: string }[]).map((o) => o.text)),
        ].join('\n'),
      );
      await warnIfStale(home, s as { commit?: string | null });
      return 0;
    }
    case 'items': {
      const qs = new URLSearchParams();
      for (const k of ['section', 'stage', 'status']) if (a.flags[k]) qs.set(k, String(a.flags[k]));
      if (a.flags.all) qs.set('all', '1');
      const rows = (await api(home, 'GET', `/api/items?${qs}`)) as { key: string; name: string; autonomy: string; section: string; section_since: number; stage: string; reason: string; progress: { state: string; gate: boolean }[] }[];
      const now = Date.now();
      print(a, rows, () => rows.map((r) => `${r.key.padEnd(6)} ${bar(r.progress).padEnd(14)} ${r.autonomy.padEnd(3)} ${r.section.padEnd(13)} ${formatAge(now - r.section_since).padEnd(7)} ${r.name}  — ${r.reason}`).join('\n') || '(no items)');
      return 0;
    }
    case 'stats': {
      // CLI-18: the panels of the Observability tab as text
      const names = ['flow', 'level', 'repo', 'agent', 'since'];
      if (names.some((k) => a.flags[k] === true)) throw new Usage('stats [--flow f] [--level l] [--repo r] [--agent a] [--since 30d] [--change]');
      const qs = new URLSearchParams(names.flatMap((k) => (a.flags[k] ? [[k, String(a.flags[k])]] : [])));
      if (a.flags.change) qs.set('since', 'change');
      const r = (await api(home, 'GET', `/api/stats?${qs}`)) as Report & { self: SelfReport };
      print(a, r, () => `${formatReport(r)}\n\n${formatSelf(r.self)}`);
      return 0;
    }
    case 'show': {
      const d = (await api(home, 'GET', `/api/items/${itemRef(rest[0])}`)) as ItemDetail;
      print(a, d, () =>
        [
          `${d.id} ${d.name}`,
          `status ${d.status} · autonomy ${d.autonomy} · route ${d.route} · stage ${d.stage} · rev ${d.rev}`,
          `${bar(d.progress)}  ${d.progress.map((p) => p.phase).join(' › ')}`,
          `section: ${d.section} — ${d.reason}`,
          ...(d.forks ?? []).map((f) => `works on ${f.original} in your fork ${f.fork}`),
          ...(d.runs_after ? ['runs after:', ...d.runs_after.map((x) => `  ${x.label}${x.finished ? ' (finished)' : (x.url ?? x.wrote?.url) ? ` (${x.url ?? x.wrote?.url})` : ''}`)] : []),
          ...(d.waited_by ? ['waits for this:', ...d.waited_by.map((x) => `  ${x.id}: ${x.title}`)] : []),
          ...(d.ticket?.text ? [`ticket: ${d.ticket.text}${d.ticket.reason ? `: ${d.ticket.reason}` : ''}${d.ticket.link ? ` (${d.ticket.link.url})` : ''}`] : []),
          ...(d.ticket?.retry ? [`  try again: tcb op ${d.id} update_ticket --reason "try again"`] : []),
          'steps:',
          ...d.steps.slice(-10).map((s) => `  ${s.stage}#${s.visit} ${s.step} try ${s.attempt}: ${s.status}${s.outcome ? ` (${s.outcome})` : ''}${s.error ? ` — ${s.error}` : ''}`),
          ...(d.open.length ? ['open decisions:', ...d.open.flatMap((o) => [`  [${o.id}] ${o.kind} ${o.ref}: ${o.choices.join(' | ')}`, ...(o.posts ?? []).map((p) => `    approve opens this pull request in ${p.repo}:\n${`${p.title}\n\n${p.body}`.replace(/^/gm, '      ')}`)])] : []),
          'sessions:',
          ...d.sessions.map((s) => `  ${s.id} (${s.role}, ${s.state}) ${s.cloud ? `in Claude's cloud${s.cloud.url ? `: ${s.cloud.url}` : ''}` : 'on this computer'}${(s.old_sessions ?? []).map((u) => `\n    an earlier session may still work, stop it there: ${u}`).join('')}`),
        ].join('\n'),
      );
      return 0;
    }
    case 'create': {
      let body: Record<string, unknown>;
      const where = a.flags.where === undefined ? {} : { fields: { where: String(a.flags.where) } };
      if (a.flags.line) body = { line: String(a.flags.line), ...where };
      else {
        if (!a.flags.title) throw new Usage('create needs --title T or --line "a3 KEY title"');
        body = { title: a.flags.title, key: a.flags.key, autonomy: a.flags.autonomy, labels: a.multi.label, repo: a.flags.repo, workflow: a.flags.workflow, source: a.flags.source, ...where };
      }
      // CLI-16
      if (a.multi.after) body.after = a.multi.after;
      const d = (await api(home, 'POST', '/api/items', body)) as ItemDetail;
      print(a, d, () => (d.waits_for ? `${d.id} ${d.name} — ${d.reason}` : `${d.id} ${d.name} → ${d.route}/${d.stage}`));
      return 0;
    }
    case 'load': {
      if (!rest[0]) throw new Usage('load <source> [--repo p]');
      const r = (await api(home, 'POST', '/api/load', { source: rest[0], repo: a.flags.repo })) as { created: { id: number; name: string }[]; refused: { ref: string; reason: string }[]; skipped: { ref: string }[]; not_ready: { ref: string; reason: string }[]; closed: number; other_repos: number; note?: string };
      const others = a.flags.repo ? `, other repos ${r.other_repos}` : '';
      print(a, r, () => [`created ${r.created.length}, refused ${r.refused.length}, skipped ${r.skipped.length}${r.not_ready.length ? `, not ready ${r.not_ready.length}` : ''}${r.closed ? `, closed ${r.closed}` : ''}${others}`, ...r.refused.map((x) => `  refused ${x.ref}: ${x.reason}`), ...r.not_ready.map((x) => `  not ready ${x.ref}: ${x.reason}`), ...(r.note ? [`  ${r.note}`] : [])].join('\n'));
      return 0;
    }
    case 'sync': {
      // CLI-20: nothing changes before the person has seen the list and said yes
      if (!rest[0]) throw new Usage('sync <source> [--yes]');
      type Behind = { ref: string; item: string; title: string; change: 'finished' | 'closed' };
      const rows = (await api(home, 'POST', '/api/sync', { source: rest[0] })) as Behind[];
      const list = rows.map((r) => `  ${r.ref}  ${r.title} (${r.item}): ${r.change === 'finished' ? 'finished' : 'closed without finishing'}`);
      const n = rows.length === 1 ? '1 ticket' : `${rows.length} tickets`;
      if (!a.flags.json) console.log(rows.length ? [`${n} in ${rest[0]} still open, though the item ended:`, ...list].join('\n') : `Every ticket in ${rest[0]} whose item ended is closed or on its way.`);
      let yes = !!a.flags.yes;
      if (rows.length && !yes && !a.flags.json) {
        if (!process.stdin.isTTY) {
          console.log(`Nothing was changed. To close ${rows.length === 1 ? 'it' : 'them'}, run: tcb sync "${rest[0]}" --yes`);
          return 0;
        }
        const ask = createInterface({ input: process.stdin, output: process.stdout });
        yes = /^y(es)?$/i.test((await ask.question(`Close ${rows.length === 1 ? 'it' : `these ${n}`}? [y/N] `)).trim());
        ask.close();
        if (!yes) console.log('Nothing was changed.');
      }
      // only what was shown
      const sent = rows.length && yes ? ((await api(home, 'POST', '/api/sync', { source: rest[0], refs: rows.map((r) => r.ref) })) as Behind[]) : [];
      if (a.flags.json) console.log(JSON.stringify({ tickets: rows, sent: sent.map((r) => r.ref) }, null, 2));
      else if (sent.length) console.log(`Towercab is telling ${rest[0]} about ${sent.length === 1 ? '1 ticket' : `${sent.length} tickets`}. tcb show <item> says how it went.`);
      return 0;
    }
    case 'attach': {
      if (!rest[0]) throw new Usage('attach <item|session> [--child step] [--ro]');
      await attach(home, await resolveSession(home, rest[0], a.flags.child as string | undefined), !!a.flags.ro);
      return 0;
    }
    case 'answer': {
      if (rest.length < 2) throw new Usage('answer <item> "text" [--decision n]');
      const r = (await api(home, 'POST', `/api/items/${itemRef(rest[0])}/answer`, { text: rest.slice(1).join(' '), decision: a.flags.decision === undefined ? undefined : Number(a.flags.decision) })) as { to: string };
      print(a, r, () => `sent to ${r.to}`);
      return 0;
    }
    case 'interview': {
      // tcb interview WI-3 repo=shop acceptance="orders export as CSV"
      if (rest.length < 2 || rest.slice(1).some((x) => !x.includes('='))) throw new Usage('interview <item> field=value [field=value ...]');
      const fields = Object.fromEntries(rest.slice(1).map((x) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
      const r = (await api(home, 'POST', `/api/items/${itemRef(rest[0])}/interview`, { fields })) as { message: string };
      print(a, r, () => r.message);
      return 0;
    }
    case 'send': {
      if (rest.length < 2) throw new Usage('send <target> "text" [--child step] [--no-submit]');
      const sid = await resolveSession(home, rest[0], a.flags.child as string | undefined);
      await api(home, 'POST', `/api/sessions/${sid}/send`, { text: rest.slice(1).join(' '), submit: !a.flags['no-submit'] });
      return 0;
    }
    case 'approve':
    case 'reject':
    case 'decide':
    case 'done': {
      const item = itemRef(rest[0]);
      let choice = cmd === 'approve' ? 'approve' : cmd === 'done' ? 'done' : rest[1];
      if (cmd === 'reject') {
        if (!a.flags.comment) throw new Usage('reject needs --comment');
        const d = (await api(home, 'GET', `/api/items/${item}`)) as ItemDetail;
        const ap = d.open.find((o) => o.kind === 'approval');
        choice = ap?.choices.find((c) => c !== 'approve') ?? 'rework';
      }
      if (!choice) throw new Usage('decide <item> <choice> [--comment c]');
      const r = await api(home, 'POST', `/api/items/${item}/decide`, { choice, comment: a.flags.comment });
      print(a, r, () => `${item}: ${choice}`);
      return 0;
    }
    case 'op': {
      if (a.flags.all) {
        // CLI-12: only upgrade runs on every active item at once
        if (rest[0] !== 'upgrade' || rest.length > 1) throw new Usage('op --all upgrade --reason r (other actions take one item)');
        if (!a.flags.reason) throw new Usage('every action needs --reason');
        const rows = (await api(home, 'POST', '/api/ops', { action: 'upgrade', reason: a.flags.reason })) as { item: string; result: string; detail: string }[];
        print(a, rows, () => rows.map((r) => `${r.item.padEnd(6)} ${r.detail}`).join('\n') || '(no active items)');
        return 0;
      }
      if (rest.length < 2) throw new Usage('op <item> <action> [args...] --reason r');
      if (!a.flags.reason) throw new Usage('every action needs --reason');
      const opts: Record<string, string> = {};
      for (const k of ['carry', 'to', 'if']) if (a.multi[k]) opts[k] = a.multi[k].join(',');
      const d = (await api(home, 'POST', `/api/items/${itemRef(rest[0])}/op`, { action: rest[1], args: rest.slice(2), opts, reason: a.flags.reason, rev: a.flags.rev === undefined ? undefined : Number(a.flags.rev) })) as ItemDetail;
      print(a, d, () => `${d.id} ${d.status} · ${d.stage} — ${d.reason}`);
      return 0;
    }
    case 'log': {
      const item = itemRef(rest[0]);
      let after = 0;
      for (;;) {
        const evs = (await api(home, 'GET', `/api/items/${item}/log?after=${after}`)) as { id: number; ts: number; type: string; data: unknown }[];
        for (const ev of evs) {
          console.log(a.flags.json ? JSON.stringify(ev) : `${new Date(ev.ts).toISOString()} ${ev.type} ${JSON.stringify(ev.data)}`);
          after = ev.id;
        }
        if (!a.flags.f && !a.flags.follow) return 0;
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    case 'diff': {
      const qs = `attempt=${a.flags.attempt ? 1 : 0}&stat=${a.flags.stat ? 1 : 0}`;
      const r = (await api(home, 'GET', `/api/items/${itemRef(rest[0])}/diff?${qs}`)) as { diff: string };
      print(a, r, () => r.diff || '(no changes)');
      return 0;
    }
    case 'purge': {
      if (!a.flags.yes) throw new Usage('purge removes the worktree (the branch is kept); pass --yes');
      await api(home, 'POST', `/api/items/${itemRef(rest[0])}/purge`);
      console.log(`${itemRef(rest[0])}: worktree removed`);
      return 0;
    }
    case 'mcp':
      await import('./mcp.mjs');
      return 0;
    case 'hook':
      if (rest[0] === 'pretool') await import('./hook.mjs');
      return 0;
    case 'parse-line':
      console.log(JSON.stringify(parseLine(rest.join(' '), ['a1', 'a2', 'a3', 'a4'])));
      return 0;
    default:
      throw new Usage(`unknown command '${cmd}'\n\n${HELP}`);
  }
}

// Real path, so a linked bin (npm link) still counts as the entry.
const entry = process.argv[1] && existsSync(process.argv[1]) ? realpathSync(process.argv[1]) : '';
const isMain = entry === resolve(new URL(import.meta.url).pathname) || entry.endsWith('/cli/tcb.ts');
if (isMain) {
  main(process.argv.slice(2)).then(
    (code) => {
      if (code >= 0) process.exit(code);
    },
    (err: unknown) => {
      const e = err as Error;
      process.stderr.write(`tcb: ${e.message}\n`);
      process.exit(e instanceof Usage ? 2 : e instanceof NoServer ? 3 : e instanceof TimedOut ? 4 : 1);
    },
  );
}

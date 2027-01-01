// Local HTTP + WebSocket API (SAF-1, UI-*, CLI-*). Binds 127.0.0.1, a token kept across restarts, Host/Origin check.

import { randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, extname, join, normalize, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer, type WebSocket } from 'ws';
import { artifactFile, IMAGE_TYPES, leftOutWhy, sizeText } from '../artifacts.ts';
import type { Engine } from '../engine/engine.ts';
import { ENTER_AFTER_MS } from '../sessions.ts';
import { formatDiagnostic, INTERVIEW_STAGE } from '../config/load.ts';
import { activityOf, informText, notable, stageTitle } from '../engine/explain.ts';
import { isWaiting, openTickets, pendingOf } from '../engine/order.ts';
import { dismissOff, offView } from '../engine/uptime.ts';

/** A key kept in the run folder. SAF-1: the token of the last start, so open windows keep working after a restart. */
function keptToken(runDir: string, name = 'server.token'): string | null {
  try {
    const t = readFileSync(join(runDir, name), 'utf8').trim();
    return /^[A-Za-z0-9_-]{24,}$/.test(t) ? t : null;
  } catch {
    return null;
  }
}
import { Hub, parseItemId, TOOL_DOCS, TOOLS_BY_ROLE } from '../engine/hub.ts';
import { OpError, runOp, SECTION_TITLES, type OpAction, type Section, upgradeAll } from '../engine/ops.ts';
import { loadSource, parseLine } from '../engine/sources.ts';
import { selfReport } from '../footprint.ts';
import { observe, parseSince } from '../observe.ts';
import { OfferedMetrics } from '../prometheus.ts';
import { FINAL, type Item } from '../store.ts';
import { codeCommit, staleNotice } from '../util/commit.ts';

const UI_DIST = resolve(fileURLToPath(import.meta.url), '../../../ui/dist');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2' };
/** A cancelled or dropped item older than this leaves the lists (CLI-13). */
const OLD_AFTER = 24 * 3600_000;
/** SAF-9: how soon a deleted key file is made anew */
const KEY_CHECK_MS = 2000;

export interface ServeOpts {
  port?: number;
  token?: string;
}

export class WfServer {
  e: Engine;
  hub: Hub;
  http: Server;
  wss: WebSocketServer;
  token: string;
  port = 0;
  /** CLI-7: the commit of the code this server started from. */
  commit: string | null;
  private codeNow = { at: 0, commit: null as string | null };
  private clients = new Set<WebSocket>();
  private changeTimer?: NodeJS.Timeout;
  /** MET-80: made at the first reading, so a flow that does not offer its figures has none */
  private offered?: OfferedMetrics;
  /** SAF-9: looks after the key file while the server runs */
  private keyTimer?: NodeJS.Timeout;
  private closed = false;
  /** why the key could not be kept, said once */
  private keyError: string | null = null;

  constructor(e: Engine, hub: Hub, o: ServeOpts = {}) {
    this.e = e;
    this.hub = hub;
    this.token = o.token ?? keptToken(e.runDir) ?? randomBytes(18).toString('base64url');
    this.commit = codeCommit();
    this.http = createServer((req, res) => void this.handle(req, res));
    this.wss = new WebSocketServer({ noServer: true });
    this.http.on('upgrade', (req, sock, head) => {
      const why = this.reject(req);
      if (why) {
        sock.write(`HTTP/1.1 ${why.status} ${why.msg}\r\n\r\n`);
        sock.destroy();
        return;
      }
      this.wss.handleUpgrade(req, sock, head, (ws) => this.onSocket(ws));
    });
    e.on('changed', () => {
      this.keepMetricsKey();
      this.notify();
    });
    e.sessions.on('data', (id: string, data: string) => {
      for (const c of this.clients) if ((c as WsState).attached === id) send(c, { t: 'data', session: id, data });
    });
    e.sessions.on('exit', (id: string) => {
      for (const c of this.clients) if ((c as WsState).attached === id) send(c, { t: 'exit', session: id });
      this.notify();
    });
  }

  /** `args`: the serve options besides the port, kept in server.json so `tcb restart` can reuse them (CLI-11).
   * `ownGroup`: it was started in a group of its own (CLI-21). */
  async listen(port: number, args: string[] = [], ownGroup = false): Promise<number> {
    await new Promise<void>((res, rej) => {
      this.http.once('error', rej);
      this.http.listen(port, '127.0.0.1', () => res());
    });
    this.port = (this.http.address() as AddressInfo).port;
    this.e.url = () => `http://127.0.0.1:${this.port}`;
    this.e.token = this.token;
    this.e.writeToken(this.token);
    this.keepMetricsKey();
    writeFileSync(join(this.e.runDir, 'server.json'), JSON.stringify({ port: this.port, pid: process.pid, args, own_group: ownGroup }), { mode: 0o600 });
    return this.port;
  }

  async close() {
    this.closed = true;
    clearInterval(this.keyTimer);
    for (const c of this.clients) c.close();
    this.wss.close();
    await new Promise<void>((r) => this.http.close(() => r()));
    this.http.closeAllConnections?.();
    rmSync(join(this.e.runDir, 'server.json'), { force: true });
  }

  get url() {
    return `http://127.0.0.1:${this.port}/?token=${this.token}`;
  }

  private notify() {
    if (this.changeTimer) return;
    this.changeTimer = setTimeout(() => {
      this.changeTimer = undefined;
      for (const c of this.clients) send(c, { t: 'changed' });
    }, 150);
  }

  // ------------------------------------------------------------ security (SAF-1)

  /** Only this computer, and no web page of another address. */
  private foreign(req: IncomingMessage): { status: number; msg: string } | null {
    const okHosts = [`127.0.0.1:${this.port}`, `localhost:${this.port}`];
    if (!okHosts.includes(String(req.headers.host ?? ''))) return { status: 403, msg: 'Forbidden host' };
    const origin = req.headers.origin;
    if (origin && !okHosts.map((h) => `http://${h}`).includes(origin)) return { status: 403, msg: 'Forbidden origin' };
    return null;
  }

  private reject(req: IncomingMessage): { status: number; msg: string } | null {
    const foreign = this.foreign(req);
    if (foreign) return foreign;
    const url = new URL(req.url ?? '/', 'http://x');
    const auth = String(req.headers.authorization ?? '');
    const cookie = /(?:^|;\s*)tcb_token=([^;]+)/.exec(String(req.headers.cookie ?? ''))?.[1];
    const given = auth.startsWith('Bearer ') ? auth.slice(7) : (url.searchParams.get('token') ?? cookie);
    if (given !== this.token) return { status: 401, msg: 'Unauthorized' };
    return null;
  }

  // ------------------------------------------------------------ figures for a collector (MET-81, SAF-9)

  /** The key that reads the figures and nothing else; made anew when its file is gone. */
  private metricsKey(): string {
    const file = join(this.e.runDir, 'metrics.key');
    if (existsSync(file) && statSync(file).mode & 0o077) chmodSync(file, 0o600);
    const kept = keptToken(this.e.runDir, 'metrics.key');
    if (kept) return kept;
    const key = randomBytes(24).toString('base64url');
    writeFileSync(file, key, { mode: 0o600 });
    return key;
  }

  /** The key is there as soon as the flow offers its figures, so a collector can be pointed at it. */
  private keepMetricsKey() {
    if (this.closed || !this.e.latest?.wf.offer_metrics) {
      clearInterval(this.keyTimer);
      this.keyTimer = undefined;
      return;
    }
    // a collector that cannot read the file asks for nothing, so a deleted key has to come back by itself
    this.keyTimer ??= setInterval(() => this.keepMetricsKey(), KEY_CHECK_MS).unref();
    try {
      if (!existsSync(join(this.e.runDir, 'metrics.key'))) this.metricsKey();
      this.keyError = null;
    } catch (err) {
      // the work goes on; a collector that reads the address is told the same
      const why = (err as Error).message;
      if (why !== this.keyError) console.error(`tcb: the key for /metrics could not be kept: ${why}`);
      this.keyError = why;
    }
  }

  private metrics(req: IncomingMessage, res: ServerResponse) {
    const say = (status: number, msg: string, headers: Record<string, string> = {}) => void res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', ...headers }).end(`${msg}\n`);
    const foreign = this.foreign(req);
    if (foreign) return say(foreign.status, foreign.msg);
    if (!this.e.latest?.wf.offer_metrics) return say(404, "This flow does not offer its figures. Set `offer_metrics: true` in the flow's settings to switch that on.");
    try {
      const given = Buffer.from(String(req.headers.authorization ?? ''));
      const wanted = Buffer.from(`Bearer ${this.metricsKey()}`);
      if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return say(401, 'Send the key in run/metrics.key of the flow as a Bearer token.', { 'www-authenticate': 'Bearer' });
      if (req.method !== 'GET') return say(405, 'The figures can only be read (GET).', { allow: 'GET' });
      this.offered ??= new OfferedMetrics(this.e.store);
      const body = this.offered.read(this.e.now());
      res.writeHead(200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8', 'cache-control': 'no-store' }).end(body);
    } catch (err) {
      say(500, `Towercab could not work out the figures: ${(err as Error).message}`);
    }
  }

  // ------------------------------------------------------------ HTTP

  private async handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    if (url.pathname === '/metrics') return this.metrics(req, res);
    const why = this.reject(req);
    if (why) {
      res.writeHead(why.status, { 'content-type': 'text/plain' }).end(`${why.msg}\n`);
      return;
    }
    try {
      if (!url.pathname.startsWith('/api/')) return this.static(url, res);
      const artifact = req.method === 'GET' && /^\/api\/items\/([^/]+)\/artifacts\/([^/]+)$/.exec(url.pathname);
      if (artifact) return await this.artifact(artifact[1], artifact[2], url.searchParams.get('download') === '1', res);
      const body = req.method === 'POST' ? await readJson(req) : {};
      const out = await this.route(req.method ?? 'GET', url, body, req);
      json(res, 200, out);
    } catch (err) {
      const status = err instanceof OpError ? err.status : 400;
      json(res, status, { error: (err as Error).message });
    }
  }

  /** UI-54: one artifact as it is. An agent wrote it, so an answer opened by itself cannot run anything:
   * no scripts, an origin of its own, no guessing of the type, and HTML is plain text. */
  private async artifact(item: string, id: string, download: boolean, res: ServerResponse) {
    const row = this.e.store.artifacts(this.e.mustItem(parseItemId(item)).id).find((a) => a.id === id);
    const data = row?.state === 'kept' ? await readFile(artifactFile(this.e.runDir, row)).catch(() => null) : null;
    if (!row || !data) throw new OpError(404, 'This artifact is not there any more.');
    const type = row.kind === 'image' ? IMAGE_TYPES[extname(row.path).toLowerCase()] : row.kind === 'file' ? undefined : 'text/plain; charset=utf-8';
    const name = encodeURIComponent(basename(row.path)).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    res
      .writeHead(200, {
        'content-type': type ?? 'application/octet-stream',
        'content-length': data.length,
        'content-disposition': `${download || !type ? 'attachment' : 'inline'}; filename*=UTF-8''${name}`,
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        'x-content-type-options': 'nosniff',
        'cross-origin-resource-policy': 'same-origin',
        'cache-control': 'no-store',
      })
      .end(data);
  }

  private static(url: URL, res: ServerResponse) {
    const token = url.searchParams.get('token');
    const headers: Record<string, string> = {};
    if (token) headers['set-cookie'] = `tcb_token=${token}; HttpOnly; SameSite=Strict; Path=/`;
    let p = normalize(url.pathname).replace(/^\/+/, '');
    if (!p || !existsSync(join(UI_DIST, p)) || statSync(join(UI_DIST, p)).isDirectory()) p = 'index.html';
    const file = join(UI_DIST, p);
    if (!file.startsWith(UI_DIST) || !existsSync(file)) {
      res.writeHead(200, { 'content-type': 'text/plain', ...headers }).end('tcb: the UI is not built. Run npm run build.\n');
      return;
    }
    // hashed assets may be cached forever; the page itself never, so a rebuilt UI loads at once
    const cache = p === 'index.html' ? 'no-cache' : 'public, max-age=31536000, immutable';
    res.writeHead(200, { 'content-type': MIME[extname(file)] ?? 'application/octet-stream', 'cache-control': cache, ...headers }).end(readFileSync(file));
  }

  private async route(method: string, url: URL, body: Record<string, unknown>, req: IncomingMessage): Promise<unknown> {
    const parts = url.pathname.split('/').filter(Boolean).slice(1);
    const e = this.e;
    const q = url.searchParams;
    const [a, b, c] = parts;
    if (method === 'GET' && a === 'status') return this.status();
    if (method === 'GET' && a === 'state') return this.state();
    // MET-60, UI-40, CLI-18: the Observability tab's panels, and what Towercab itself uses (MET-51)
    if (method === 'GET' && a === 'stats') {
      let since: number | 'change';
      try {
        since = parseSince(q.get('since'));
      } catch (err) {
        throw new OpError(400, (err as Error).message);
      }
      const now = e.now();
      const by = (k: string) => q.get(k) || undefined;
      const r = observe(e.store, { now, since, flow: by('flow'), level: by('level'), repo: by('repo'), agent: by('agent'), github: e.watch.view(), plugins: e.facts.view() });
      return { ...r, self: this.footprint(now, since === 'change' ? now - r.axis.from : since) };
    }
    if (method === 'POST' && a === 'reload') return e.reload();
    if (method === 'POST' && a === 'load') return loadSource(e, String(body.source), { repo: body.repo as string | undefined });
    if (method === 'POST' && a === 'off' && b === 'dismiss') {
      dismissOff(e.store);
      e.changed();
      return { ok: true };
    }
    // CLI-20: without `refs` it only lists
    if (method === 'POST' && a === 'sync') return e.tickets.sync(String(body.source), Array.isArray(body.refs) ? body.refs.map(String) : undefined);
    if (a === 'agent') {
      const sid = String(req.headers['x-tcb-session'] ?? '');
      if (method === 'GET' && b === 'tools') {
        const row = e.store.session(sid);
        const role = row?.role ?? 'step';
        return (TOOLS_BY_ROLE[role] ?? []).map((n) => ({ name: n, ...TOOL_DOCS[n] }));
      }
      return this.hub.tool(sid, String(b), body);
    }
    if (a === 'ops' && !b && method === 'POST') {
      // CLI-12: only upgrade runs on every item at once; other actions stay one item at a time
      if (body.action !== 'upgrade') throw new OpError(400, `only upgrade runs on all items; '${String(body.action)}' takes one item`);
      return upgradeAll(e, String(body.reason ?? ''), 'owner');
    }
    if (a === 'items') {
      if (!b && method === 'GET') return this.items(q.get('section'), q.get('stage'), q.get('status'), q.get('all') === '1');
      if (!b && method === 'POST') {
        const input = body.line ? { ...parseLine(String(body.line), e.global().autonomy.levels), ...strip(body, ['line']) } : body;
        const it = e.create(input as never);
        return this.hub.describe(it);
      }
      const id = parseItemId(String(b));
      const item = e.mustItem(id);
      if (!c && method === 'GET') return this.hub.describe(item);
      if (c === 'op' && method === 'POST') {
        const it = await runOp(e, id, { action: body.action as OpAction, args: (body.args as string[]) ?? [], opts: (body.opts as Record<string, string>) ?? {}, reason: String(body.reason ?? ''), rev: body.rev as number | undefined, by: 'owner' });
        return this.hub.describe(it);
      }
      if (c === 'decide' && method === 'POST') return this.decide(item, body);
      // UI-16: a written answer goes straight to the agent that asked
      if (c === 'answer' && method === 'POST') return { ok: true, ...this.hub.answer(item, String(body.text ?? ''), body.decision === undefined ? undefined : Number(body.decision)) };
      // ENG-16: the interview's form
      if (c === 'interview' && method === 'POST') {
        const r = e.answerInterview(item, (body.fields as Record<string, unknown>) ?? {});
        if (!r.ok) throw new OpError(409, r.message);
        return r;
      }
      // AGT-9: the coordinator starts when the person asks for it
      if (c === 'coordinator' && method === 'POST') {
        if (!e.global().coordinator) throw new OpError(409, 'this flow has no coordinator');
        if (isWaiting(item)) throw new OpError(409, `WI-${id} has not started yet, so it has no agents. Start it now first, or wait until what it runs after is finished.`);
        await this.hub.startCoordinator(id, !!e.store.session(this.hub.coordId(id)));
        // started during the interview, it is told what to ask
        if (item.stage === INTERVIEW_STAGE) this.hub.queue(this.hub.coordId(id), informText(e, item, 'interview_waiting', { missing: Object.keys(e.interviewMissing(item)) }), true, id);
        return { ok: true, session: this.hub.coordId(id) };
      }
      if (c === 'log' && method === 'GET') return e.store.events(id, Number(q.get('after') ?? 0));
      if (c === 'diff' && method === 'GET') return this.hub.changesOf(item, q.get('attempt') === '1', q.get('stat') === '1');
      if (c === 'artifacts' && method === 'GET') {
        const rows = e.store.artifacts(id);
        const as = (r: (typeof rows)[number]) => ({ id: r.id, name: r.path, repo: r.repo, step: r.step });
        return {
          artifacts: rows.filter((r) => r.state === 'kept').map((r) => ({ ...as(r), kind: r.kind, size: sizeText(r.size) })),
          left_out: rows.filter((r) => r.state !== 'kept' && r.state !== 'removed').map((r) => ({ ...as(r), why: leftOutWhy(r) })),
          removed: rows.length > 0 && rows.every((r) => r.state === 'removed'),
        };
      }
      if (c === 'purge' && method === 'POST') {
        e.purge(id);
        return { ok: true };
      }
    }
    if (a === 'sessions' && b) {
      const row = e.store.session(b);
      if (!row) throw new OpError(404, `no session ${b}`);
      if (c === 'replay' && method === 'GET') {
        const live = e.sessions.get(b);
        return { data: e.sessions.replay(row.log), live: !!live, cols: live?.cols ?? 120, rows: live?.rows ?? 32 };
      }
      // UI-58: a cloud agent has no terminal; this is what it was told
      if (c === 'sent' && method === 'GET') return { sent: e.cloud.sent(b) };
      if (c === 'tell' && method === 'POST') {
        this.hub.tell(b, String(body.text ?? ''));
        return { ok: true };
      }
      if (c === 'send' && method === 'POST') {
        const text = String(body.text ?? '');
        const submit = body.submit !== false;
        const first = text || (submit ? '\r' : '');
        if (!this.hub.personInput(b, first)) {
          await this.hub.wake(b);
          await new Promise((r) => setTimeout(r, 300));
          if (!this.hub.personInput(b, first)) throw new OpError(409, `session ${b} is not running`);
        }
        // AGT-12: Enter is its own keystroke, after the text
        if (text && submit) setTimeout(() => this.hub.personInput(b, '\r'), ENTER_AFTER_MS).unref();
        return { ok: true };
      }
    }
    throw new OpError(404, `no route ${method} ${url.pathname}`);
  }

  private decide(item: Item, body: Record<string, unknown>) {
    const open = this.e.store.openDecisions(item.id).filter((d) => d.kind !== 'wait' || d.choices.length);
    const choice = String(body.choice ?? '');
    let d = body.decision !== undefined ? open.find((x) => x.id === Number(body.decision)) : undefined;
    d ??= open.find((x) => (body.kind ? x.kind === body.kind : x.choices.includes(choice) && x.kind !== 'wait')) ?? open.find((x) => x.choices.includes(choice));
    if (!d) throw new OpError(409, `WI-${item.id} has no open decision taking '${choice}'`);
    if (body.rev !== undefined && Number(body.rev) !== item.rev) throw new OpError(409, `WI-${item.id} changed; look again`);
    // ENG-57: the title and text as the person left them
    const texts = Array.isArray(body.texts) ? (body.texts as Record<string, unknown>[]).map((t) => ({ repo: String(t.repo), title: String(t.title ?? ''), body: String(t.body ?? '') })) : undefined;
    return this.e.decide(d.id, choice, (body.comment as string) ?? null, {}, texts);
  }

  /** MET-51: from the readings kept; asking for it reads no process. */
  private footprint(now: number, since: number) {
    const { meter, store } = this.e;
    const running = [...meter.agents().keys()].flatMap((id) => {
      const s = store.session(id);
      if (!s) return [];
      const item = s.item_id ? store.item(s.item_id) : undefined;
      return [{ session: id, item: item ? `WI-${item.id}` : null, name: s.name, title: item?.title ?? null }];
    });
    return selfReport(store, { now, since, running, error: meter.error, memory: meter.memory });
  }

  status() {
    const e = this.e;
    return {
      ok: true,
      pid: process.pid,
      port: this.port,
      commit: this.commit,
      home: e.home,
      mode: e.mode,
      workflow: e.latest ? { name: e.latest.wf.name, version: e.latest.id } : null,
      invalid: e.invalid?.map(formatDiagnostic) ?? null,
      items: e.store.items().length,
      running_sessions: e.admission.running,
      waiting_agents: e.admission.lent,
      queued: e.admission.queue.length,
      polls: e.poller.view(),
      schedules: e.scheduler.view(),
      // CLI-16
      waiting: e.store.waitingItems().map((i) => ({ item: `WI-${i.id}`, title: i.title, reason: this.hub.section(i).reason })),
      // UI-56
      off: offView(e.store, e.now()),
    };
  }

  row(item: Item) {
    const s = this.hub.section(item);
    const wf = this.e.flow(item.version_id);
    const stage = wf.stages[item.stage];
    return {
      id: item.id,
      key: `WI-${item.id}`,
      ext_key: item.key,
      title: item.title,
      stage_title: FINAL.includes(item.status) ? null : stageTitle(wf, item.stage),
      visit: this.e.store.visits(item.id, item.stage),
      max_visits: stage?.max_visits ?? 'unbounded',
      entered_at: this.e.store.trail(item.id).at(-1)?.ts ?? item.created_at,
      updated_at: item.updated_at,
      name: item.name,
      status: item.status,
      stage: item.stage,
      autonomy: item.autonomy,
      section: s.section,
      section_since: s.since,
      old: this.old(item.status, s.since),
      reason: s.reason,
      waits_for: isWaiting(item) ? pendingOf(this.e.store, item) : undefined,
      progress: this.e.progress(item),
      rev: item.rev,
      repo: item.repo ? item.repo.replace(/\.git$/, '') : null,
      ...(item.repos.length ? { repos: item.repos.map((r) => r.name || r.repo) } : {}),
      created_at: item.created_at,
    };
  }

  /** Cancelled or dropped more than a day ago: out of the way unless asked for (CLI-13). */
  private old(status: string, since: number) {
    return (status === 'cancelled' || status === 'dropped') && this.e.now() - since > OLD_AFTER;
  }

  /** A finished item's row, read again only after something about the item was written (ENG-35); only
   * its age goes on by itself. */
  private finishedRow(id: number) {
    const r = this.e.store.keep(id, 'row', () => this.row(this.e.mustItem(id)));
    return { ...r, old: this.old(r.status, r.section_since) };
  }

  items(section?: string | null, stage?: string | null, status?: string | null, all = false) {
    const { store } = this.e;
    return [...store.openItems().map((i) => this.row(i)), ...store.finishedIds().map((id) => this.finishedRow(id))]
      .sort((a, b) => a.id - b.id)
      .filter((r) => (!section || r.section === section) && (!stage || r.stage === stage) && (!status || r.status === status) && (all || !!status || !r.old));
  }

  state() {
    const e = this.e;
    const rows = this.items(null, null, null, true);
    const sections = (Object.keys(SECTION_TITLES) as Section[]).map((k) => ({ id: k, title: SECTION_TITLES[k], items: rows.filter((r) => r.section === k) }));
    // oldest first in Your move; newest first in Done
    for (const sec of sections) sec.items.sort((a, b) => (sec.id === 'done' ? b.updated_at - a.updated_at : a.entered_at - b.entered_at));
    const live = [...e.sessions.live.keys()].map((id) => e.store.session(id));
    const g = e.latest ? e.global() : null;
    const tickets = g ? openTickets(e.store, Object.keys(g.sources)) : [];
    // ENG-35: what a finished item says changes only with a write about it, or while a session of it still runs
    const brief = (id: number) => (live.some((s) => s?.item_id === id) ? this.brief(id) : e.store.keep(id, 'brief', () => this.brief(id)));
    const lately = (r: (typeof rows)[number]) => {
      const it = e.mustItem(r.id);
      return activityOf(e.flow(it.version_id), e.store.events(it.id).slice(-80), (sid) => e.store.session(sid)?.name ?? sid)
        .filter(notable)
        .map((a) => ({ ...a, item: r.key, title: r.title }));
    };
    return {
      workflow: e.latest ? { name: e.latest.wf.name, version: e.latest.id, levels: e.latest.wf.autonomy.levels, default_level: e.latest.wf.autonomy.default, level_notes: Object.fromEntries(Object.entries(e.latest.wf.autonomy.defs).map(([k, d]) => [k, d.description ?? ''])) } : null,
      invalid: e.invalid?.map(formatDiagnostic) ?? null,
      stale: staleNotice(this.commit, this.checkout()),
      // UI-56: the unexpected stops not dismissed yet
      off: offView(e.store, e.now()),
      counts: { working: rows.filter((r) => r.section === 'agent_working').length },
      // UI-18: what the home page answers from, without opening each item
      inbox: sections[0].items.map((r) => this.hub.describe(e.mustItem(r.id))),
      running: [...sections[1].items, ...sections[2].items].map((r) => this.brief(r.id)),
      finished: sections[3].items.filter((r) => !r.old).slice(0, 8).map((r) => brief(r.id)),
      // UI-18: what a person coming back would want to know, across items, newest first
      feed: rows
        .filter((r) => !r.old && e.now() - r.updated_at < 3 * 86_400_000)
        .flatMap((r) => (r.section === 'done' ? e.store.keep(r.id, 'feed', () => lately(r)) : lately(r)))
        .sort((a, b) => b.ts - a.ts)
        .slice(0, 40),
      // UI-51: what an item can also wait for
      ...(tickets.length ? { tickets } : {}),
      system: {
        // ENG-51: without those that wait for the person and gave their place away
        agents: live.filter((x) => x && x.role !== 'coordinator').length - e.admission.lent,
        max_agents: g?.limits.max_running_sessions ?? 0,
        coordinators: live.filter((x) => x?.role === 'coordinator').length,
        queued: e.admission.queue.length,
        polls: e.poller.view(),
        // UI-29: version 3 schedules, with their next run in words
        schedules: e.scheduler.view().filter((x) => x.next_words !== undefined),
        repos: g ? Object.keys(g.repos) : [],
        sources: g ? Object.entries(g.sources).map(([id, x]) => ({ id, kind: x.kind, title: x.title ?? id, description: x.description ?? null, choose: x.choose })) : [],
        routes: g ? g.workflows.map((w) => ({ id: w.id, title: w.title ?? w.id })) : [],
      },
      sections,
      your_move: sections[0].items.length,
    };
  }

  /** UI-18, UI-19: an item at a glance: where it is, the last thing reported, its links. */
  brief(id: number) {
    const item = this.e.mustItem(id);
    const d = this.hub.describe(item);
    return {
      id: d.id,
      title: d.title,
      key: d.key,
      status: d.status,
      section: d.section,
      section_since: d.section_since,
      reason: d.reason,
      waits_for: d.waits_for,
      stage_title: d.stage_title,
      progress: d.progress,
      repo: d.repo,
      ...(item.repos.length ? { repos: item.repos.map((r) => r.name || r.repo) } : {}),
      summary: d.summary,
      // UI-27: with several repositories, only their own pull requests
      links: d.repos ? d.links.filter((l) => d.repos?.some((r) => r.pull_request === l.url)) : d.links,
      last: d.activity.at(-1) ?? null,
      updated_at: item.updated_at,
      agents: d.sessions.filter((x) => x.live).map((x) => ({ id: x.id, name: x.name, glyph: x.glyph })),
    };
  }

  /** The checkout's commit now, looked up at most every 5 s. */
  private checkout(): string | null {
    if (Date.now() - this.codeNow.at > 5000) this.codeNow = { at: Date.now(), commit: codeCommit() };
    return this.codeNow.commit;
  }

  detail(id: number) {
    const item = this.e.mustItem(id);
    return {
      ...this.hub.describe(item),
      final: FINAL.includes(item.status),
    };
  }

  // ------------------------------------------------------------ WebSocket

  private onSocket(ws: WebSocket) {
    this.clients.add(ws);
    const st = ws as WsState;
    const detach = () => {
      const was = st.attached;
      if (was) {
        const n = (this.hub.viewers.get(was) ?? 1) - 1;
        if (n <= 0) this.hub.viewers.delete(was);
        else this.hub.viewers.set(was, n);
      }
      st.attached = undefined;
      st.size = undefined;
      if (was) this.fit(was);
    };
    ws.on('close', () => {
      detach();
      this.clients.delete(ws);
    });
    ws.on('message', (raw) => {
      let m: { t: string; session?: string; data?: string; cols?: number; rows?: number; ro?: boolean; direct?: boolean };
      try {
        m = JSON.parse(String(raw));
      } catch {
        return;
      }
      if (m.t === 'attach' && m.session) {
        detach();
        const row = this.e.store.session(m.session);
        if (!row) return send(ws, { t: 'error', error: `no session ${m.session}` });
        st.attached = m.session;
        // UI-17: every agent's terminal takes typing; what is sent is kept in the item's history
        st.ro = !!m.ro || !row.interactive;
        this.hub.viewers.set(m.session, (this.hub.viewers.get(m.session) ?? 0) + 1);
        send(ws, { t: 'replay', session: m.session, data: this.e.sessions.replay(row.log), ro: st.ro, live: !!this.e.sessions.get(m.session), view: this.hub.sessionView(row) });
        if (!this.e.sessions.get(m.session) && row.role === 'coordinator') void this.hub.wake(m.session);
      } else if (m.t === 'detach') detach();
      else if (m.t === 'input' && st.attached && !st.ro && typeof m.data === 'string') this.hub.personInput(st.attached, m.data);
      else if (m.t === 'resize' && st.attached && m.cols && m.rows) {
        st.size = { cols: m.cols, rows: m.rows };
        this.fit(st.attached);
      }
    });
    send(ws, { t: 'changed' });
  }

  /** UI-5: a terminal open in several places takes the smallest size, so it reads well in each. */
  private fit(session: string) {
    const live = this.e.sessions.get(session);
    const size = smallest([...this.clients].filter((c) => (c as WsState).attached === session).map((c) => (c as WsState).size));
    if (live && size && (size.cols !== live.cols || size.rows !== live.rows)) live.resize(size.cols, size.rows);
  }
}

type Size = { cols: number; rows: number };
type WsState = WebSocket & { attached?: string; ro?: boolean; size?: Size };

/** The smallest columns and rows among the viewers that told their size; null when none did. */
export function smallest(sizes: (Size | undefined)[]): Size | null {
  const known = sizes.filter((s): s is Size => !!s);
  if (!known.length) return null;
  return { cols: Math.min(...known.map((s) => s.cols)), rows: Math.min(...known.map((s) => s.rows)) };
}

function send(ws: WebSocket, m: unknown) {
  if (ws.readyState === 1) ws.send(JSON.stringify(m));
}

function json(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
}

function strip(o: Record<string, unknown>, keys: string[]) {
  return Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const s = Buffer.concat(chunks).toString('utf8');
  if (!s.trim()) return {};
  try {
    return JSON.parse(s) as Record<string, unknown>;
  } catch {
    throw new OpError(400, 'body is not JSON');
  }
}

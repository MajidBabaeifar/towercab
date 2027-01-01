// A flow whose agents work in Claude's cloud, for tests: GitHub is the fake one over local bare repositories,
// Claude Code is tests/fake-claude.mjs, and the test itself plays the agent in the cloud.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { GhCli } from '../src/github.ts';
import type { Decision, Item } from '../src/store.ts';
import { boot, gitRepo, until, type Booted } from './helpers.ts';

/** the test's own git, whatever git settings a test gives Towercab */
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' };
const as = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
export const CHECK = (conclusion: string) => [{ __typename: 'CheckRun', workflowName: 'CI', name: 'test', status: 'COMPLETED', conclusion, detailsUrl: 'https://github.com/me/app/actions/runs/1/job/11' }];
export const REPORT = { summary: 'Built it.', title: 'feat: mine', body: 'Changes it.' };

export interface FakeSession {
  id: string;
  task: string;
  name: string;
  cwd: string;
  files: string[];
  env: string[];
  messages: string[];
}

export interface CloudHome {
  home: string;
  root: string;
  boot(o?: { scale?: number; overrides?: Record<string, string> }): Promise<Booted>;
  github(): Record<string, any>;
  setGithub(patch: Record<string, unknown>): void;
  claude(): { sessions: FakeSession[]; local?: { cwd: string; files: string[]; argv: string[] }[]; starts?: number };
  setClaude(patch: Record<string, unknown>): void;
  git(repo: string, ...args: string[]): string;
  /** a commit the agent (or anyone) pushes on a branch; gives its id */
  commit(repo: string, branch: string, file: string, text: string): string;
  /** what a session pushes as its report */
  report(repo: string, code: string, body: Record<string, unknown> | string): void;
  branches(repo: string): string[];
}

export interface HomeOpts {
  files?: Record<string, string>;
  /** files of the project me/app */
  project?: Record<string, string>;
  github?: Record<string, unknown>;
  /** extra front matter of the two agents, and extra lines of the flow and settings.yaml */
  builder?: string;
  reviewer?: string;
  flow?: string;
  settings?: string;
  steps?: string;
}

const STEPS = `      - name: build
        agent: builder
      - name: review
        agent: reviewer
      - name: open pull request
        github: open_pull_request
      - name: checks
        github: wait_for_checks
      - name: merge
        github: merge
`;

export function cloudHome(o: HomeOpts = {}): CloudHome {
  const root = mkdtempSync(join(tmpdir(), 'tcb-cloud-'));
  const home = join(root, 'flow');
  const agent = (extra: string) => `---\nruns_on: claude\nsandbox: false\n${extra}---\n`;
  const all: Record<string, string> = {
    'agents/builder.md': `${agent(o.builder ?? '')}Build {{item.title}}. {{feedback}}\n`,
    'agents/reviewer.md': `${agent(`read_only: true\n${o.reviewer ?? ''}`)}Review {{item.title}}.\n`,
    'settings.yaml': `sources:\n  build now:\n    title: Build now\n    description: Build it.\n${o.settings ?? ''}`,
    'workflow.yaml': `version: 3
name: t
autonomy:
  free:
    default: true
    ask_me_before: []
flows:
  ship:
${o.flow ?? ''}    starts_from: [build now]
    steps:
${o.steps ?? STEPS}    on_fail: build
`,
    ...o.files,
  };
  for (const [p, c] of Object.entries(all)) {
    mkdirSync(dirname(join(home, p)), { recursive: true });
    writeFileSync(join(home, p), c);
  }
  const remotes = join(root, 'remotes');
  for (const name of ['me/app', 'me/two', 'them/lib']) {
    const src = gitRepo(join(root, 'src', name));
    if (name === 'me/app' && o.project) {
      for (const [p, c] of Object.entries(o.project)) {
        mkdirSync(dirname(join(src, p)), { recursive: true });
        writeFileSync(join(src, p), c, { mode: 0o755 });
      }
      execFileSync('git', ['add', '-A', '-f'], { cwd: src, env });
      execFileSync('git', [...as, 'commit', '-qm', 'files'], { cwd: src, env });
    }
    mkdirSync(dirname(join(remotes, name)), { recursive: true });
    execFileSync('git', ['clone', '-q', '--bare', src, join(remotes, `${name}.git`)]);
  }
  const hub = join(root, 'github.json');
  writeFileSync(hub, JSON.stringify({ remotes, repos: ['me/app', 'me/two', 'them/lib'].map((name) => ({ name, base: 'main' })), checks: CHECK('SUCCESS'), workflows: true, rights: { 'them/lib': { viewerPermission: 'READ' } }, calls: [], ...o.github }));
  const claude = join(root, 'claude.json');
  writeFileSync(claude, JSON.stringify({ sessions: [] }));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  symlinkSync(resolve('tests/fake-claude.mjs'), join(bin, 'claude'));
  const patch = (file: string, p: Record<string, unknown>) => {
    writeFileSync(`${file}.t`, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), ...p }));
    renameSync(`${file}.t`, file);
  };
  const h: CloudHome = {
    home,
    root,
    boot(b = {}) {
      process.env.FAKE_GH_STATE = hub;
      process.env.FAKE_CLAUDE_STATE = claude;
      process.env.CLAUDE_CONFIG_DIR = join(root, 'config');
      mkdirSync(join(root, 'config'), { recursive: true });
      // no test reaches a real claude, whatever goes wrong
      if (!process.env.PATH?.startsWith(bin)) process.env.PATH = `${bin}:${process.env.PATH}`;
      return boot(home, { mock: false, scale: b.scale, engine: { adapterOverride: b.overrides ?? {}, github: new GhCli([process.execPath, resolve('tests/fake-gh.mjs')]), githubUrl: `file://${remotes}` } });
    },
    github: () => JSON.parse(readFileSync(hub, 'utf8')),
    setGithub: (p) => patch(hub, p),
    claude: () => JSON.parse(readFileSync(claude, 'utf8')),
    setClaude: (p) => patch(claude, p),
    git: (repo, ...args) => execFileSync('git', ['--git-dir', join(remotes, `${repo}.git`), ...args], { encoding: 'utf8', env }).trim(),
    commit(repo, branch, name, text) {
      const w = mkdtempSync(join(root, 'work-'));
      execFileSync('git', ['clone', '-q', '--branch', branch, join(remotes, `${repo}.git`), w], { env });
      mkdirSync(dirname(join(w, name)), { recursive: true });
      writeFileSync(join(w, name), text, { mode: 0o755 });
      execFileSync('git', ['add', '-f', name], { cwd: w, env });
      execFileSync('git', [...as, 'commit', '-qm', name], { cwd: w, env });
      execFileSync('git', ['push', '-q', 'origin', `HEAD:${branch}`], { cwd: w, env });
      return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: w, encoding: 'utf8', env }).trim();
    },
    report(repo, code, body) {
      const dir = ['--git-dir', join(remotes, `${repo}.git`)];
      const run = (args: string[], input: string) => execFileSync('git', [...dir, ...as, ...args], { encoding: 'utf8', input, env }).trim();
      const blob = run(['hash-object', '-w', '--stdin'], typeof body === 'string' ? body : JSON.stringify(body));
      const tree = run(['mktree'], `100644 blob ${blob}\treport.json\n`);
      // a new commit each time, also for the same words
      const at = run(['commit-tree', tree, '-m', `report ${Math.random()}`], '');
      run(['update-ref', `refs/heads/${code}-report`, at], '');
    },
    branches: (repo) => h.git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean),
  };
  return h;
}

export const create = (b: Booted, o: { repo?: string | string[]; fields?: Record<string, unknown>; title?: string } = {}): Item =>
  b.e.create({ title: o.title ?? 'Mine', source: 'build now', repo: o.repo ?? 'github:me/app', fields: { where: 'cloud', ...o.fields } });

export const WAIT = 20_000;
export const cloudOf = (b: Booted, id: number, n: number) => b.store.clouds(id)[n - 1];
/** The n-th session of an item, once Towercab knows its link. */
export const session = (h: CloudHome, b: Booted, id: number, n: number) => until(() => (cloudOf(b, id, n)?.session ? h.claude().sessions.find((s) => s.id === cloudOf(b, id, n).session) : null), WAIT, `session ${n}`);
export const status = (b: Booted, id: number, s: string) => until(() => (b.e.mustItem(id).status === s ? b.e.mustItem(id) : null), WAIT, s);
export const card = (b: Booted, id: number, title?: RegExp): Promise<Decision> => until(() => b.store.openDecisions(id).find((d) => d.kind === 'cloud' && (!title || title.test(String(d.data.title)))), WAIT, `the card ${title ?? ''}`);
export const section = (b: Booted, id: number) => b.hub.section(b.e.mustItem(id));

/** The builder of session n commits, pushes and reports. */
export function built(h: CloudHome, b: Booted, id: number, n: number, o: { file?: string; text?: string; report?: Record<string, unknown>; repo?: string } = {}): string {
  const c = cloudOf(b, id, n);
  const repo = o.repo ?? 'me/app';
  const commit = h.commit(repo, c.code, o.file ?? `${n}.txt`, o.text ?? 'x');
  h.report(repo, c.code, { task: c.task, status: 'finished', commit, report: { ...REPORT, ...o.report } });
  return commit;
}

/** The reviewer of session n says yes or no. */
export function judged(h: CloudHome, b: Booted, id: number, n: number, verdict: 'pass' | 'fail', notes = '', repo = 'me/app') {
  const c = cloudOf(b, id, n);
  h.report(repo, c.code, { task: c.task, status: 'finished', commit: c.given, report: { summary: 'Looked.' }, verdict: { verdict, notes } });
}

/** The agent of a step on this computer, played by the test, hands in its outputs. */
export async function submit(b: Booted, id: number, step: string, outputs: Record<string, unknown>) {
  const s = await until(() => b.store.sessions(id).find((x) => x.name === step && x.adapter === 'claude' && b.e.submitters.get(x.id)), WAIT, `${step} here`);
  const r = (await b.hub.tool(s.id, 'tcb_submit', { outputs })) as { ok: boolean; message: string };
  if (!r.ok) throw new Error(r.message);
}

export async function run(h: CloudHome, fn: (b: Booted) => Promise<void>, o?: Parameters<CloudHome['boot']>[0]) {
  const b = await h.boot(o);
  try {
    await fn(b);
  } finally {
    await b.close();
  }
}

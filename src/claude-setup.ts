// AGT-20: how a Claude Code session starts without the person's own setup (instructions, skills, hooks,
// memory, plugins), and what of their settings stays because it keeps agents safe or signed in.

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Settings that say how Claude Code signs in, and how long it keeps conversations. */
const KEPT = ['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'gcpAuthRefresh', 'forceLoginMethod', 'forceLoginOrgUUID', 'cleanupPeriodDays'];
/** Permission settings that make Claude Code stricter when they are on. Off is not taken over: these settings outrank
 * the repository's, so it would undo what the repository turned on. */
const STRICT = ['denyInsteadOfPrompting', 'disableAutoMode', 'disableBypassPermissionsMode', 'blockReadsOutsideWorkingDirectories'];
/** Variables in the person's settings that reach their model provider; the rest is their own setup. */
const SIGN_IN_ENV = /^(ANTHROPIC_|AWS_|GOOGLE_|GCLOUD_|CLOUD_ML_|VERTEX_|CLAUDE_CODE_(USE_|SKIP_|OAUTH_|API_KEY_|CLIENT_)|(HTTPS?|NO|ALL)_PROXY$|NODE_EXTRA_CA_CERTS$)/i;

export interface WithoutSetup {
  args: string[];
  env: Record<string, string>;
  /** goes into the session's `--settings` */
  settings: Obj;
  /** goes into the `permissions` of those settings, beside Towercab's own rules */
  permissions: { deny: string[] } & Obj;
}

/** The instruction files of `dir`, by every path Claude Code may know them by. */
function instructionsIn(dir: string): string[] {
  const names = ['CLAUDE.md', 'CLAUDE.local.md', 'AGENTS.md', '.claude/CLAUDE.md', '.claude/CLAUDE.local.md', '.claude/AGENTS.md'];
  return [...names.flatMap((n) => byEveryPath(join(dir, n))), join(dir, '.claude', 'rules', '**')];
}

/** A link is matched by the file it leads to, so that one is named too. */
function byEveryPath(file: string): string[] {
  try {
    return [...new Set([file, realpathSync(file)])];
  } catch {
    return [file];
  }
}

function above(dir: string): string[] {
  const up = dirname(dir);
  return up === dir ? [] : [up, ...above(up)];
}

export function claudeDir(env: Record<string, string | undefined>, home = homedir()): string {
  return env.CLAUDE_CONFIG_DIR ?? join(home, '.claude');
}

/** What a session in `cwd` gets so that it loads what the folder says itself and nothing of the person's. Throws
 * when the person's settings cannot be read, because the commands they refuse would then be allowed. */
export function withoutSetup(cwd: string, env: Record<string, string | undefined>, home = env.HOME ?? homedir()): WithoutSetup {
  const dir = claudeDir(env, home);
  const own = ownSettings(join(dir, 'settings.json'));
  const perms = isObj(own.permissions) ? own.permissions : {};
  const auto = isObj(own.autoMode) ? own.autoMode : {};
  const sandbox = strictSandbox(own.sandbox, dir);
  const strict = Object.fromEntries(['soft_deny', 'hard_deny', 'deny'].flatMap((k) => (strings(auto[k]).length ? [[k, auto[k]]] : [])));
  const excluded = [...instructionsIn(dir), join(dir, 'rules', '**'), ...above(resolve(cwd)).flatMap(instructionsIn)];
  return {
    args: ['--setting-sources', 'project,local'],
    env: {
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      ...Object.fromEntries(Object.entries(isObj(own.env) ? own.env : {}).flatMap(([k, v]) => (SIGN_IN_ENV.test(k) ? [[k, String(v)]] : []))),
    },
    settings: {
      claudeMdExcludes: [...new Set(excluded)],
      ...Object.fromEntries(KEPT.flatMap((k) => (own[k] === undefined ? [] : [[k, own[k]]]))),
      ...(sandbox ? { sandbox } : {}),
      ...(Object.keys(strict).length ? { autoMode: strict } : {}),
    },
    permissions: {
      deny: fromHere(strings(perms.deny), dir),
      ...(strings(perms.ask).length ? { ask: fromHere(strings(perms.ask), dir) } : {}),
      ...Object.fromEntries(STRICT.flatMap((k) => (perms[k] ? [[k, perms[k]]] : []))),
    },
  };
}

/** The parts of the person's sandbox that can only make a session stricter. The rest would outrank the repository's own
 * sandbox and loosen it, or is something the person allows. */
function strictSandbox(v: unknown, dir: string): Obj | null {
  if (!isObj(v)) return null;
  const [fs, net, cred] = [v.filesystem, v.network, v.credentials].map((x) => (isObj(x) ? x : {}));
  const only = (o: Obj, keys: string[], value: unknown) => keys.flatMap((k) => (o[k] === value ? [[k, value]] : []));
  const lists = (o: Obj, keys: string[], map = (x: unknown) => [x]) => keys.map((k) => [k, Array.isArray(o[k]) ? o[k].flatMap(map) : []] as const).filter(([, x]) => x.length);
  // a path that is not absolute starts at the settings file it stands in
  const place = (p: unknown) => (typeof p === 'string' && !/^[/~]/.test(p) ? [p, join(dir, p)] : [p]);
  const path = (x: unknown) => (isObj(x) ? place(x.path).map((p) => ({ ...x, path: p })) : place(x));
  // a masked credential is hidden too, but comes with hosts that get it, so it is refused instead
  const hidden = (key: string) => (x: unknown) => (isObj(x) && (x.mode === 'deny' || x.mode === 'mask') ? (key === 'path' ? place(x.path) : [x[key]]).map((y) => ({ [key]: y, mode: 'deny' })) : []);
  const parts: Obj = {
    ...Object.fromEntries([...only(v, ['enabled', 'failIfUnavailable'], true), ...only(v, ['allowUnsandboxedCommands', 'autoAllowBashIfSandboxed'], false)]),
    filesystem: Object.fromEntries(lists(fs, ['denyRead', 'denyWrite', 'deny', 'ask'], path)),
    network: Object.fromEntries([...only(net, ['strictAllowlist'], true), ...only(net, ['covers'], 'everything'), ...lists(net, ['deniedDomains', 'deny', 'ask'])]),
    credentials: Object.fromEntries([...(cred.preset && cred.preset !== 'none' ? [['preset', cred.preset]] : []), ...lists(cred, ['files'], hidden('path')), ...lists(cred, ['envVars'], hidden('name'))]),
  };
  const kept = Object.entries(parts).filter(([, x]) => !isObj(x) || Object.keys(x).length);
  return kept.length ? Object.fromEntries(kept) : null;
}

/** `Read(/x)` means a path beside the settings file it stands in, and these rules move to another place. */
function fromHere(rules: string[], dir: string): string[] {
  return rules.flatMap((r) => {
    const m = /^(Read|Edit|Write|MultiEdit|NotebookEdit|Glob|Grep|LS)\(\/(?!\/)(.*)\)$/.exec(r);
    return m ? [r, `${m[1]}(/${join(dir, m[2])})`] : [r];
  });
}

function ownSettings(file: string): Obj {
  if (!existsSync(file)) return {};
  try {
    const v: unknown = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (isObj(v)) return v;
  } catch {}
  throw new Error(`Your Claude Code settings (${file}) cannot be read, so Towercab does not know which commands they refuse. Correct that file, then try again.`);
}

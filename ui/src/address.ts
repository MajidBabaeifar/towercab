// What the page's address says (UI-7, UI-41, UI-48). No browser here, so tests can read it.

/** MET-61: the time range and the filters; what was not chosen is not there. */
export interface View {
  since?: string;
  flow?: string;
  level?: string;
  repo?: string;
  agent?: string;
}

export interface Route {
  item?: string;
  tab?: string;
  session?: string;
  page?: 'observability';
  view?: View;
}

const KEYS = ['since', 'flow', 'level', 'repo', 'agent'] as const;
const TABS = ['overview', 'changes', 'artifacts', 'agents', 'history'];

/** `7d`, `24h`, or `change`; anything else is the usual 30 days */
const isSince = (s: string) => s === 'change' || /^\d+[hdw]$/.test(s);

/** #/<item>, #/<item>/<tab>, #/<item>/agents/<session>, #/observability?<view> */
export function readHash(hash: string): Route {
  const [path, query] = hash.split('?');
  const [, a, b, c] = path.split('/');
  if (!a) return {};
  // item keys are WI-<n>, so a page's name never clashes with one; `stats` is its name before UI-40
  if (a === 'observability' || a === 'stats') {
    const q = new URLSearchParams(query ?? '');
    const view: View = {};
    for (const k of KEYS) {
      const v = q.get(k);
      if (v && (k !== 'since' || isSince(v))) view[k] = v;
    }
    return { page: 'observability', view };
  }
  const item = decodeURIComponent(a);
  if (!b) return { item };
  if (b === 'outputs') return { item, tab: 'overview' };
  if (TABS.includes(b)) return { item, tab: b, session: c ? decodeURIComponent(c) : undefined };
  // an older link straight to a session
  return { item, tab: 'agents', session: decodeURIComponent(b) };
}

/** The query of a view, in one order, so the same choice is always the same address. */
export function viewQuery(v: View): string {
  return new URLSearchParams(KEYS.flatMap((k) => (v[k] ? [[k, v[k] as string]] : []))).toString();
}

export const viewHash = (v: View): string => {
  const q = viewQuery(v);
  return `/observability${q ? `?${q}` : ''}`;
};

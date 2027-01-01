// Expression environment, references and naming for an item (WF-13, WF-14).

import type { ExprEnv, Value } from '../expr.ts';
import type { SourceDef, Workflow } from '../config/types.ts';
import type { Item, Store } from '../store.ts';
import type { Outside } from './outside.ts';

export function itemView(item: Item): Record<string, unknown> {
  return {
    ...item.fields,
    id: `WI-${item.id}`,
    key: item.key,
    title: item.title,
    name: item.name,
    labels: item.labels,
    source: item.source,
    status: item.status,
    route: item.route,
    repo: item.repo,
    base_branch: item.base_branch,
    branch: item.branch,
    // REPO-7: every repository of an item that has several, the main one first
    ...(item.repos?.length ? { repos: item.repos.map((r) => ({ name: r.name || r.repo, repo: r.repo, base_branch: r.base_branch, workspace: r.workspace })) } : {}),
  };
}

function dig(v: unknown, path: string[]): Value {
  let cur = v;
  for (const p of path) {
    if (cur && typeof cur === 'object' && p in (cur as object)) cur = (cur as Record<string, unknown>)[p];
    else return undefined;
  }
  return cur as Value;
}

/** Resolve a dotted reference: `<step>.<output>[.field]`, `<step>.outcome`, `<approval>.choice`.
 * With `outside`, for an agent: what cloud agents wrote is marked (AGT-19). */
export function resolveRef(store: Store, item: Item, path: string[], outside?: Outside | null): Value {
  if (path[0] === 'item') return dig(itemView(item), path.slice(1));
  if (path[0] === 'carried') return dig(outside?.carried(item.carried) ?? item.carried, path.slice(1));
  const [head, ...rest] = path[0] === 'steps' || path[0] === 'approvals' ? path.slice(1) : path;
  if (!head) return undefined;
  const last = store.lastStepRun(item.id, head);
  const run = last && (outside?.run(last) ?? last);
  if (run) {
    if (!rest.length) return { outcome: run.outcome, status: run.status, ...run.outputs } as Value;
    if (rest[0] === 'outcome') return run.outcome;
    if (rest[0] === 'status') return run.status;
    return dig(run.outputs, rest);
  }
  const allDecisions = store.db
    .prepare("SELECT choice, comment, status FROM decisions WHERE item_id = ? AND kind = 'approval' AND ref = ? ORDER BY id DESC LIMIT 1")
    .get(item.id, head) as { choice: string | null; comment: string | null; status: string } | undefined;
  if (allDecisions) {
    if (!rest.length) return { choice: allDecisions.choice, comment: allDecisions.comment } as Value;
    if (rest[0] === 'choice') return allDecisions.choice;
    if (rest[0] === 'comment') return allDecisions.comment;
  }
  return undefined;
}

export function exprEnv(store: Store, wf: Workflow, item: Item, mode: string, outside?: Outside | null): ExprEnv {
  const visits = store.allVisits(item.id);
  return {
    levels: wf.autonomy.levels,
    visits: (s) => visits[s] ?? 0,
    lookup: (path) => {
      const [h, ...rest] = path;
      switch (h) {
        case 'item':
          return dig(itemView(item), rest);
        case 'autonomy':
          return item.autonomy;
        case 'mode':
          return mode;
        case 'var':
          return dig(wf.variables, rest);
        case 'stage':
          return item.stage;
        case 'visit':
          return visits[item.stage] ?? 0;
        case 'carried':
          return dig(outside?.carried(item.carried) ?? item.carried, rest);
        case 'feedback':
          // WF-21: version 3: which step sent the work back and why, in words; empty the first time
          if (wf.version === 3) return typeof item.carried.feedback === 'string' ? item.carried.feedback : '';
          return resolveRef(store, item, path, outside);
        default:
          return resolveRef(store, item, path, outside);
      }
    },
  };
}

/** The level a ticket or a new item asks for, from a label or a field; undefined when it names none (ENG-29: a
 * blank level is none). */
export function levelFrom(source: SourceDef, labels: string[], fields: Record<string, unknown>): string | undefined {
  if (source.autonomy_from?.label) {
    const re = new RegExp(source.autonomy_from.label);
    for (const l of labels) {
      const m = re.exec(l);
      if (m) return m[1] ?? m[0];
    }
  }
  const v = source.autonomy_from?.field ? fields[source.autonomy_from.field] : undefined;
  return v === undefined || v === null ? undefined : String(v).trim() || undefined;
}

/** `<hint> - <type>(<KEY>)` (WF-13); without naming, the title. */
export function computeName(wf: Workflow, f: { title: string; key: string | null; labels: string[]; fields: Record<string, unknown> }): string {
  const n = wf.naming;
  if (!n) return f.key ? `${f.title} (${f.key})` : f.title;
  const hint = String((n.hint ? (n.hint.field === 'title' ? f.title : f.fields[n.hint.field]) : f.title) ?? f.title);
  let type: string | undefined;
  if (n.type?.labels) {
    const re = new RegExp(n.type.labels);
    for (const l of f.labels) {
      const m = re.exec(l);
      if (m) {
        type = m[1] ?? m[0];
        break;
      }
    }
  }
  if (!type && n.type?.field) {
    const raw = f.fields[n.type.field];
    if (raw !== undefined) type = n.type.map?.[String(raw)] ?? String(raw);
  }
  type ??= n.type?.default;
  const key = n.key ? (n.key.field === 'key' ? f.key : (f.fields[n.key.field] as string | undefined)) : f.key;
  const tail = type ? `${type}${key ? `(${key})` : ''}` : key ? `(${key})` : '';
  return tail ? `${hint} - ${tail}` : hint;
}

/** Fill `{{ref}}` placeholders in a prompt from the expression environment. */
export function renderTemplate(text: string, env: ExprEnv): string {
  return text.replace(/\{\{\s*([\w.@-]+)\s*\}\}/g, (_, ref: string) => {
    const v = env.lookup(ref.split('.'));
    if (v === undefined || v === null) return '';
    return typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v);
  });
}

/** CLI-5: fill `{item.<field>}` in a source's `accept_reason` from the ticket; undefined when a named field is empty. */
export function fillReason(template: string, view: Record<string, unknown>): string | undefined {
  let missing = false;
  const text = template.replace(/(?<!\{)\{\s*item\.([\w.@-]+)\s*\}(?!\})/g, (_, ref: string) => {
    const v = dig(view, ref.split('.'));
    if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) {
      missing = true;
      return '';
    }
    return Array.isArray(v) ? v.join(', ') : typeof v === 'object' ? JSON.stringify(v) : String(v);
  });
  return missing ? undefined : text.trim() || undefined;
}

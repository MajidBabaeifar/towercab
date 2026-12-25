// `tcb validate --format github` (CLI-14): problems as GitHub workflow commands, so each shows on its line in a pull request.

import { relative, sep } from 'node:path';
import type { Diagnostic } from '../config/types.ts';

// The runner unescapes exactly these; anything else from the flow stays inside the one command line.
const data = (s: string) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
const prop = (s: string) => data(s).replace(/:/g, '%3A').replace(/,/g, '%2C');

export function githubAnnotation(d: Diagnostic, root: string): string {
  const file = relative(root, d.file).split(sep).join('/');
  const kind = d.severity === 'error' ? 'error' : 'warning';
  return `::${kind} file=${prop(file)},line=${d.line},col=${d.col},title=${prop(d.code)}::${data(d.message)}`;
}

/** The last line: counts only, no text from the flow. */
export function githubSummary(diags: Diagnostic[], ok: boolean): string {
  const n = (k: number, what: string) => `${k} ${what}${k === 1 ? '' : 's'}`;
  const errors = diags.filter((d) => d.severity === 'error').length;
  const warnings = diags.length - errors;
  if (ok) return `ok: the flow is valid${warnings ? ` (${n(warnings, 'warning')})` : ''}`;
  return `invalid: ${n(errors, 'error')}, ${n(warnings, 'warning')}`;
}

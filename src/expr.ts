// Expression language (WF-14): literals, lists, dotted names, ! && ||, comparisons, in,
// exists(ref), visits('stage').

export type Value = string | number | boolean | null | undefined | Value[] | { [k: string]: Value };

export interface ExprEnv {
  /** Resolve a dotted name; undefined when it does not exist. */
  lookup(path: string[]): Value;
  /** Autonomy levels, lowest first, for ordered comparison of `autonomy`. */
  levels: string[];
  visits(stage: string): number;
}

type Tok = { t: 'num' | 'str' | 'id' | 'op' | 'eof'; v: string; pos: number };

export type Node =
  | { k: 'lit'; v: Value }
  | { k: 'list'; items: Node[] }
  | { k: 'name'; path: string[] }
  | { k: 'not'; e: Node }
  | { k: 'bin'; op: string; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] };

export class ExprError extends Error {}

function lex(src: string): Tok[] {
  const out: Tok[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (/[0-9]/.test(c) || (c === '-' && /[0-9]/.test(src[i + 1] ?? '') && !prevIsValue(out))) {
      i++;
      while (i < src.length && /[0-9.]/.test(src[i])) i++;
      out.push({ t: 'num', v: src.slice(start, i), pos: start });
      continue;
    }
    if (c === "'" || c === '"') {
      i++;
      let s = '';
      while (i < src.length && src[i] !== c) {
        if (src[i] === '\\') i++;
        s += src[i++];
      }
      if (i >= src.length) throw new ExprError(`unterminated string at ${start}`);
      i++;
      out.push({ t: 'str', v: s, pos: start });
      continue;
    }
    if (/[A-Za-z_@$]/.test(c)) {
      while (i < src.length && /[A-Za-z0-9_.\-@$]/.test(src[i])) i++;
      // a trailing '-' or '.' is not part of a name
      while (/[.-]$/.test(src.slice(start, i))) i--;
      out.push({ t: 'id', v: src.slice(start, i), pos: start });
      continue;
    }
    const two = src.slice(i, i + 2);
    if (['&&', '||', '==', '!=', '<=', '>='].includes(two)) {
      out.push({ t: 'op', v: two, pos: i });
      i += 2;
      continue;
    }
    if ('!<>()[],'.includes(c)) {
      out.push({ t: 'op', v: c, pos: i });
      i++;
      continue;
    }
    throw new ExprError(`unexpected '${c}' at ${i}`);
  }
  out.push({ t: 'eof', v: '', pos: src.length });
  return out;
}

function prevIsValue(toks: Tok[]): boolean {
  const p = toks[toks.length - 1];
  return !!p && (p.t === 'num' || p.t === 'str' || p.t === 'id' || p.v === ')' || p.v === ']');
}

export function parse(src: string): Node {
  const toks = lex(src);
  let p = 0;
  const peek = () => toks[p];
  const eat = (v?: string): Tok => {
    const t = toks[p];
    if (v !== undefined && t.v !== v) throw new ExprError(`expected '${v}' at ${t.pos}, got '${t.v || 'end'}'`);
    p++;
    return t;
  };
  const or = (): Node => {
    let a = and();
    while (peek().v === '||') {
      eat();
      a = { k: 'bin', op: '||', a, b: and() };
    }
    return a;
  };
  const and = (): Node => {
    let a = cmp();
    while (peek().v === '&&') {
      eat();
      a = { k: 'bin', op: '&&', a, b: cmp() };
    }
    return a;
  };
  const cmp = (): Node => {
    const a = unary();
    const t = peek();
    if ((t.t === 'op' && ['==', '!=', '<', '<=', '>', '>='].includes(t.v)) || (t.t === 'id' && t.v === 'in')) {
      eat();
      return { k: 'bin', op: t.v, a, b: unary() };
    }
    return a;
  };
  const unary = (): Node => {
    if (peek().v === '!') {
      eat();
      return { k: 'not', e: unary() };
    }
    return primary();
  };
  const primary = (): Node => {
    const t = eat();
    if (t.t === 'num') return { k: 'lit', v: Number(t.v) };
    if (t.t === 'str') return { k: 'lit', v: t.v };
    if (t.v === '(') {
      const e = or();
      eat(')');
      return e;
    }
    if (t.v === '[') {
      const items: Node[] = [];
      if (peek().v !== ']') {
        items.push(or());
        while (peek().v === ',') {
          eat();
          items.push(or());
        }
      }
      eat(']');
      return { k: 'list', items };
    }
    if (t.t === 'id') {
      if (t.v === 'true') return { k: 'lit', v: true };
      if (t.v === 'false') return { k: 'lit', v: false };
      if (t.v === 'null') return { k: 'lit', v: null };
      if (peek().v === '(') {
        eat('(');
        const args: Node[] = [];
        if (peek().v !== ')') {
          args.push(argNode());
          while (peek().v === ',') {
            eat();
            args.push(argNode());
          }
        }
        eat(')');
        if (t.v !== 'exists' && t.v !== 'visits') throw new ExprError(`unknown function ${t.v}`);
        return { k: 'call', fn: t.v, args };
      }
      return { k: 'name', path: t.v.split('.') };
    }
    throw new ExprError(`unexpected '${t.v || 'end'}' at ${t.pos}`);
  };
  const argNode = (): Node => or();
  const n = or();
  if (peek().t !== 'eof') throw new ExprError(`unexpected '${peek().v}' at ${peek().pos}`);
  return n;
}

/** Names an expression refers to (for validation). */
export function names(n: Node): string[][] {
  switch (n.k) {
    case 'lit':
      return [];
    case 'list':
      return n.items.flatMap(names);
    case 'name':
      return [n.path];
    case 'not':
      return names(n.e);
    case 'bin':
      return [...names(n.a), ...names(n.b)];
    case 'call':
      return n.fn === 'exists' ? [] : n.args.flatMap(names);
  }
}

function truthy(v: Value): boolean {
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

export function evaluate(n: Node, env: ExprEnv): Value {
  switch (n.k) {
    case 'lit':
      return n.v;
    case 'list':
      return n.items.map((i) => evaluate(i, env));
    case 'name':
      return env.lookup(n.path);
    case 'not':
      return !truthy(evaluate(n.e, env));
    case 'call': {
      if (n.fn === 'exists') {
        const a = n.args[0];
        if (!a) throw new ExprError('exists() needs one argument');
        if (a.k === 'name') return env.lookup(a.path) !== undefined;
        if (a.k === 'lit' && typeof a.v === 'string') return env.lookup(a.v.split('.')) !== undefined;
        throw new ExprError('exists() takes a name');
      }
      const s = n.args[0] ? evaluate(n.args[0], env) : undefined;
      if (typeof s !== 'string') throw new ExprError("visits() takes a stage name like visits('build')");
      return env.visits(s);
    }
    case 'bin': {
      if (n.op === '&&') return truthy(evaluate(n.a, env)) && truthy(evaluate(n.b, env));
      if (n.op === '||') return truthy(evaluate(n.a, env)) || truthy(evaluate(n.b, env));
      let a = evaluate(n.a, env);
      let b = evaluate(n.b, env);
      if (n.op === 'in') {
        if (Array.isArray(b)) return b.some((x) => x === a);
        if (typeof b === 'string' && typeof a === 'string') return b.includes(a);
        return false;
      }
      if (n.op === '==') return eq(a, b);
      if (n.op === '!=') return !eq(a, b);
      // ordered comparison: autonomy compares by level order
      if (isAutonomy(n.a) || isAutonomy(n.b)) {
        a = levelIndex(a, env.levels);
        b = levelIndex(b, env.levels);
      }
      if (typeof a !== typeof b || (typeof a !== 'number' && typeof a !== 'string'))
        throw new ExprError(`cannot compare ${JSON.stringify(a)} ${n.op} ${JSON.stringify(b)}`);
      const x = a as number | string;
      const y = b as number | string;
      return n.op === '<' ? x < y : n.op === '<=' ? x <= y : n.op === '>' ? x > y : x >= y;
    }
  }
}

function isAutonomy(n: Node): boolean {
  return n.k === 'name' && n.path.length === 1 && n.path[0] === 'autonomy';
}

function levelIndex(v: Value, levels: string[]): number {
  const i = typeof v === 'string' ? levels.indexOf(v) : -1;
  if (i < 0) throw new ExprError(`unknown autonomy level ${JSON.stringify(v)}`);
  return i;
}

function eq(a: Value, b: Value): boolean {
  if (Array.isArray(a) || Array.isArray(b) || (typeof a === 'object' && a) || (typeof b === 'object' && b))
    return JSON.stringify(a) === JSON.stringify(b);
  return a === b;
}

const cache = new Map<string, Node>();
export function evalExpr(src: string | boolean, env: ExprEnv): boolean {
  if (typeof src === 'boolean') return src;
  let n = cache.get(src);
  if (!n) {
    n = parse(src);
    cache.set(src, n);
  }
  return truthy(evaluate(n, env));
}

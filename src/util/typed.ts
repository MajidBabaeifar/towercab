// AGT-14: what a person typed into a terminal, told apart from what the terminal sent by itself
// (mouse, focus, answers to queries), so only the first becomes text tcb keeps.

const ESC = '\x1b';
/** a string sequence (OSC, DCS, APC) longer than this is no answer from a terminal */
const MAX_STRING = 4096;
/** a CSI sequence longer than this is not one */
const MAX_CSI = 64;

/** One terminal's typing, kept between inputs. */
export interface Typing {
  /** the line typed and not sent yet */
  line: string;
  /** the start of an escape sequence the next input completes */
  carry: string;
  /** inside a bracketed paste */
  paste: boolean;
}

export const newTyping = (): Typing => ({ line: '', carry: '', paste: false });

/** CSI sequences a terminal sends by itself: mouse, focus, and answers to queries. Keys end otherwise. */
function csiReport(params: string, inter: string, final: string): boolean {
  if (final === 'M' || final === 'm') return params !== ''; // SGR `<b;x;yM` and urxvt `b;x;yM` mouse
  if (final === 'I' || final === 'O') return params === ''; // focus in, out
  if (final === 'u') return params.startsWith('?'); // keyboard protocol flags
  if (final === 'y') return inter === '$'; // mode report
  return 'cRntx'.includes(final); // attributes, cursor position, status, window, parameters
}

/** Where a string sequence (OSC, DCS, APC) that starts at `from` ends: its end, -1 if it needs more
 * input, or -2 when it is not one (a key pressed with Alt, then typing). */
function stringEnd(s: string, from: string, at: number): number {
  const first = s[at];
  if (first === undefined) return -2; // Alt+] or Alt+P alone: a key, not the start of an answer
  if (from === ']' ? !/\d/.test(first) : from === 'P' ? !/[\d>!=|$+]/.test(first) : first !== 'G') return -2;
  for (let j = at; j < s.length; j++) {
    const c = s.charCodeAt(j);
    if (c === 7) return j + 1;
    if (c === 27) return s[j + 1] === '\\' ? j + 2 : j + 1 >= s.length ? -1 : -2;
    if (c < 0x20 || j - at > MAX_STRING) return -2;
  }
  return -1;
}

/**
 * Reads one input from a terminal into the line it is typing (AGT-14). Returns the lines Enter sent
 * and whether any of it was the person typing, not only reports. Keys leave no text, pasted text is
 * kept without its marks, Backspace removes a character. `breaks` keeps line breaks and tabs as
 * text (for text that was stored whole).
 */
export function readTyped(t: Typing, data: string, breaks = false): { lines: string[]; typed: boolean } {
  // a lone Escape is a key, and may also be the start of a report: only what follows can tell
  const escape = data === ESC && (t.carry === '' || t.carry === ESC);
  const carried = t.carry === ESC && !/^[[\]P_]/.test(data) ? '' : t.carry;
  const s = carried + data;
  t.carry = '';
  const lines: string[] = [];
  let typed = escape;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === ESC) {
      const n = s[i + 1];
      if (n === undefined) {
        t.carry = ESC;
        break;
      }
      if (n === '[') {
        let j = i + 2;
        // the oldest mouse report: ESC [ M and three bytes
        if (s[j] === 'M') {
          if (j + 3 >= s.length) {
            t.carry = s.slice(i);
            break;
          }
          i = j + 4;
          continue;
        }
        while (j < s.length && s.charCodeAt(j) >= 0x30 && s.charCodeAt(j) <= 0x3f) j++;
        const params = s.slice(i + 2, j);
        while (j < s.length && s.charCodeAt(j) >= 0x20 && s.charCodeAt(j) <= 0x2f) j++;
        const inter = s.slice(i + 2 + params.length, j);
        if (j >= s.length) {
          if (j - i < MAX_CSI) {
            t.carry = s.slice(i);
            break;
          }
          typed = true;
          i += 2;
          continue;
        }
        const final = s[j];
        if (s.charCodeAt(j) < 0x40 || s.charCodeAt(j) > 0x7e) {
          // not a sequence: Alt+[ and what follows
          typed = true;
          i += 2;
          continue;
        }
        if (final === '~' && (params === '200' || params === '201')) {
          t.paste = params === '200';
          typed = true;
        } else if (!csiReport(params, inter, final)) typed = true;
        i = j + 1;
        continue;
      }
      if (n === ']' || n === 'P' || n === '_') {
        const end = stringEnd(s, n, i + 2);
        if (end === -1) {
          t.carry = s.slice(i);
          break;
        }
        if (end >= 0) {
          i = end;
          continue;
        }
      } else if (n === 'O') {
        // a key in application mode: ESC O and one letter
        if (s[i + 2] === undefined) {
          t.carry = s.slice(i);
          break;
        }
        typed = true;
        i += 3;
        continue;
      }
      // Escape pressed on its own before this input, then a key; or a key pressed with Alt
      typed = true;
      i += i === 0 && carried === ESC ? 1 : 2;
      continue;
    }
    typed = true;
    if (c === '\r' || c === '\n') {
      if (t.paste || breaks) {
        if (!(c === '\n' && s[i - 1] === '\r')) t.line += '\n';
      } else {
        lines.push(t.line);
        t.line = '';
      }
    } else if (c === '\x7f' || c === '\b') t.line = Array.from(t.line).slice(0, -1).join('');
    else if (c === '\t' && (t.paste || breaks)) t.line += c;
    else if (c >= ' ') t.line += c;
    i++;
  }
  return { lines, typed };
}

/** Text stored before AGT-14, read through the same cleaning: what is left of what the person typed. */
export function cleanTyped(text: string): string {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal input
  if (!/[\x00-\x08\x0b-\x1f\x7f]/.test(text)) return text.trim();
  const t = newTyping();
  readTyped(t, text, true);
  return t.line.trim();
}

/** A menu answer in a terminal: one key and Enter, not a message (UI-17). */
export const menuPick = (text: string) => Array.from(text.trim()).length <= 1;

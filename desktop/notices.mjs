// UI-10: one notification for each item that newly needs the person, taken back when the item no longer does.
// The desktop window and the page in a browser share it; `show` is how each of them shows one.

export function notices(show) {
  // what needed the person at the last look; null before the first, so a start announces nothing
  let known = null;
  const open = new Map();
  return {
    /** Takes the whole list under Needs you. */
    update(items) {
      const before = known;
      known = new Set(items.map((i) => i.key));
      for (const [key, n] of [...open]) {
        if (known.has(key)) continue;
        open.delete(key);
        n.close();
      }
      if (!before) return;
      for (const i of items) {
        if (before.has(i.key)) continue;
        const n = show(i);
        if (n) open.set(i.key, n);
      }
    },
    /** The person or the desktop removed this one; an item may have a newer one by now. */
    gone(key, n) {
      if (open.get(key) === n) open.delete(key);
    },
    /** How many are still in the desktop's list. */
    get size() {
      return open.size;
    },
    /** Takes all of them back and starts over. */
    clear() {
      for (const n of open.values()) n.close();
      open.clear();
      known = null;
    },
  };
}

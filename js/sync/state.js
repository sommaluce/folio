// What the devices tell each other about one book, and how two accounts of it become one.
//
// Every device writes only its own account (state/<device>/<book>.json), so no two ever write the same file. An account
// holds everything that device knows, its own changes and what it heard from the others, each with a stamp: when, and who.
// Joining accounts gives the same result in any order and any number of times, so it doesn't matter when iCloud brings what.
//
//   { v, k, born, gone,             added, deleted (stamps)
//     f:   { name: [stamp, value] } what there is once: the later one counts
//     ed:  [stamp, edition]         which PDF it is now. A book made from a text can be set anew, and is another PDF then
//     eds: { id: {                  what belongs to the pages of one edition:
//       f, flags: { place: [stamp, name | 0, there] }, marks: { hash: [stamp, page, stroke | 0] } } }
//     max: { turns, handled, openedAt } }   what only ever grows
import { firstInside, fromOf, moved, onRight, spreadOf } from '../leaves.js';

export const VERSION = 1;

// ------------------------------------------------------------------ stamps: 13 digits of milliseconds, then the device
export const stampOf = (ms, dev) => String(Math.max(0, Math.floor(ms))).padStart(13, '0') + dev;
export const timeOf = (stamp) => (stamp ? +stamp.slice(0, 13) : 0);
export const devOf = (stamp) => stamp.slice(13);

/** Later than anything seen so far, even where the clocks don't agree. */
export class Clock {
  constructor(dev, last = 0) {
    this.dev = dev;
    this.last = last;
  }
  now() {
    this.last = Math.max(Date.now(), this.last + 1);
    return stampOf(this.last, this.dev);
  }
  saw(stamp) {
    const t = timeOf(stamp);
    // (a clock set years ahead is not to be followed there)
    if (t > this.last && t < Date.now() + 864e5) this.last = t;
  }
}

/** 53 bits of a text, as letters (cyrb53). */
export function hash(text, seed = 0) {
  let a = 0xdeadbeef ^ seed;
  let b = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** The same whatever order an object's parts stand in. */
export function plain(v) {
  if (Array.isArray(v)) return `[${v.map((x) => plain(x === undefined ? null : x)).join()}]`;
  if (v && typeof v === 'object')
    return `{${Object.keys(v)
      .filter((k) => v[k] !== undefined)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + plain(v[k]))
      .join()}}`;
  return JSON.stringify(v ?? null);
}
export const same = (a, b) => a === b || plain(a) === plain(b);

/** A stroke is known by what it is: strokes are never changed, only made and taken away. */
export const strokeHash = (page, s) => {
  const t = page + plain(s);
  return hash(t) + hash(t, 7);
};

/** What a book is called by on every device: the same file is the same book, wherever it was added. */
export const keyOf = (meta) => {
  const fp = meta.fingerprint;
  if (!fp) return 'id-' + meta.id;
  return /^[a-z0-9]+:\d+$/.test(fp) ? fp.replace(':', '-') : 'x-' + hash(fp) + hash(fp, 7);
};

/** Which PDF of the book it is. */
export const editionOf = (meta) => (meta.text ? 't' + hash(plain([meta.text.style, meta.text.choice || {}, meta.pages, meta.size])) : 'pdf');

// ------------------------------------------------------------------ joining
export const blank = (k) => ({ v: VERSION, k, born: '', gone: '', f: {}, ed: null, eds: {}, max: {} });
export const blankEdition = () => ({ f: {}, flags: {}, marks: {} });
export const edition = (state, id) => (state.eds[id] ||= blankEdition());

function joinMap(to, from) {
  let changed = false;
  for (const key in from)
    if (!Object.hasOwn(to, key) || from[key][0] > to[key][0]) {
      to[key] = from[key];
      changed = true;
    }
  return changed;
}

function orBits(a, b) {
  if (!a || !b || a === b) return a || b;
  try {
    const [x, y] = [atob(a), atob(b)];
    let out = '';
    for (let i = 0; i < Math.max(x.length, y.length); i++) out += String.fromCharCode((x.charCodeAt(i) || 0) | (y.charCodeAt(i) || 0));
    return btoa(out);
  } catch {
    return a;
  }
}

export function joinMax(to, from) {
  let changed = false;
  for (const key of ['turns', 'openedAt'])
    if ((from[key] || 0) > (to[key] || 0)) {
      to[key] = from[key];
      changed = true;
    }
  const bits = orBits(to.handled, from.handled);
  if (bits && bits !== to.handled) {
    to.handled = bits;
    changed = true;
  }
  return changed;
}

/** `from` into `to`. Whether `to` has learnt anything. */
export function join(to, from) {
  let changed = false;
  for (const key of ['born', 'gone'])
    if ((from[key] || '') > (to[key] || '')) {
      to[key] = from[key];
      changed = true;
    }
  if (from.ed && (!to.ed || from.ed[0] > to.ed[0])) {
    to.ed = from.ed;
    changed = true;
  }
  changed = joinMap(to.f, from.f || {}) || changed;
  for (const id in from.eds || {}) {
    const [a, b] = [edition(to, id), from.eds[id]];
    for (const part of ['f', 'flags', 'marks']) changed = joinMap(a[part], b[part] || {}) || changed;
  }
  return joinMax(to.max, from.max || {}) || changed;
}

/** Every stamp there is. */
export function* stamps(state) {
  yield state.born;
  yield state.gone;
  if (state.ed) yield state.ed[0];
  for (const x of Object.values(state.f)) yield x[0];
  for (const e of Object.values(state.eds)) for (const part of [e.f, e.flags, e.marks]) for (const x of Object.values(part)) yield x[0];
}

/** Is it still in the library? Deleted, it comes back when it was added again, or written in by someone who hadn't heard. */
export function alive(state) {
  if (!state.gone) return true;
  if (state.born > state.gone) return true;
  for (const e of Object.values(state.eds)) {
    for (const [at, , there] of Object.values(e.flags)) if (there && at > state.gone) return true;
    for (const [at, , stroke] of Object.values(e.marks)) if (stroke && at > state.gone) return true;
  }
  return false;
}

/** The latest stamp of each device: what whoever writes this has seen. */
export function seenBy(state) {
  const out = {};
  for (const s of stamps(state)) if (s) out[devOf(s)] = out[devOf(s)] > s ? out[devOf(s)] : s;
  return out;
}

// ------------------------------------------------------------------ places
// Places say how many leaves lie on the left, which depends on what page the leaves begin with (leaves.js: from), and that
// each device works out for itself. Here they are told as if every book began with page 1.
export const toPlace = (s, from) => moved(s, from, 1);
export const fromPlace = (c, from) => moved(c, 1, from);

export function placeOf(meta) {
  if (!meta.openedAt || meta.spread == null) return null;
  const from = fromOf(meta);
  const at = meta.side != null ? { p: Math.max(firstInside(from), 2 * meta.spread + from - 1 + meta.side) } : { c: toPlace(meta.spread, from) };
  return meta.near ? { ...at, near: meta.near } : at;
}

/** A place as this book has it: { spread, side?, near? }. */
export function placeIn(place, meta) {
  const from = fromOf(meta);
  const near = place.near ? { near: place.near } : {};
  if (place.p == null) return { spread: fromPlace(place.c, from), ...near };
  const p = Math.max(firstInside(from), place.p);
  return { spread: spreadOf(from, p), side: onRight(from, p) ? 1 : 0, ...near };
}

export function atPlace(meta, place) {
  if (!place) return !meta.openedAt;
  const here = placeIn(place, meta);
  return here.spread === meta.spread && (meta.side == null || here.side === meta.side) && same(here.near, meta.near);
}

// ------------------------------------------------------------------ what a book's meta is made of
/** What goes with the PDF. */
export const OF_EDITION = ['pages', 'aspect', 'pageW', 'pageH', 'size', 'outline', 'rtl', 'text'];
/** What each device finds out or needs for itself, or is told in another way above. */
const NOT_TOLD = new Set(['id', 'from', 'inner', 'nums', 'own', 'spread', 'side', 'near', 'bookmarks', 'flagNames', 'openedAt', 'turns', 'handled', 'cut', 'coverV', 'shelf', 'shelfName', 'section', ...OF_EDITION]);
/** What belongs together and changes together. */
const GROUPS = { look: ['look', 'cut', 'coverV'], shelf: ['shelf', 'shelfName', 'section'] };

const pick = (meta, keys) => Object.fromEntries(keys.filter((k) => meta[k] != null).map((k) => [k, meta[k]]));

/** { name: value } of everything there is once. */
export function fieldsOf(meta) {
  const out = {};
  for (const g in GROUPS) out[g] = pick(meta, GROUPS[g]);
  for (const k in meta) if (!NOT_TOLD.has(k) && !GROUPS[k] && meta[k] != null) out[k] = meta[k];
  return out;
}

export function setField(meta, name, value) {
  const copy = value == null ? value : structuredClone(value);
  if (GROUPS[name]) {
    for (const k of GROUPS[name]) {
      if (copy && copy[k] != null) meta[k] = copy[k];
      else if (name === 'shelf') meta[k] = null;
      else delete meta[k];
    }
  } else if (copy == null) delete meta[name];
  else meta[name] = copy;
}

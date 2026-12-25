// The library kept the same on all your devices, through a folder in iCloud Drive.
//
//   books/<book>/<edition>.pdf …      the PDFs, their covers, and what a book was made from
//   state/<device>/<book>.json        one device's account of one book (state.js)
//   state/<device>/shelves.json       … and of your shelves
//
// A round: read what the others say, look at what changed here, bring the two together, and say so. Nothing here knows
// about the network: the folder is on this device, and iCloud carries it when it can.
import { saveShelves } from '../arrange.js';
import { fromFor, fromOf, relay } from '../leaves.js';
import { openPdf } from '../pdfdoc.js';
import * as store from '../store.js';
import { carry } from '../textbook.js';
import * as base from './base.js';
import { host } from './host.js';
import {
  Clock, OF_EDITION, VERSION, alive, atPlace, blank, blankEdition, devOf, edition, editionOf, fieldsOf, fromPlace, join, joinMax, keyOf, placeIn, placeOf,
  same, seenBy, setField, stampOf, stamps, strokeHash, timeOf, toPlace,
} from './state.js';

const SOON = 1500; // after a change here
const AGAIN = 20000; // and now and then in any case, while the app is in front
const HOUR = 36e5;

const json = (v) => new Blob([JSON.stringify(v)], { type: 'application/json' });
const copyOf = async (blob, type) => new Blob([await blob.arrayBuffer()], { type }); // (not a file that may go away)
const extOf = (name) => (/\.\w{1,5}$/.exec(name || '') || ['.txt'])[0].toLowerCase();

export class Sync {
  constructor(app) {
    this.app = app;
    this.folder = null; // { name, icloud }
    this.recs = new Map(); // key → { k, id, state, seen, told }
    this.touched = new Set(); // books here that may have changed: their ids
    this.gone = new Set(); // … that were deleted here
    this.taken = new Set(); // … that a round is just taking away
    this.off = false; // no folder has been chosen
    this.waiting = 0; // books whose files are still on their way
    this.error = null;
    this.busy = null;
    this.onStatus = null;
  }

  async start() {
    this.dev = (await base.about('dev')) || Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    await base.setAbout('dev', this.dev);
    this.clock = new Clock(this.dev, (await base.about('clock')) || 0);
    this.read = (await base.about('read')) || {}; // the others' accounts already read: path → size|time
    this.lib = (await base.about('shelves')) || { state: { v: VERSION, f: {}, order: null }, seen: null, told: '' };
    for (const r of await base.all()) this.recs.set(r.k, r);
    // (deleted, and the app closed before anybody was told)
    for (const id of (await base.about('gone')) || []) this.gone.add(id);
    this.whole = true; // the first round looks at every book
    store.listen((what, id) => this.heard(what, id));
    host.onChange(() => this.soon(400));
    document.addEventListener('visibilitychange', () => (document.hidden ? this.now() : this.soon(200)));
    setInterval(() => document.hidden || this.soon(0), AGAIN);
    this.folder = await host.folder();
    this.off = !this.folder;
    this.soon(300);
  }

  /** The library was written to (store.js). A deletion is kept until it has been told. */
  heard(what, id) {
    if (this.off) return undefined;
    if (what === 'gone') {
      if (this.taken.delete(id)) return undefined; // (deleted elsewhere: they know)
      this.gone.add(id);
      this.soon();
      return base.setAbout('gone', [...this.gone]);
    }
    this.touched.add(id);
    this.soon();
    return undefined;
  }

  // ---------------------------------------------------------------- the folder
  async choose() {
    const f = await host.choose();
    if (!f) return;
    await this.busy;
    if (!this.folder || f.name !== this.folder.name || f.id !== this.folder.id) await this.afresh();
    this.folder = f;
    this.off = false;
    this.error = null;
    this.say();
    this.soon(0);
  }

  /** No longer. The books stay here, and in the folder. */
  async stop() {
    await host.forget();
    this.folder = null;
    this.off = true;
    await this.busy;
    await this.afresh();
    this.say();
  }

  /** Another folder: everything is told anew. */
  async afresh() {
    this.recs.clear();
    this.read = {};
    this.gone.clear();
    this.lib = { state: { v: VERSION, f: {}, order: null }, seen: null, told: '' };
    this.whole = true;
    await base.clear();
    await base.setAbout('dev', this.dev);
  }

  // ---------------------------------------------------------------- when
  soon(ms = SOON) {
    const at = performance.now() + ms;
    if (this.timer && this.at <= at) return;
    clearTimeout(this.timer);
    this.at = at;
    this.timer = setTimeout(() => {
      this.timer = 0;
      this.now();
    }, ms);
  }

  /** One round, or one more after the one going on. */
  now() {
    if (!this.folder) return Promise.resolve();
    if (this.busy) {
      this.more = true;
      return this.busy;
    }
    // (books coming in, or one being set anew: when that is done)
    if (this.app.importing || this.app.setting || this.app.shelf.lift) {
      this.soon(1200);
      return Promise.resolve();
    }
    this.busy = this.round()
      .then(() => (this.error = null))
      .catch((err) => {
        console.warn('sync', err);
        this.error = String((err && err.message) || err);
        this.whole = true;
      })
      .finally(() => {
        this.busy = null;
        this.say();
        if (this.more) {
          this.more = false;
          this.soon(300);
        }
      });
    this.say();
    return this.busy;
  }

  say() {
    if (this.onStatus) this.onStatus();
  }

  /** In a few words. */
  status() {
    if (!this.folder) return 'Off';
    if (this.error) return 'Could not reach the folder';
    if (this.waiting) return `${this.waiting} ${this.waiting === 1 ? 'book' : 'books'} on the way`;
    if (this.busy && !this.done) return 'Looking…';
    return this.folder.icloud ? 'On' : 'On, but not in iCloud';
  }

  // ---------------------------------------------------------------- a round
  async round() {
    const { app } = this;
    app.saveNow();
    const files = new Map((await host.list()).map((f) => [f.p, f]));
    this.files = files;
    const heard = await this.readOthers(files);
    const shelvesMoved = this.joinShelves(heard.shelves);

    const books = await store.listBooks();
    const byKey = new Map();
    for (const b of books) if (!byKey.has(keyOf(b))) byKey.set(keyOf(b), b);
    const touched = this.whole ? new Set(books.map((b) => b.id)) : new Set(this.touched);
    this.touched.clear();
    const save = new Set(heard.keys);

    // what was deleted here
    for (const id of [...this.gone]) {
      if (books.some((b) => b.id === id)) continue;
      const rec = [...this.recs.values()].find((r) => r.id === id);
      if (rec) {
        rec.state.gone = this.clock.now();
        rec.id = rec.seen = null;
        save.add(rec.k);
      }
    }
    // what was changed or added here
    for (const [k, b] of byKey) {
      if (!touched.has(b.id) && this.recs.has(k) && this.recs.get(k).id === b.id) continue;
      if (await this.look(k, this.mine(b.id) || b)) save.add(k);
    }
    // what is to change here
    this.waiting = 0;
    let changed = shelvesMoved;
    for (const rec of this.recs.values()) {
      const r = await this.apply(rec, byKey.get(rec.k));
      if (r === 'wait') this.waiting++;
      else if (r) {
        save.add(rec.k);
        if (r === 'library') changed = true;
      }
    }
    for (const k of save) await base.put(this.recs.get(k));
    if (this.gone.size) {
      for (const id of [...this.gone]) if (!books.some((b) => b.id === id)) this.gone.delete(id);
      await base.setAbout('gone', [...this.gone]);
    }
    await base.setAbout('shelves', this.lib);
    await base.setAbout('clock', this.clock.last);
    await base.setAbout('read', this.read);
    if (changed) await this.show();
    await this.tell(files, save);
    this.whole = false;
    this.done = true;
  }

  /** The others' accounts, as far as they are new. */
  async readOthers(files) {
    const keys = new Set();
    const shelves = [];
    for (const f of files.values()) {
      const m = /^state\/([a-z0-9]+)\/([\w-]+)\.json$/.exec(f.p);
      if (!m || m[1] === this.dev) continue;
      const mark = `${f.s}|${Math.round(f.m)}`;
      if (this.read[f.p] === mark) continue;
      if (!f.here) {
        await host.bring(f.p);
        this.soon(3000);
        continue;
      }
      let said;
      try {
        said = JSON.parse(await (await host.read(f.p)).text());
      } catch {
        this.soon(5000); // (half there, or just being replaced)
        continue;
      }
      if (said.v > VERSION) throw new Error('Another device has a newer Folio');
      if (m[2] === 'shelves') shelves.push(said);
      else {
        for (const s of stamps(said)) this.clock.saw(s);
        const rec = this.recs.get(m[2]) || { k: m[2], id: null, state: blank(m[2]), seen: null, told: '' };
        this.recs.set(m[2], rec);
        if (join(rec.state, said)) keys.add(m[2]);
        else if (!keys.has(m[2])) await base.put(rec);
      }
      this.read[f.p] = mark;
    }
    return { keys, shelves };
  }

  /** This book as the app holds it: that object is the one to change. */
  mine(id) {
    const r = this.app.reader;
    if (r.active && r.meta && r.meta.id === id) return r.meta;
    return this.app.metas.find((m) => m.id === id) || null;
  }
  isOpen(id) {
    const r = this.app.reader;
    return !!(r.active && r.meta && r.meta.id === id);
  }

  // ---------------------------------------------------------------- what changed here
  /** Compare a book with how it stood the last time, and give what is new its stamp. */
  async look(k, meta) {
    let rec = this.recs.get(k);
    if (!rec) this.recs.set(k, (rec = { k, id: null, state: blank(k), seen: null, told: '' }));
    const { state, clock, dev } = { state: rec.state, clock: this.clock, dev: this.dev };
    const id = editionOf(meta);
    const marks = this.isOpen(meta.id) && this.app.reader.ink ? this.app.reader.ink.marks : await store.getMarks(meta.id);
    const here = { fields: structuredClone(fieldsOf(meta)), marks: hashesOf(marks) };
    let changed = false;

    // never looked at before (or it came anew): nobody knows when it was changed, so whatever others are known to have
    // changed comes before it (early: seconds where all else has milliseconds)
    const first = !rec.seen || rec.id !== meta.id;
    if (first) {
      rec.id = meta.id;
      rec.seen = { ed: null, fields: {}, own: null, place: null, flags: [], marks: [] };
      // (deleted elsewhere, but added or kept here without having heard of it: it stays)
      if (!state.born || !alive(state)) state.born = clock.now();
      changed = true;
    }
    const { seen } = rec;
    const early = () => (first ? stampOf((meta.addedAt || 0) / 1000 + 1, dev) : clock.now());
    const set = (into, name, value) => {
      const was = into[name];
      if (was && same(was[1], value)) return; // (as the others have it)
      const at = early();
      if (was && at <= was[0]) return;
      into[name] = [at, value];
      changed = true;
    };

    for (const name of new Set([...Object.keys(here.fields), ...Object.keys(seen.fields)])) {
      if (first && here.fields[name] == null) continue;
      if (!same(here.fields[name], seen.fields[name])) set(state.f, name, here.fields[name] ?? null);
    }

    if (seen.ed !== id) {
      if (!state.ed || state.ed[1].id !== id) {
        const at = early();
        if (!state.ed || at > state.ed[0]) {
          const made = meta.text ? await store.getMade(meta.id) : null;
          const said = { id, meta: Object.fromEntries(OF_EDITION.filter((x) => meta[x] !== undefined).map((x) => [x, structuredClone(meta[x])])), saw: seenBy(state) };
          if (made && made.src) said.src = made.srcName;
          state.ed = [at, said];
          changed = true;
        }
      }
      // (set anew: its places and marks are what they are now, whatever was in this edition before)
      const was = state.eds[id] || blankEdition();
      seen.ed = id;
      seen.own = was.f.own ? was.f.own[1] : null;
      if (!first) {
        seen.place = was.f.place ? was.f.place[1] : null;
        seen.flags = Object.entries(was.flags).filter(([, x]) => x[2]).map(([c, x]) => [+c, x[1]]);
        seen.marks = Object.entries(was.marks).filter(([, x]) => x[2]).map(([h]) => h);
      }
    }
    const e = edition(state, id);

    if (!same(meta.own, seen.own) && !(first && meta.own == null)) {
      set(e.f, 'own', meta.own ? structuredClone(meta.own) : null);
      seen.own = meta.own ? structuredClone(meta.own) : null;
    }
    if (!atPlace(meta, seen.place)) {
      // (the one thing whose time is known)
      const at = stampOf(Math.max(meta.openedAt || 0, first ? 0 : timeOf((e.f.place || [''])[0]) + 1), dev);
      const place = structuredClone(placeOf(meta));
      if (place && (!e.f.place || at > e.f.place[0])) {
        e.f.place = [at, place];
        clock.saw(at);
        changed = true;
      }
      if (place) seen.place = place;
    }

    const from = fromOf(meta);
    const flags = new Map((meta.bookmarks || []).map((s) => [s, (meta.flagNames || {})[s] || 0]));
    const wasFlags = new Map(seen.flags.map(([c, name]) => [fromPlace(c, from), { c, name }]));
    for (const [s, name] of flags) {
      const was = wasFlags.get(s);
      if (was && was.name === name) continue;
      const c = was ? was.c : toPlace(s, from);
      const cur = e.flags[c];
      if (cur && cur[2] && (cur[1] === name || (first && cur[1]))) continue;
      e.flags[c] = [clock.now(), name, 1];
      changed = true;
    }
    for (const [s, { c }] of wasFlags)
      if (!flags.has(s) && e.flags[c] && e.flags[c][2]) {
        e.flags[c] = [clock.now(), 0, 0];
        changed = true;
      }

    const wasMarks = new Set(seen.marks);
    for (const [h, [page, stroke]] of here.marks)
      if (!wasMarks.has(h) && !(e.marks[h] && e.marks[h][2])) {
        e.marks[h] = [clock.now(), page, structuredClone(stroke)];
        changed = true;
      }
    for (const h of wasMarks)
      if (!here.marks.has(h) && e.marks[h] && e.marks[h][2]) {
        e.marks[h] = [clock.now(), e.marks[h][1], 0];
        changed = true;
      }

    if (joinMax(state.max, meta)) changed = true;
    seen.fields = here.fields;
    seen.flags = [...flags].map(([s, name]) => [wasFlags.has(s) ? wasFlags.get(s).c : toPlace(s, from), name]);
    seen.marks = [...here.marks.keys()];
    return changed;
  }

  // ---------------------------------------------------------------- what is to change here
  /** false: nothing; 'wait': its files aren't here yet; 'library': the shelf looks different; true: only inside the book. */
  async apply(rec, book) {
    const { state } = rec;
    if (!alive(state)) {
      if (!book || rec.id !== book.id) return false;
      if (this.isOpen(book.id)) return false; // (when it is shut)
      rec.id = rec.seen = null;
      this.taken.add(book.id);
      await store.deleteBook(book.id);
      this.app.metas = this.app.metas.filter((m) => m.id !== book.id);
      return 'library';
    }
    if (!state.ed) return false;
    if (!book) return this.fetchBook(rec);
    const meta = this.mine(book.id) || book;
    if (!rec.seen) return false;
    if (rec.seen.ed !== state.ed[1].id) return this.isOpen(meta.id) ? false : this.takeEdition(rec, meta);
    return this.update(rec, meta);
  }

  path(rec, what) {
    return `books/${rec.k}/${what}`;
  }

  /** The files of its edition, once all of them are here: { pdf, cover, made }, or null. */
  async filesOf(rec) {
    const [, ed] = rec.state.ed;
    const need = [[this.path(rec, `${ed.id}.pdf`), ed.meta.size]];
    if (ed.src) need.push([this.path(rec, `${ed.id}.json`)], [this.path(rec, 'source' + extOf(ed.src))]);
    const cover = this.path(rec, `${ed.id}.jpg`);
    if (this.files.has(cover)) need.push([cover]);
    let all = true;
    for (const [p, size] of need) {
      const f = this.files.get(p);
      if (f && f.here && (size == null || f.s === size)) continue;
      if (f && !f.here) await host.bring(p);
      all = false;
    }
    if (!all) {
      this.soon(4000);
      return null;
    }
    const get = async (p, type) => copyOf(await host.read(p), type);
    const pdf = await get(need[0][0], 'application/pdf');
    if (ed.meta.size != null && pdf.size !== ed.meta.size) return null;
    return {
      pdf,
      cover: this.files.has(cover) ? await get(cover, 'image/jpeg') : null,
      made: ed.src
        ? { src: await get(need[2][0], extOf(ed.src) === '.epub' ? 'application/epub+zip' : 'text/plain'), srcName: ed.src, map: JSON.parse(await (await host.read(need[1][0])).text()) }
        : null,
    };
  }

  /** A book that isn't here yet. */
  async fetchBook(rec) {
    const files = await this.filesOf(rec);
    if (!files) return 'wait';
    const { state } = rec;
    const [, ed] = state.ed;
    const taken = new Set(this.app.metas.map((m) => m.id));
    let id;
    do id = `b${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
    while (taken.has(id));
    const meta = { id, title: '', author: '', addedAt: Date.now(), openedAt: 0, spread: 0, bookmarks: [], ...structuredClone(ed.meta) };
    for (const [name, [, value]] of Object.entries(state.f)) setField(meta, name, value);
    if (!meta.look) return false;
    rec.id = id;
    rec.seen = { ed: ed.id, fields: structuredClone(fieldsOf(meta)), own: null, place: null, flags: [], marks: [] };
    relay(meta, fromFor(meta));
    await store.addBook(meta, files.pdf, files.cover, files.made);
    await this.inside(rec, meta, new Map());
    await store.putBook(meta);
    if (!this.app.metas.some((m) => m.id === id)) this.app.metas.push(meta);
    await base.put(rec);
    return 'library';
  }

  /** It was set anew on another device: that one's pages, and what was written here that it hadn't seen comes along. */
  async takeEdition(rec, meta) {
    const files = await this.filesOf(rec);
    if (!files) return 'wait';
    const { state, seen } = rec;
    const [, ed] = state.ed;
    const old = await store.getMade(meta.id);
    const late = { meta: { ...structuredClone(meta), bookmarks: [], flagNames: {} }, marks: new Map() };
    const was = state.eds[seen.ed] || blankEdition();
    const unseen = (stamp) => !((ed.saw || {})[devOf(stamp)] >= stamp);
    for (const [at, page, stroke] of Object.values(was.marks)) if (stroke && unseen(at)) late.marks.set(page, [...(late.marks.get(page) || []), stroke]);
    for (const [c, [at, name, there]] of Object.entries(was.flags))
      if (there && unseen(at)) {
        const s = fromPlace(+c, fromOf(meta));
        late.meta.bookmarks.push(s);
        if (name) late.meta.flagNames[s] = name;
      }
    const to = edition(state, ed.id);
    if ((late.marks.size || late.meta.bookmarks.length) && old && old.map && files.made) {
      const doc = await openPdf(await files.pdf.arrayBuffer());
      try {
        const got = await carry({ ...late, blob: old.blob, map: old.map }, { doc, map: files.made.map, rtl: !!ed.meta.rtl, pages: ed.meta.pages });
        for (const [page, list] of got.marks || [])
          for (const s of list) {
            const h = strokeHash(page, s);
            if (!to.marks[h]) to.marks[h] = [this.clock.now(), page, s];
          }
        for (const s of got.bookmarks) if (!to.flags[toPlace(s, 1)]) to.flags[toPlace(s, 1)] = [this.clock.now(), got.flagNames[s] || 0, 1];
      } finally {
        doc.destroy();
      }
    }
    for (const k of [...OF_EDITION, 'from', 'side', 'near', 'nums', 'own', 'inner']) delete meta[k];
    Object.assign(meta, structuredClone(ed.meta), { spread: 0, bookmarks: [] });
    delete meta.flagNames;
    rec.seen = { ...seen, ed: ed.id, own: null, place: null, flags: [], marks: [] };
    await store.resetBook(meta, files.pdf, files.made || {}, new Map(), files.cover);
    relay(meta, fromFor(meta));
    await this.update(rec, meta);
    await store.putBook(meta);
    await base.put(rec);
    return 'library';
  }

  /** The same pages: whatever others changed later than we did. */
  async update(rec, meta) {
    const { state, seen } = rec;
    const open = this.isOpen(meta.id);
    let changed = false;
    let place = null;
    if (!open) {
      // (an open book keeps its looks until it is shut)
      for (const [name, [, value]] of Object.entries(state.f)) {
        if (same(value, seen.fields[name])) continue;
        // (changed again since it was looked at: that comes first)
        if (!same(fieldsOf(meta)[name], seen.fields[name])) continue;
        setField(meta, name, value);
        if (value == null) delete seen.fields[name];
        else seen.fields[name] = structuredClone(value);
        if (name === 'shelf') seen.fields.shelf = structuredClone(fieldsOf(meta).shelf);
        changed = true;
      }
      if (changed) await this.app.lay(meta);
      place = true;
    }
    const inside = await this.inside(rec, meta, null, place);
    if (changed || inside) await store.putBook(meta);
    return changed ? 'library' : inside;
  }

  /** Its place, flags and marks. */
  async inside(rec, meta, marks = null, place = true) {
    const { state, seen } = rec;
    const e = edition(state, state.ed[1].id);
    const { reader } = this.app;
    let changed = false;
    if (place) {
      const at = e.f.place && e.f.place[1];
      if (at && !same(at, seen.place)) {
        delete meta.side;
        delete meta.near;
        Object.assign(meta, structuredClone(placeIn(at, meta)));
        seen.place = structuredClone(at);
        changed = true;
      }
      const own = e.f.own ? e.f.own[1] : null;
      if (!same(own, seen.own)) {
        if (own) meta.own = structuredClone(own);
        else delete meta.own;
        seen.own = structuredClone(own);
        changed = true;
      }
      const was = { turns: meta.turns, handled: meta.handled, openedAt: meta.openedAt };
      joinMax(meta, state.max);
      if (!same(was, { turns: meta.turns, handled: meta.handled, openedAt: meta.openedAt })) changed = true;
    }

    const from = fromOf(meta);
    const seenFlags = new Map(seen.flags);
    let flagged = false;
    for (const [key, [, name, there]] of Object.entries(e.flags)) {
      const c = +key;
      if (there ? seenFlags.get(c) === name : !seenFlags.has(c)) continue;
      const s = fromPlace(c, from);
      const set = new Set(meta.bookmarks || []);
      const names = { ...(meta.flagNames || {}) };
      delete names[s];
      if (there) {
        set.add(s);
        if (name) names[s] = name;
        seenFlags.set(c, name);
      } else {
        set.delete(s);
        seenFlags.delete(c);
      }
      meta.bookmarks = [...set].sort((a, b) => a - b);
      if (Object.keys(names).length) meta.flagNames = names;
      else delete meta.flagNames;
      flagged = true;
    }
    seen.flags = [...seenFlags];

    const have = new Set(seen.marks);
    const more = new Map(); // page → [[stamp, hash, stroke]]
    const less = new Map(); // page → Set(hash)
    for (const [h, [at, page, stroke]] of Object.entries(e.marks)) {
      if (stroke && !have.has(h)) more.set(page, [...(more.get(page) || []), [at, h, stroke]]);
      if (!stroke && have.has(h)) less.set(page, (less.get(page) || new Set()).add(h));
    }
    const pages = new Set([...more.keys(), ...less.keys()]);
    if (pages.size) {
      const open = this.isOpen(meta.id) && reader.ink;
      const now = open ? reader.ink.marks : marks || (await store.getMarks(meta.id));
      const put = [];
      // (from here to the last page without a pause: a stroke drawn meanwhile can't fall between)
      for (const page of pages) {
        const drop = less.get(page) || new Set();
        const list = (now.get(page) || []).filter((s) => !drop.size || !drop.has(strokeHash(page, s)));
        const there = new Set(list.map((s) => strokeHash(page, s)));
        for (const [, h, s] of (more.get(page) || []).sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (!there.has(h)) list.push(structuredClone(s));
        now.set(page, list);
        put.push([page, list]);
        if (open) reader.ink.invalidate(page);
      }
      for (const set of less.values()) for (const h of set) have.delete(h);
      for (const list of more.values()) for (const [, h] of list) have.add(h);
      seen.marks = [...have];
      for (const [page, list] of put) await store.putMarks(meta.id, page, list);
      if (open) {
        reader.refreshAllLeafTextures();
        this.app.invalidate();
      }
      changed = true;
    }
    if (flagged) {
      if (this.isOpen(meta.id)) {
        reader.syncFlags();
        reader.updateBar();
      }
      // (a flag shows on the shelf)
      else return 'library';
    }
    return changed || flagged;
  }

  /** The library looks different now. */
  async show() {
    const { app } = this;
    if (app.reader.active) {
      app.libraryDirty = true; // (once the book is shut)
      return;
    }
    const cur = app.currentMeta();
    await app.loadLibrary(cur && app.metas.some((m) => m.id === cur.id) ? cur.id : null);
  }

  // ---------------------------------------------------------------- your shelves
  /** { f: { id: [stamp, name | 0] }, order: [stamp, [ids]] }. Whether they changed here. */
  joinShelves(others) {
    const { lib, app, clock } = this;
    const { state } = lib;
    for (const o of others) {
      for (const [id, x] of Object.entries(o.f || {})) {
        clock.saw(x[0]);
        if (!state.f[id] || x[0] > state.f[id][0]) state.f[id] = x;
      }
      if (o.order && (!state.order || o.order[0] > state.order[0])) state.order = o.order;
    }
    let kept = true;
    try {
      kept = localStorage.getItem('folio.shelves') != null; // (cleared, not emptied by you)
    } catch {
      kept = false;
    }
    const here = app.shelves;
    const first = !lib.seen;
    if (first) {
      // two shelves of one name are one
      for (const s of here) {
        const twin = !state.f[s.id] && Object.entries(state.f).find(([id, x]) => x[1] === s.name && !here.some((t) => t.id === id));
        if (!twin) continue;
        const books = app.metas.filter((m) => m.shelf === s.id);
        for (const m of books) m.shelf = twin[0];
        [s.id] = twin;
        store.putBooks(books).catch(() => {});
      }
      lib.seen = [];
    }
    const was = new Map(lib.seen);
    for (const s of here)
      if (was.get(s.id) !== s.name && !(state.f[s.id] && (first || state.f[s.id][1] === s.name))) state.f[s.id] = [clock.now(), s.name];
    if (kept) for (const [id] of was) if (!here.some((s) => s.id === id) && state.f[id] && state.f[id][1]) state.f[id] = [clock.now(), 0];
    const ids = here.map((s) => s.id);
    const before = [...was.keys()].filter((id) => ids.includes(id));
    if (here.length && !first && !same(before, ids.filter((id) => was.has(id)))) state.order = [clock.now(), ids];
    else if (here.length && !state.order) state.order = [stampOf(1, this.dev), ids];

    const place = new Map((state.order ? state.order[1] : []).map((id, i) => [id, i]));
    const next = Object.entries(state.f)
      .filter(([, x]) => x[1])
      .sort((a, b) => (place.get(a[0]) ?? 1e9) - (place.get(b[0]) ?? 1e9) || (a[1][0] < b[1][0] ? -1 : 1))
      .map(([id, x]) => ({ id, name: x[1] }));
    lib.seen = next.map((s) => [s.id, s.name]);
    if (same(next, here.map(({ id, name }) => ({ id, name })))) return false;
    app.shelves.splice(0, app.shelves.length, ...next);
    saveShelves(app.shelves);
    return true;
  }

  // ---------------------------------------------------------------- telling the others
  async tell(files, news) {
    const mine = (name) => `state/${this.dev}/${name}.json`;
    const shelves = JSON.stringify(this.lib.state);
    if ((this.lib.told !== shelves || !files.has(mine('shelves'))) && (Object.keys(this.lib.state.f).length || this.lib.told)) {
      await host.write(mine('shelves'), json(this.lib.state));
      this.lib.told = shelves;
      await base.setAbout('shelves', this.lib);
    }
    for (const rec of this.recs.values()) {
      // the files first, so that whoever reads of a book finds it
      await this.sendFiles(rec, files);
      if (!news.has(rec.k) && !this.whole && files.has(mine(rec.k))) continue;
      const last = [...stamps(rec.state)].reduce((a, b) => (b > a ? b : a), '');
      const mark = `${last}|${count(rec.state)}|${JSON.stringify(rec.state.max)}`;
      if (rec.told === mark && files.has(mine(rec.k))) continue;
      await host.write(mine(rec.k), json(rec.state));
      rec.told = mark;
      await base.put(rec);
    }
  }

  async sendFiles(rec, files) {
    const { state } = rec;
    if (!alive(state)) {
      // whoever deleted it takes its files away
      if (devOf(state.gone) === this.dev) for (const p of files.keys()) if (p.startsWith(this.path(rec, ''))) await host.remove(p);
      return;
    }
    if (!rec.id || !rec.seen || !state.ed || rec.seen.ed !== state.ed[1].id) return;
    const [at, ed] = state.ed;
    const pdf = this.path(rec, `${ed.id}.pdf`);
    const there = files.get(pdf);
    if (there && (there.s === ed.meta.size || !there.here)) return;
    // it is sent by who made it so; by anyone who has it, if that didn't happen
    const newest = Math.max(timeOf(at), timeOf(state.born));
    // (and at once where it was deleted, and then kept after all: its files may be gone already)
    if (!state.gone && devOf(at) !== this.dev && devOf(state.born) !== this.dev && Date.now() - newest < HOUR) return;
    const kept = await store.getMade(rec.id);
    if (!kept || !kept.blob || kept.blob.size !== ed.meta.size) return;
    const cover = await store.getCover(rec.id);
    if (cover) await host.write(this.path(rec, `${ed.id}.jpg`), cover);
    if (kept.src) {
      await host.write(this.path(rec, `${ed.id}.json`), json(kept.map));
      const src = this.path(rec, 'source' + extOf(kept.srcName));
      if (!files.has(src)) await host.write(src, kept.src);
    }
    await host.write(pdf, kept.blob);
  }
}

/** page → strokes, as Map(hash → [page, stroke]) */
function hashesOf(marks) {
  const out = new Map();
  for (const [page, list] of marks) for (const s of list) out.set(strokeHash(page, s), [page, s]);
  return out;
}

const count = (state) => {
  let n = 0;
  for (const _ of stamps(state)) n++;
  return n;
};

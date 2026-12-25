// What syncing remembers on this device, in a store of its own: each book's account (state.js), and `seen`: the book as it
// stood here when it was last looked at. What differs from that was changed here, and is told to the others.
//
// Lost, nothing is lost: the library is then joined with the folder as on the first day.
const NAME = 'folio-sync';
let dbp = null;

function open() {
  return (dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('books', { keyPath: 'k' });
      req.result.createObjectStore('about');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = req.onblocked = () => reject(req.error || new Error('blocked'));
  }));
}

async function run(name, mode, f) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(name, mode);
    const req = f(t.objectStore(name));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = t.onabort = () => reject(t.error || new Error('not saved'));
  });
}

/** Every record: { k, id (its book here, or null), state, seen, told (what of it stands in the folder) } */
export const all = () => run('books', 'readonly', (s) => s.getAll());
export const put = (rec) => run('books', 'readwrite', (s) => s.put(rec));
export const about = (key) => run('about', 'readonly', (s) => s.get(key));
export const setAbout = (key, value) => run('about', 'readwrite', (s) => s.put(value, key));
export async function clear() {
  await run('books', 'readwrite', (s) => s.clear());
  await run('about', 'readwrite', (s) => s.clear());
}

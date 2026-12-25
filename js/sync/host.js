// The app around the page (apple/Folio): it alone may touch the folder in iCloud Drive. In a browser there is none.
const port = () => window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.folio;

export const inApp = () => !!port();

const ask = (op, args = {}) => port().postMessage({ op, ...args });
const PIECE = 3 * 512 * 1024; // (a multiple of 3, so that the pieces' base64 can be told apart)

const base64 = (blob) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result.slice(r.result.indexOf(',') + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });

export const host = {
  /** The folder in use: { name, icloud }, or null. */
  folder: () => ask('folder'),
  /** Let one be chosen. The same as folder(); null: nothing was chosen. */
  choose: () => ask('choose'),
  forget: () => ask('forget'),
  /** Everything in it: [{ p: path, s: size, m: changed (ms), here: it is on this device }] */
  list: () => ask('list'),
  /** Have iCloud bring a file; it is there in a later list(). */
  bring: (path) => ask('bring', { path }),
  remove: (path) => ask('remove', { path }),
  async read(path) {
    const res = await fetch('/-/file?p=' + encodeURIComponent(path), { cache: 'no-store' });
    if (!res.ok) throw new Error(`Could not read ${path}`);
    return res.blob();
  },
  /** Whole or not at all: it takes its place in the folder once the last piece has arrived. */
  async write(path, blob) {
    const id = await ask('begin', { path });
    try {
      for (let i = 0; i < blob.size; i += PIECE) await ask('piece', { id, data: await base64(blob.slice(i, i + PIECE)) });
      await ask('finish', { id });
    } catch (err) {
      await ask('drop', { id }).catch(() => {});
      throw err;
    }
  },
  /** Told by the app: something in the folder changed. */
  onChange(f) {
    window.addEventListener('folio-folder', f);
  },
};

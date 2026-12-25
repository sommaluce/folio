// Syncing, as you see it: a line in the settings, and a button on the empty shelf of a new device.
import { Sync } from './engine.js';

export async function start(app) {
  const sync = new Sync(app);
  app.sync = {
    engine: sync,
    panel: () =>
      `<section><div class="line"><span>iCloud</span><span class="quiet" id="st-cloud" role="status"></span></div>
       <div class="line" style="margin-top:6px"><span class="quiet" id="st-cloud-name" style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></span><span style="display:flex;gap:8px;flex:none"><button type="button" class="btn" id="st-cloud-off">Stop</button><button type="button" class="btn" id="st-cloud-pick"></button></span></div></section>`,
    mount: (body) => {
      const at = (id) => body.querySelector('#st-cloud' + id);
      const show = () => {
        if (!body.isConnected || !at('')) return;
        at('').textContent = sync.status();
        at('-name').textContent = sync.folder ? sync.folder.name : 'Pick the same folder on each device';
        at('-pick').textContent = sync.folder ? 'Change' : 'Choose folder';
        at('-off').hidden = !sync.folder;
      };
      at('-pick').addEventListener('click', () => pick());
      at('-off').addEventListener('click', () => sync.stop());
      sync.onPanel = show;
      show();
    },
  };
  const pick = () => sync.choose().catch((err) => app.ui.toast('That folder could not be used: ' + (err.message || err), 6000));

  // (a new device: the books are in the folder already)
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn';
  button.id = 'empty-cloud';
  button.textContent = 'Use my iCloud library';
  button.addEventListener('click', pick);
  document.getElementById('empty-folder').after(button);

  let before = '';
  sync.onStatus = () => {
    button.hidden = !!sync.folder;
    if (sync.onPanel) sync.onPanel();
    // (said only where there is nothing to look at yet)
    const now = sync.waiting && !app.metas.length ? sync.status() : '';
    if (now && now !== before) app.ui.toast(now, 4000);
    before = now;
  };
  await sync.start();
  sync.onStatus();
}

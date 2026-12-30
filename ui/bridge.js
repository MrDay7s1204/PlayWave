(() => {
  const t = window.__TAURI__;
  let mediaBase = '';
  const listeners = new Map();

  const call = (name, arg) => {
    if (!t?.core?.invoke) return Promise.resolve(null);
    return t.core.invoke('api_call', { name, arg: arg === undefined ? null : arg });
  };

  const on = (name, fn) => {
    if (!t?.event?.listen) return;
    t.event.listen(name, ev => fn(ev.payload));
    if (!listeners.has(name)) listeners.set(name, []);
    listeners.get(name).push(fn);
  };

  const ready = call('media-base').then(base => {
    if (base) mediaBase = base;
    return base;
  }).catch(() => '');

  window.playwey = {
    call,
    on,
    ready,
    get mediaBase() { return mediaBase; },
    pathOf: () => ''
  };

  document.addEventListener('DOMContentLoaded', () => {
    const tb = document.querySelector('.titlebar');
    if (tb && t?.window?.getCurrentWindow) {
      tb.addEventListener('mousedown', e => {
        if (e.button !== 0 || e.target.closest('button,input,a')) return;
        if (e.detail === 2) call('win-max');
        else t.window.getCurrentWindow().startDragging().catch(() => {});
      });
    }
    const minB = document.getElementById('win-min');
    const maxB = document.getElementById('win-max');
    const clsB = document.getElementById('win-close');
    if (minB) minB.onclick = () => call('win-min');
    if (maxB) maxB.onclick = () => call('win-max');
    if (clsB) clsB.onclick = () => call('win-close');
  });
})();

(() => {
  const $ = id => document.getElementById(id);
  const api = window.playwey;
  let lastCover = '', lastTitle = '';

  const icon = n => {
    const i = document.createElement('i');
    i.className = 'ex-icon';
    i.textContent = n;
    i.setAttribute('aria-hidden', 'true');
    return i;
  };

  function applyState(s) {
    if (!s) return;
    const root = document.documentElement;
    if (s.theme === 'light' || s.theme === 'dark') root.dataset.theme = s.theme;
    else delete root.dataset.theme;
    root.toggleAttribute('data-mono', !!s.mono);
    if (!s.mono && s.hue) root.style.setProperty('--ex-h', s.hue);

    const title = s.title || 'Nothing playing';
    const artist = s.artist || 'PlayWave 2.0.1 Beta';
    if (title !== lastTitle) {
      lastTitle = title;
      const tEl = $('m-title'), aEl = $('m-artist');
      tEl.textContent = title;
      aEl.textContent = artist;
      tEl.classList.remove('swap'); aEl.classList.remove('swap');
      void tEl.offsetWidth;
      tEl.classList.add('swap'); aEl.classList.add('swap');
    } else {
      $('m-artist').textContent = artist;
    }

    $('m-play').firstElementChild.textContent = s.playing ? 'pause' : 'play_arrow';
    $('m-play').setAttribute('aria-label', s.playing ? 'Pause' : 'Play');
    $('pill').classList.toggle('playing', !!s.playing);
    $('prog').style.scale = `${Math.max(0, Math.min(1, s.progress || 0))} 1`;

    const c = s.cover || '';
    if (c !== lastCover) {
      lastCover = c;
      if (c) {
        const img = document.createElement('img');
        img.src = c;
        img.alt = '';
        $('m-art').replaceChildren(img);
      } else {
        $('m-art').replaceChildren(icon('music_note'));
      }
    }
  }

  $('m-prev').onclick = () => api.call('mini-cmd', 'prev');
  $('m-play').onclick = () => api.call('mini-cmd', 'toggle');
  $('m-next').onclick = () => api.call('mini-cmd', 'next');
  $('m-restore').onclick = () => api.call('mini-cmd', 'restore');
  $('m-quit').onclick = () => api.call('mini-cmd', 'quit');

  api.on('mini-state', applyState);
  api.call('mini-get-state').then(applyState).catch(() => {});
})();

(() => {
const $ = id => document.getElementById(id);
const api = window.playwey;
const load = (k, d) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
const fmt = s => isFinite(s) && s > 0 ? Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0') : '0:00';
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const icon = n => { const i = el('i', 'ex-icon', n); i.setAttribute('aria-hidden', 'true'); return i; };
const body = document.body;
const audio = new Audio();
audio.crossOrigin = 'anonymous';

let animSpeed = load('anim', 1);
const tune = () => document.getAnimations().forEach(a => { a.playbackRate = animSpeed; });
['transitionrun', 'animationstart'].forEach(n => document.addEventListener(n, tune, true));
const animate = Element.prototype.animate;
Element.prototype.animate = function (...args) { const a = animate.apply(this, args); a.playbackRate = animSpeed; return a; };

const cssProbe = el('span');
cssProbe.style.cssText = 'position:fixed;left:-9999px;top:-9999px;width:0;height:0;pointer-events:none;visibility:hidden';
document.body.append(cssProbe);
const colorCanvas = document.createElement('canvas');
colorCanvas.width = 1; colorCanvas.height = 1;
const colorProbe = colorCanvas.getContext('2d', { willReadFrequently: true });

function readTokenRGB(varName) {
  cssProbe.style.color = `var(${varName})`;
  const computed = getComputedStyle(cssProbe).color;
  colorProbe.clearRect(0, 0, 1, 1);
  colorProbe.fillStyle = '#000';
  colorProbe.fillStyle = computed;
  colorProbe.fillRect(0, 0, 1, 1);
  const d = colorProbe.getImageData(0, 0, 1, 1).data;
  return [d[0], d[1], d[2]];
}
const rgb = (c, a = 1) => a === 1 ? `rgb(${c[0]},${c[1]},${c[2]})` : `rgba(${c[0]},${c[1]},${c[2]},${a})`;

const FREQ = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const FREQ_LABEL = FREQ.map(f => f < 1000 ? String(f) : f / 1000 + 'k');
const PRESETS = {
  Flat: [0,0,0,0,0,0,0,0,0,0], 'Bass boost': [7,6,5,3,1,0,0,0,0,0], 'Treble boost': [0,0,0,0,0,1,3,5,6,7],
  Vocal: [-3,-2,-1,1,4,5,4,2,0,-1], Rock: [5,4,2,0,-1,0,2,4,5,5], Pop: [-1,0,2,4,5,4,2,0,-1,-1],
  Classical: [4,3,2,1,0,0,0,2,3,4], Electronic: [6,5,2,0,-2,0,1,3,5,6]
};
let gains = load('eq', PRESETS.Flat).slice(), pre = load('preamp', 0), eqOn = load('eqOn', true);
let eqDisplay = gains.slice();
let ctx, preNode, fadeNode, filters = [];
function graph() {
  if (ctx) return;
  ctx = new AudioContext();
  preNode = ctx.createGain(); fadeNode = ctx.createGain();
  filters = FREQ.map((f, i) => {
    const b = ctx.createBiquadFilter();
    b.type = i === 0 ? 'lowshelf' : i === FREQ.length - 1 ? 'highshelf' : 'peaking';
    b.frequency.value = f; b.Q.value = 1.1;
    return b;
  });
  [ctx.createMediaElementSource(audio), preNode, ...filters, fadeNode, ctx.destination].reduce((a, b) => (a.connect(b), b));
  applyEq();
}
function applyEq() {
  if (!ctx) return;
  filters.forEach((f, i) => f.gain.setTargetAtTime(eqOn ? gains[i] : 0, ctx.currentTime, .03));
  preNode.gain.setTargetAtTime(eqOn ? 10 ** (pre / 20) : 1, ctx.currentTime, .03);
}
function ramp(to, time) {
  const g = fadeNode.gain, now = ctx.currentTime;
  g.cancelScheduledValues(now); g.setValueAtTime(g.value, now); g.linearRampToValueAtTime(to, now + time);
}
let pauseTimer;
async function start() {
  graph(); clearTimeout(pauseTimer);
  try {
    await ctx.resume();
    ramp(0, 0);
    await audio.play();
    ramp(1, $('fade').checked ? .25 : .005);
  } catch (e) {
    if (e.name !== 'AbortError') Expressive.toast('Could not play this track', 'error');
  }
  paint();
}
function pause() {
  clearTimeout(pauseTimer);
  if (!ctx || !$('fade').checked) return audio.pause();
  ramp(0, .18);
  pauseTimer = setTimeout(() => audio.pause(), 190);
}

let tracks = [], byId = new Map(), lib = null, tab = 'songs', group = null, current = null;
let ytResults = [], ytPlaylistTitle = '', ytLoading = false, ytDownloading = new Set();
let queue = [], played = [], repeat = load('repeat', 0);
const favs = new Set(load('favs', []));
const ytFavs = new Map(load('ytFavs', []).map(x => [x.id, x]));
const saveYtFavs = () => save('ytFavs', [...ytFavs.values()]);
const isFav = t => t ? (isYt(t) ? ytFavs.has(t.id) : favs.has(t.id)) : false;
const shuffle = () => $('shuffle').getAttribute('aria-pressed') === 'true';
const isYt = t => !!(t && t.source === 'youtube');
const coverUrl = t => !t ? '' : isYt(t) ? (t.thumb || '') : (t.cover ? `${api.mediaBase}/cover/${t.cover}` : '');
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function setLibrary(data) {
  if (!data) return;
  lib = data;
  tracks = data.tracks.sort((a, b) => collator.compare(a.title, b.title));
  byId = new Map(tracks.map(t => [t.id, t]));
  queue = queue.filter(id => byId.has(id) || id.startsWith('yt:'));
  if (current && !isYt(current)) current = byId.get(current.id) || current;
  render(false); renderFolders();
}
function visible() {
  if (tab === 'youtube') return ytResults;
  const q = $('search').value.trim().toLowerCase();
  let list = tab === 'favs'
    ? [...tracks.filter(t => favs.has(t.id)), ...[...ytFavs.values()].map(x => ({ ...x, source: 'youtube' }))]
    : tracks;
  if (group) list = list.filter(t => t[group.key] === group.name).sort((a, b) => a.track - b.track || collator.compare(a.title, b.title));
  if (q) list = list.filter(t => (t.title + ' ' + t.artist + ' ' + t.album).toLowerCase().includes(q));
  return list;
}
function thumb(t, fallback = 'music_note') {
  const s = el('span', 'thumb');
  const src = coverUrl(t);
  if (src) { const i = el('img'); i.loading = 'lazy'; i.alt = ''; i.src = src; s.append(i); }
  else s.append(icon(fallback));
  return s;
}
function empty(text, action, btnLabel = 'Add a folder', ico = 'library_music') {
  const box = el('div', 'empty');
  box.append(icon(ico), el('p', '', text));
  if (action) {
    const b = el('button', 'ex-btn', btnLabel);
    b.type = 'button';
    b.onclick = action;
    box.append(b);
  }
  return box;
}
function row(t) {
  const yt = isYt(t);
  const r = el('div', 'track'); r.dataset.id = yt ? 'yt:' + t.id : t.id;
  const pick = el('button', 'pick'); pick.type = 'button';
  const meta = el('span', 'meta');
  const titleEl = el('b');
  if (yt) titleEl.append(el('span', 'yt-badge', 'YT'));
  titleEl.append(el('span', 't-txt', t.title));
  meta.append(titleEl, el('span', '', t.artist));
  pick.append(thumb(t, yt ? 'play_circle' : 'music_note'), meta, el('span', 'dur', t.duration ? fmt(t.duration) : ''));
  pick.onclick = () => {
    if (current && current.id === t.id && isYt(current) === yt) return toggle();
    queue = yt ? ytResults.map(x => 'yt:' + x.id) : visible().map(x => x.id);
    played = [];
    play(t);
  };
  const button = (name, label, fn) => {
    const b = el('button', 'ex-btn ex-iconbtn'); b.type = 'button';
    b.title = label; b.setAttribute('aria-label', label); b.append(icon(name));
    b.onclick = fn; return b;
  };
  if (yt) {
    const fav = button('favorite', 'Favourite', () => love(t));
    fav.classList.add('fav'); fav.setAttribute('aria-pressed', ytFavs.has(t.id));
    const dl = button(ytDownloading.has(t.id) ? 'downloading' : 'download', 'Save to offline Music folder', () => downloadYt(t, dl));
    dl.classList.add('yt-dl-btn');
    if (ytDownloading.has(t.id)) dl.classList.add('busy');
    r.append(pick, fav, dl);
  } else {
    const fav = button('favorite', 'Favourite', () => love(t));
    fav.classList.add('fav'); fav.setAttribute('aria-pressed', favs.has(t.id));
    r.append(pick, fav,
      button('folder_open', 'Show in folder', () => api.call('reveal', t.id)),
      button('playlist_remove', 'Remove from library (the file is kept)', () => api.call('hide', t.id).then(setLibrary)));
  }
  r.addEventListener('contextmenu', e => {
    e.preventDefault();
    openTrackMenu(e, t);
  });
  return r;
}

function updateSearchUI() {
  const isYT = tab === 'youtube';
  $('add').hidden = isYT;
  $('yt-search-btn').hidden = !isYT;
  $('search-label').textContent = isYT ? 'Search YouTube or paste playlist / URL' : 'Search';
}

function render(animateIn = true) {
  updateSearchUI();
  const list = $('list'), grouped = (tab === 'albums' || tab === 'artists') && !group;
  const keep = list.scrollTop;
  const showYtPlaylist = tab === 'youtube' && !!ytPlaylistTitle;
  $('subhead').hidden = !group && !showYtPlaylist;
  if (showYtPlaylist) $('group-name').textContent = ytPlaylistTitle;
  else if (group) $('group-name').textContent = group.name;
  list.className = grouped ? 'grid' : '';
  let nodes;
  if (tab === 'youtube') {
    if (ytLoading) {
      nodes = [empty('Searching YouTube via yt-dlp…', null, '', 'travel_explore')];
    } else if (!ytResults.length) {
      nodes = [empty('Search a song, video URL, or playlist URL', () => { settings(true); showSettingsTab('youtube'); }, 'YouTube settings', 'play_circle')];
    } else {
      nodes = ytResults.map(row);
    }
  } else if (grouped) {
    const key = tab === 'albums' ? 'album' : 'artist', q = $('search').value.trim().toLowerCase(), map = new Map();
    tracks.forEach(t => { if (!map.has(t[key])) map.set(t[key], []); map.get(t[key]).push(t); });
    nodes = [...map.keys()].filter(n => n.toLowerCase().includes(q)).sort(collator.compare).map(name => {
      const songs = map.get(name), b = el('button', 'tile'); b.type = 'button';
      b.append(thumb(songs.find(s => s.cover), key === 'album' ? 'album' : 'person'), el('b', '', name), el('small', '', songs.length + (songs.length === 1 ? ' song' : ' songs')));
      b.onclick = () => { group = { key, name }; render(); };
      return b;
    });
  } else nodes = visible().map(row);
  if (!nodes.length) {
    list.className = '';
    nodes = [!lib ? empty('Looking for your music…') : !tracks.length ? empty('No music found in your Music folder yet.', () => api.call('add-folder').then(setLibrary))
      : empty(tab === 'favs' && !$('search').value ? 'No favourites yet. Tap the heart on a song.' : 'Nothing matches your search.')];
  }
  nodes.slice(0, 14).forEach((n, i) => n.style.setProperty('--i', i));
  list.replaceChildren(...nodes);
  list.scrollTop = animateIn ? 0 : keep;
  if (animateIn) { list.classList.add('enter'); clearTimeout(render.t); render.t = setTimeout(() => list.classList.remove('enter'), 1200 / animSpeed); }
  mark();
}
function mark() {
  const curKey = current ? (isYt(current) ? 'yt:' + current.id : current.id) : '';
  $('list').querySelectorAll('.track').forEach(r => {
    r.classList.toggle('now', r.dataset.id === curKey);
    const favBtn = r.querySelector('.fav');
    if (favBtn) {
      const id = r.dataset.id;
      favBtn.setAttribute('aria-pressed', id.startsWith('yt:') ? ytFavs.has(id.slice(3)) : favs.has(id));
    }
  });
  $('love').hidden = false;
  $('dl-current').hidden = !isYt(current);
  $('love').setAttribute('aria-pressed', !!current && isFav(current));
}
function love(t) {
  if (!t) return;
  if (isYt(t)) {
    if (ytFavs.has(t.id)) { ytFavs.delete(t.id); Expressive.toast('Removed from favourites', 'favorite_border'); }
    else { ytFavs.set(t.id, { id: t.id, title: t.title, artist: t.artist, album: t.album, duration: t.duration, thumb: t.thumb, url: t.url }); Expressive.toast('Liked YouTube song', 'favorite'); }
    saveYtFavs();
  } else {
    favs.has(t.id) ? favs.delete(t.id) : favs.add(t.id);
    save('favs', [...favs]);
  }
  tab === 'favs' ? render(false) : mark();
}

async function searchYt() {
  const q = $('search').value.trim();
  if (!q) return Expressive.toast('Type a song name or paste a URL', 'search');
  ytLoading = true;
  ytPlaylistTitle = '';
  render(false);
  try {
    const res = await api.call('yt-search', q);
    const list = Array.isArray(res) ? res : (res?.items || []);
    ytPlaylistTitle = (!Array.isArray(res) && res?.kind === 'playlist') ? (res.title || 'Playlist') : '';
    ytResults = list.map(x => ({ ...x, source: 'youtube' }));
    if (!ytResults.length) Expressive.toast('No YouTube results found', 'search_off');
    else if (ytPlaylistTitle) Expressive.toast(`Loaded playlist (${ytResults.length})`, 'playlist_play');
  } catch (e) {
    ytResults = [];
    ytPlaylistTitle = '';
    Expressive.toast(String(e.message || e).slice(0, 80), 'error');
  } finally {
    ytLoading = false;
    render(true);
  }
}

async function downloadYt(t, btnEl) {
  if (!t || ytDownloading.has(t.id)) return;
  ytDownloading.add(t.id);
  if (btnEl) { btnEl.classList.add('busy'); btnEl.firstElementChild.textContent = 'downloading'; }
  Expressive.toast(`Saving "${t.title.slice(0, 28)}"…`, 'download');
  try {
    const res = await api.call('yt-download', t);
    if (res?.library) setLibrary(res.library);
    if (btnEl) { btnEl.classList.remove('busy'); btnEl.classList.add('done'); btnEl.firstElementChild.textContent = 'download_done'; }
    Expressive.toast('Saved to your offline Music folder', 'offline_pin');
  } catch (e) {
    if (btnEl) { btnEl.classList.remove('busy'); btnEl.firstElementChild.textContent = 'download'; }
    Expressive.toast(String(e.message || e).slice(0, 90), 'error');
  } finally {
    ytDownloading.delete(t.id);
  }
}
api.on('yt-progress', p => {
  if (p && p.percent !== undefined && Math.round(p.percent) % 25 === 0) {
    Expressive.toast(`Downloading ${Math.round(p.percent)}% — ${String(p.title || '').slice(0, 22)}`, 'download');
  }
});

const ctxMenu = $('ctx-menu');
function hideCtxMenu() {
  ctxMenu.classList.remove('open');
  ctxMenu.setAttribute('aria-hidden', 'true');
}
function showCtxMenu(x, y, items) {
  ctxMenu.replaceChildren(...items.map(it => {
    if (it === '-') return el('div', 'ctx-sep');
    const b = el('button'); b.type = 'button';
    b.append(icon(it.icon), el('span', '', it.label));
    b.onclick = () => { hideCtxMenu(); it.action(); };
    return b;
  }));
  ctxMenu.classList.add('open');
  ctxMenu.setAttribute('aria-hidden', 'false');
  const r = ctxMenu.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - r.width - 10);
  const top = Math.min(y, window.innerHeight - r.height - 10);
  ctxMenu.style.left = Math.max(8, left) + 'px';
  ctxMenu.style.top = Math.max(48, top) + 'px';
}
function openTrackMenu(e, t) {
  const yt = isYt(t);
  const isNow = current && current.id === t.id && isYt(current) === yt;
  const items = [
    { icon: isNow && !audio.paused ? 'pause' : 'play_arrow', label: isNow && !audio.paused ? 'Pause' : 'Play now', action: () => isNow ? toggle() : play(t) },
    { icon: 'queue_music', label: 'Play next', action: () => {
      const key = yt ? 'yt:' + t.id : t.id;
      if (!queue.includes(key)) queue.unshift(key);
      Expressive.toast('Added to play next', 'queue_music');
    }},
    '-'
  ];
  if (yt) {
    items.push(
      { icon: 'favorite', label: ytFavs.has(t.id) ? 'Remove from favourites' : 'Like song', action: () => love(t) },
      { icon: 'download', label: 'Save to Music folder', action: () => downloadYt(t) }
    );
  } else {
    items.push(
      { icon: 'favorite', label: favs.has(t.id) ? 'Remove from favourites' : 'Add to favourites', action: () => love(t) },
      { icon: 'folder_open', label: 'Show in folder', action: () => api.call('reveal', t.id) },
      '-',
      { icon: 'playlist_remove', label: 'Remove from library', action: () => api.call('hide', t.id).then(setLibrary) }
    );
  }
  showCtxMenu(e.clientX, e.clientY, items);
}
$('player').addEventListener('contextmenu', e => {
  if (!current) return;
  e.preventDefault();
  openTrackMenu(e, current);
});
document.addEventListener('click', e => { if (!e.target.closest('#ctx-menu')) hideCtxMenu(); });
document.addEventListener('scroll', hideCtxMenu, true);

let artBlob;
async function show(t) {
  [['title', t.title], ['artist', t.artist], ['mini-title', t.title], ['mini-artist', t.artist]].forEach(([id, v]) => {
    const e = $(id); e.textContent = v; e.classList.remove('swap'); void e.offsetWidth; e.classList.add('swap');
  });
  $('total').textContent = fmt(t.duration);
  const src = coverUrl(t);
  const picture = () => { if (!src) return icon('music_note'); const i = el('img'); i.alt = ''; i.src = src; return i; };
  $('art').replaceChildren(picture());
  $('mini-art').replaceChildren(picture());
  syncMini(true);
  if (!('mediaSession' in navigator)) return;
  if (artBlob) URL.revokeObjectURL(artBlob);
  artBlob = '';
  try {
    if (isYt(t) && src) artBlob = src;
    else if (src) artBlob = URL.createObjectURL(await (await fetch(src)).blob());
  } catch {}
  if (current?.id !== t.id) return;
  navigator.mediaSession.metadata = new MediaMetadata({ title: t.title, artist: t.artist, album: t.album, artwork: artBlob ? [{ src: artBlob }] : [] });
}
function play(t) {
  if (current && current.id !== t.id) played.push(isYt(current) ? 'yt:' + current.id : current.id);
  current = t;
  audio.src = isYt(t) ? `${api.mediaBase}/yt/${encodeURIComponent(t.id)}` : `${api.mediaBase}/media/${t.id}`;
  if (isYt(t)) Expressive.toast('Streaming from YouTube…', 'play_circle');
  show(t); mark(); start();
}
function resolveQueued(id) {
  if (typeof id === 'string' && id.startsWith('yt:')) {
    const raw = id.slice(3);
    const hit = ytResults.find(x => x.id === raw) || ytFavs.get(raw);
    return hit ? { ...hit, source: 'youtube' } : null;
  }
  return byId.get(id) || null;
}
function toggle() {
  if (!current) {
    const list = visible().length ? visible() : tracks;
    if (!list.length) return Expressive.toast('Add some music first', 'library_music');
    queue = list.map(t => isYt(t) ? 'yt:' + t.id : t.id);
    return play(list[0]);
  }
  audio.paused ? start() : pause();
}
function step(dir, auto) {
  if (!current) return toggle();
  if (dir < 0) {
    if (audio.currentTime > 3) { audio.currentTime = 0; return; }
    while (played.length) {
      const t = resolveQueued(played.pop());
      if (t) { current = t; audio.src = isYt(t) ? `${api.mediaBase}/yt/${encodeURIComponent(t.id)}` : `${api.mediaBase}/media/${t.id}`; show(t); mark(); return start(); }
    }
  }
  const q = queue.length ? queue : tracks.map(t => t.id);
  if (!q.length) return;
  const curKey = isYt(current) ? 'yt:' + current.id : current.id;
  let id;
  const i = q.indexOf(curKey);
  if (shuffle() && dir > 0) {
    const others = q.filter(x => x !== curKey);
    id = others[Math.floor(Math.random() * others.length)] || q[0];
  } else {
    if (auto && repeat === 0 && i === q.length - 1) return paint();
    id = q[i < 0 ? 0 : (i + dir + q.length) % q.length];
  }
  const nextTrack = resolveQueued(id);
  if (nextTrack) play(nextTrack);
}
const commands = { toggle, next: () => step(1), prev: () => step(-1) };

let lastMiniSent = 0;
function syncMini(force = false) {
  const now = performance.now();
  if (!force && now - lastMiniSent < 250) return;
  lastMiniSent = now;
  const root = document.documentElement;
  const p = audio.duration ? audio.currentTime / audio.duration : 0;
  let cover = '';
  if (current) {
    if (isYt(current)) cover = current.thumb || '';
    else if (current.cover) cover = `${api.mediaBase}/cover/${current.cover}`;
  }
  api.call('mini-sync', {
    title: current ? current.title : 'Nothing playing',
    artist: current ? current.artist : '',
    cover,
    playing: !audio.paused,
    progress: p,
    hue: getComputedStyle(root).getPropertyValue('--ex-h').trim() || '295',
    mono: root.hasAttribute('data-mono'),
    theme: root.dataset.theme || 'system'
  });
}

function paint() {
  const on = !audio.paused;
  [$('play'), $('mini-play')].forEach(b => { b.firstElementChild.textContent = on ? 'pause' : 'play_arrow'; b.setAttribute('aria-label', on ? 'Pause' : 'Play'); });
  $('player').classList.toggle('paused', !on);
  syncMini(true);
}
audio.onplay = () => { paint(); api.call('playing', true); };
audio.onpause = () => { paint(); api.call('playing', false); };
audio.onended = () => { if (repeat === 2) { audio.currentTime = 0; start(); } else step(1, true); };
audio.onerror = () => { if (current) Expressive.toast('This track could not be played', 'error'); };
audio.onloadedmetadata = () => { if (isFinite(audio.duration)) $('total').textContent = fmt(audio.duration); };
if ('mediaSession' in navigator) {
  const on = (a, f) => navigator.mediaSession.setActionHandler(a, f);
  on('play', start); on('pause', pause); on('previoustrack', commands.prev); on('nexttrack', commands.next);
  on('seekto', d => { audio.currentTime = d.seekTime; });
}
api.on('command', c => commands[c]?.());

document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.cmd) commands[b.dataset.cmd]();
  const parent = b.parentElement.id, v = b.dataset.v;
  if (parent === 'tabs') { tab = v; group = null; render(); }
  if (parent === 'settings-tabs') showSettingsTab(v);
  if (parent === 'theme') { save('theme', v); api.call('theme', v); setTimeout(() => drawEqMap(), 80); }
  if (parent === 'rate') { audio.defaultPlaybackRate = audio.playbackRate = +v; save('rate', v); Expressive.toast(`Playback speed ${v}x`, 'speed'); }
  if (b.dataset.exColor) setColour(b.dataset.exColor);
});
$('back').onclick = () => {
  if (tab === 'youtube') { ytPlaylistTitle = ''; ytResults = []; render(); return; }
  group = null; render();
};
const syncSearchClear = () => { $('search-clear').hidden = !$('search').value; };
$('search').oninput = () => { syncSearchClear(); if (tab !== 'youtube') render(false); };
$('search-clear').onclick = () => {
  $('search').value = '';
  syncSearchClear();
  if (tab === 'youtube') { ytResults = []; render(false); }
  else render(false);
  $('search').focus();
};
$('search').addEventListener('keydown', e => { if (e.key === 'Enter' && tab === 'youtube') searchYt(); });
$('yt-search-btn').onclick = searchYt;
$('add').onclick = () => api.call('add-files').then(setLibrary);
$('dl-current').onclick = () => { if (isYt(current)) downloadYt(current); };
$('pop-mini').onclick = () => { syncMini(true); api.call('mini-open'); };

function shakePlayer() {
  const p = $('player'), libBtn = $('show-lib');
  p.classList.remove('nope'); void p.offsetWidth; p.classList.add('nope');
  libBtn.classList.remove('nudge'); void libBtn.offsetWidth; libBtn.classList.add('nudge');
  Expressive.toast('Open Library first to collapse', 'library_music');
}
const expand = on => {
  if (!on && body.classList.contains('lib-hidden')) { shakePlayer(); return; }
  body.classList.toggle('expanded', on);
};
$('expand').onclick = () => expand(true);
$('collapse').onclick = () => expand(false);

function setLibHidden(hidden) {
  body.classList.toggle('lib-hidden', hidden);
  $('show-lib').hidden = !hidden;
  if (hidden && !body.classList.contains('expanded')) body.classList.add('expanded');
}
$('close-lib').onclick = () => setLibHidden(true);
$('show-lib').onclick = () => setLibHidden(false);

$('love').onclick = () => { if (current) love(current); };
function paintRepeat() {
  const b = $('repeat'), label = 'Repeat: ' + ['off', 'all songs', 'this song'][repeat];
  b.classList.toggle('ex-tonal', !repeat); b.setAttribute('aria-pressed', !!repeat); b.setAttribute('aria-label', label); b.title = label;
  b.firstElementChild.textContent = repeat === 2 ? 'repeat_one' : 'repeat';
}
$('repeat').onclick = () => { repeat = (repeat + 1) % 3; save('repeat', repeat); paintRepeat(); Expressive.toast($('repeat').title, repeat === 2 ? 'repeat_one' : 'repeat'); };
function slide(input, v) { input.value = v; input.dispatchEvent(new Event('input', { bubbles: true })); }

let showVol = load('showVol', false);
function applyShowVol(on) {
  showVol = !!on;
  save('showVol', showVol);
  body.classList.toggle('show-volume', showVol);
  $('show-vol').checked = showVol;
  if (!showVol) {
    audio.muted = false;
    audio.volume = 1;
  } else {
    audio.volume = $('volume').value / 100;
  }
  paintVolume();
}
$('show-vol').onchange = () => {
  applyShowVol($('show-vol').checked);
  Expressive.toast(showVol ? 'Volume slider enabled' : 'Windows controls volume', 'volume_up');
};

const paintVolume = () => { $('mute').firstElementChild.textContent = audio.muted || audio.volume === 0 ? 'volume_off' : 'volume_up'; };
$('volume').oninput = () => { audio.muted = false; audio.volume = $('volume').value / 100; save('volume', +$('volume').value); paintVolume(); };
$('mute').onclick = () => { audio.muted = !audio.muted; paintVolume(); };

let dragging = false;
const seek = $('seek');
seek.oninput = () => { dragging = true; $('cur').textContent = fmt(seek.value / 1000 * (audio.duration || 0)); };
seek.onchange = () => { if (audio.duration) audio.currentTime = seek.value / 1000 * audio.duration; dragging = false; };
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => {
  e.preventDefault();
  const list = [...e.dataTransfer.files].map(f => api.pathOf(f));
  if (list.length) api.call('drop', list).then(setLibrary);
});
addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    hideCtxMenu();
    if (body.classList.contains('eq-open')) return eqOpen(false);
    if (body.classList.contains('settings-open')) return settings(false);
    return expand(false);
  }
  if (e.target.closest('input,button,textarea') || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.code === 'Space') { e.preventDefault(); toggle(); }
  else if (e.key === 'ArrowRight' && audio.duration) audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
  else if (e.key === 'ArrowLeft') audio.currentTime = Math.max(0, audio.currentTime - 5);
});

function settings(open) {
  hideCtxMenu();
  if (open) eqOpen(false);
  body.classList.toggle('settings-open', open);
  $('settings').inert = !open;
  if (open) {
    requestAnimationFrame(() => Expressive.init($('settings')));
    loadYtConfig();
  }
}
function showSettingsTab(name) {
  const panels = { general: $('tab-general'), appearance: $('tab-appearance'), youtube: $('tab-youtube') };
  Object.entries(panels).forEach(([k, panel]) => {
    const active = k === name;
    panel.hidden = !active;
    if (active) {
      panel.style.animation = 'none';
      void panel.offsetWidth;
      panel.style.animation = '';
    }
  });
  $('settings-tabs').querySelectorAll(':scope > button').forEach(b => {
    const active = b.dataset.v === name;
    b.setAttribute('aria-pressed', active);
    b.setAttribute('aria-selected', active);
  });
}
$('open-settings').onclick = () => settings(true);
$('close-settings').onclick = () => settings(false);
$('open-github').onclick = () => api.call('open-url', 'https://github.com/MrDay7s1204');

function paintYtStatus(st) {
  const badge = $('yt-bin-badge'), pathEl = $('yt-bin-path');
  if (st && st.ok) {
    badge.textContent = 'Ready ' + (st.version || '');
    badge.classList.add('ok');
    pathEl.textContent = st.path || 'yt-dlp';
  } else {
    badge.textContent = 'Not found';
    badge.classList.remove('ok');
    pathEl.textContent = 'Click "Download yt-dlp" or locate yt-dlp.exe';
  }
}
async function loadYtConfig() {
  try {
    const cfg = await api.call('yt-get-config');
    $('yt-music-dir').textContent = cfg.musicDir || 'Music';
    paintYtStatus(cfg.status);
  } catch {}
}
$('yt-pick-bin').onclick = async () => {
  const st = await api.call('yt-pick-bin');
  if (st) { paintYtStatus(st); Expressive.toast(st.ok ? 'yt-dlp ready!' : 'Invalid yt-dlp file', st.ok ? 'check_circle' : 'error'); }
};
$('yt-install-bin').onclick = async () => {
  const btn = $('yt-install-bin');
  btn.disabled = true;
  Expressive.toast('Downloading yt-dlp from GitHub…', 'download');
  try {
    const st = await api.call('yt-install-bin');
    paintYtStatus(st);
    Expressive.toast(st.ok ? `yt-dlp ${st.version} installed!` : 'Download failed', st.ok ? 'check_circle' : 'error');
  } catch (e) {
    Expressive.toast('Download failed: ' + String(e.message || e).slice(0, 60), 'error');
  } finally {
    btn.disabled = false;
  }
};

function eqOpen(open) {
  hideCtxMenu();
  if (open) body.classList.remove('settings-open'), $('settings').inert = true;
  body.classList.toggle('eq-open', open);
  $('eq-panel').inert = !open;
  $('open-eq').classList.toggle('eq-active', open);
  if (open) requestAnimationFrame(() => { resizeEqCanvas(); drawEqMap(); });
}
$('open-eq').onclick = () => eqOpen(!body.classList.contains('eq-open'));
$('close-eq').onclick = $('scrim').onclick = () => eqOpen(false);

function choose(id, v) { $(id).querySelectorAll(':scope > button').forEach(b => b.setAttribute('aria-pressed', b.dataset.v === String(v))); }

let accentHex = '', useAccent = load('useAccent', true), colour = load('colour', '295');
let rainbow = load('rainbow', false), rainbowHue = parseFloat(colour) || 295, lastRainbowSync = 0, lastRainbowStep = 0;
function hueOf(hex) {
  const lin = i => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; };
  const r = lin(0), g = lin(2), b = lin(4);
  const l = Math.cbrt(.4122214708*r + .5363325363*g + .0514459929*b), m = Math.cbrt(.2119034982*r + .6806995451*g + .1073969566*b), s = Math.cbrt(.0883024619*r + .2817188376*g + .6299787005*b);
  const A = 1.9779984951*l - 2.428592205*m + .4505937099*s, B = .0259040371*l + .7827717662*m - .808675766*s;
  return Math.hypot(A, B) < .02 ? 'mono' : String(Math.round((Math.atan2(B, A) * 180 / Math.PI + 360) % 360));
}
function paintColour() {
  if (rainbow) {
    document.documentElement.removeAttribute('data-mono');
    document.documentElement.style.setProperty('--ex-h', rainbowHue.toFixed(1));
    $('hue').value = Math.round(rainbowHue);
    $('win-accent').setAttribute('aria-pressed', 'false');
    document.querySelectorAll('[data-ex-color]').forEach(s => s.setAttribute('aria-pressed', 'false'));
    titlebar();
    syncMini(true);
    return;
  }
  const v = useAccent && accentHex ? hueOf(accentHex) : colour;
  Expressive.setColor(v);
  if (v !== 'mono') $('hue').value = v;
  if (useAccent) document.querySelectorAll('[data-ex-color]').forEach(s => s.setAttribute('aria-pressed', 'false'));
  $('win-accent').setAttribute('aria-pressed', useAccent);
  titlebar();
  syncMini(true);
  setTimeout(() => drawEqMap(), 70);
}
function setColour(v) { rainbow = false; save('rainbow', false); $('rainbow').checked = false; colour = v; useAccent = false; save('colour', v); save('useAccent', false); paintColour(); }
$('win-accent').onclick = () => { rainbow = false; save('rainbow', false); $('rainbow').checked = false; useAccent = true; save('useAccent', true); paintColour(); Expressive.toast('Using Windows accent colour', 'palette'); };
$('hue').oninput = () => setColour($('hue').value);
$('rainbow').onchange = () => {
  rainbow = $('rainbow').checked;
  save('rainbow', rainbow);
  if (rainbow) {
    rainbowHue = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ex-h')) || 295;
    document.documentElement.removeAttribute('data-mono');
    Expressive.toast('Rainbow mode on', 'palette');
  } else {
    paintColour();
  }
};
function titlebar() {
  requestAnimationFrame(() => {
    const c = readTokenRGB('--ex-bg'), t = readTokenRGB('--ex-text');
    const hex = a => '#' + a.map(n => n.toString(16).padStart(2, '0')).join('');
    api.call('titlebar', { color: hex(c), symbol: hex(t) });
  });
}
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { titlebar(); setTimeout(() => drawEqMap(), 70); });
api.on('accent', hex => { accentHex = hex; paintColour(); });

const eqCanvas = $('eq-canvas');
const eqCtx = eqCanvas.getContext('2d');
let eqW = 460, eqH = 260, activeBand = -1, hoverBand = -1;
const EQ_PAD = { left: 36, right: 20, top: 28, bottom: 30 };

function bandPos(i, gainVal) {
  const plotW = Math.max(10, eqW - EQ_PAD.left - EQ_PAD.right);
  const plotH = Math.max(10, eqH - EQ_PAD.top - EQ_PAD.bottom);
  const x = EQ_PAD.left + (plotW * i) / (FREQ.length - 1);
  const y = EQ_PAD.top + plotH * (1 - (gainVal + 12) / 24);
  return { x, y };
}
function yToGain(y) {
  const plotH = Math.max(10, eqH - EQ_PAD.top - EQ_PAD.bottom);
  const raw = 12 - ((y - EQ_PAD.top) / plotH) * 24;
  return Math.max(-12, Math.min(12, Math.round(raw * 2) / 2));
}
function resizeEqCanvas() {
  const wrap = $('eq-map-wrap');
  const r = wrap.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  eqW = r.width; eqH = r.height;
  eqCanvas.width = Math.round(eqW * dpr);
  eqCanvas.height = Math.round(eqH * dpr);
  eqCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
new ResizeObserver(() => { resizeEqCanvas(); drawEqMap(); }).observe($('eq-map-wrap'));

function drawEqMap(values = eqDisplay) {
  if (!eqW || !eqH) return;
  const cPrimary = readTokenRGB('--ex-primary');
  const cOnPrimary = readTokenRGB('--ex-on-primary');
  const cOutline = readTokenRGB('--ex-outline');
  const cMuted = readTokenRGB('--ex-muted');
  const cSurface = readTokenRGB('--ex-bg');

  eqCtx.clearRect(0, 0, eqW, eqH);

  const plotW = eqW - EQ_PAD.left - EQ_PAD.right;
  const plotH = eqH - EQ_PAD.top - EQ_PAD.bottom;
  eqCtx.fillStyle = rgb(cOutline, 0.24);
  const stepX = plotW / 18, stepY = plotH / 8;
  for (let gx = EQ_PAD.left; gx <= eqW - EQ_PAD.right + 1; gx += stepX) {
    for (let gy = EQ_PAD.top; gy <= eqH - EQ_PAD.bottom + 1; gy += stepY) {
      eqCtx.beginPath();
      eqCtx.arc(gx, gy, 1.35, 0, Math.PI * 2);
      eqCtx.fill();
    }
  }

  eqCtx.font = '700 10px "Roboto Flex", system-ui, sans-serif';
  eqCtx.textAlign = 'right';
  eqCtx.textBaseline = 'middle';
  for (const db of [12, 6, 0, -6, -12]) {
    const y = bandPos(0, db).y;
    eqCtx.beginPath();
    eqCtx.moveTo(EQ_PAD.left, y);
    eqCtx.lineTo(eqW - EQ_PAD.right, y);
    eqCtx.strokeStyle = db === 0 ? rgb(cOutline, 0.55) : rgb(cOutline, 0.24);
    eqCtx.lineWidth = db === 0 ? 1.5 : 1;
    eqCtx.setLineDash(db === 0 ? [5, 5] : []);
    eqCtx.stroke();
    eqCtx.setLineDash([]);
    eqCtx.fillStyle = db === 0 ? rgb(cPrimary) : rgb(cMuted, 0.9);
    eqCtx.fillText((db > 0 ? '+' : '') + db, EQ_PAD.left - 8, y);
  }

  eqCtx.textAlign = 'center';
  eqCtx.textBaseline = 'top';
  const pts = values.map((v, i) => bandPos(i, v));
  const zeroY = bandPos(0, 0).y;
  for (let i = 0; i < FREQ.length; i++) {
    const x = pts[i].x;
    const isFocus = i === activeBand || i === hoverBand;
    eqCtx.beginPath();
    eqCtx.moveTo(x, EQ_PAD.top);
    eqCtx.lineTo(x, eqH - EQ_PAD.bottom);
    eqCtx.strokeStyle = isFocus ? rgb(cPrimary, 0.34) : rgb(cOutline, 0.14);
    eqCtx.lineWidth = isFocus ? 2 : 1;
    eqCtx.stroke();
    eqCtx.fillStyle = isFocus ? rgb(cPrimary) : rgb(cMuted, 0.9);
    eqCtx.font = (isFocus ? '900' : '700') + ' 10.5px "Roboto Flex", system-ui, sans-serif';
    eqCtx.fillText(FREQ_LABEL[i], x, eqH - EQ_PAD.bottom + 10);
  }

  const traceCurve = () => {
    eqCtx.moveTo(pts[0].x, pts[0].y);
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i], p1 = pts[i + 1];
      const cx = (p0.x + p1.x) / 2;
      eqCtx.bezierCurveTo(cx, p0.y, cx, p1.y, p1.x, p1.y);
    }
  };

  const grad = eqCtx.createLinearGradient(0, EQ_PAD.top, 0, eqH - EQ_PAD.bottom);
  grad.addColorStop(0, rgb(cPrimary, 0.28));
  grad.addColorStop(0.5, rgb(cPrimary, 0.03));
  grad.addColorStop(1, rgb(cPrimary, 0.28));
  eqCtx.beginPath();
  traceCurve();
  eqCtx.lineTo(pts[pts.length - 1].x, zeroY);
  eqCtx.lineTo(pts[0].x, zeroY);
  eqCtx.closePath();
  eqCtx.fillStyle = grad;
  eqCtx.fill();

  eqCtx.beginPath();
  traceCurve();
  eqCtx.strokeStyle = rgb(cPrimary);
  eqCtx.lineWidth = 3.5;
  eqCtx.lineCap = 'round';
  eqCtx.lineJoin = 'round';
  eqCtx.stroke();

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const isAct = i === activeBand;
    const isHov = i === hoverBand;
    const r = isAct ? 9.5 : isHov ? 8.5 : 6.5;
    if (isAct || isHov) {
      eqCtx.beginPath();
      eqCtx.arc(p.x, p.y, r + 7, 0, Math.PI * 2);
      eqCtx.fillStyle = rgb(cPrimary, 0.24);
      eqCtx.fill();
    }
    eqCtx.beginPath();
    eqCtx.arc(p.x, p.y, r, 0, Math.PI * 2);
    eqCtx.fillStyle = isAct ? rgb(cPrimary) : rgb(cSurface);
    eqCtx.fill();
    eqCtx.lineWidth = 3;
    eqCtx.strokeStyle = rgb(cPrimary);
    eqCtx.stroke();
    if (Math.abs(values[i]) > 0.1 && !isAct) {
      eqCtx.beginPath();
      eqCtx.arc(p.x, p.y, 2.2, 0, Math.PI * 2);
      eqCtx.fillStyle = rgb(cPrimary);
      eqCtx.fill();
    }
  }

  const focus = activeBand >= 0 ? activeBand : hoverBand;
  if (focus >= 0) {
    const p = pts[focus];
    const g = values[focus];
    const valStr = (g > 0 ? '+' : '') + (g % 1 === 0 ? Math.round(g) : g.toFixed(1));
    const text = `${FREQ_LABEL[focus]} Hz · ${valStr} dB`;
    eqCtx.font = '800 11.5px "Roboto Flex", system-ui, sans-serif';
    const tw = eqCtx.measureText(text).width;
    const bw = tw + 20, bh = 26;
    const bx = Math.max(8, Math.min(eqW - bw - 8, p.x - bw / 2));
    const by = p.y - 40 < 6 ? p.y + 16 : p.y - 40;
    eqCtx.beginPath();
    eqCtx.roundRect(bx, by, bw, bh, 13);
    eqCtx.fillStyle = rgb(cPrimary);
    eqCtx.fill();
    eqCtx.fillStyle = rgb(cOnPrimary);
    eqCtx.textAlign = 'center';
    eqCtx.textBaseline = 'middle';
    eqCtx.fillText(text, bx + bw / 2, by + bh / 2 + 0.5);
  }
}

function updateReadout(i) {
  if (i < 0) { $('eq-readout').textContent = 'Select a band'; return; }
  const g = gains[i];
  const valStr = (g > 0 ? '+' : '') + (g % 1 === 0 ? Math.round(g) : g.toFixed(1));
  $('eq-readout').textContent = `${FREQ_LABEL[i]} Hz · ${valStr} dB`;
}

function pointerPos(e) {
  const r = eqCanvas.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
function nearestBand(x) {
  let best = 0, dist = Infinity;
  for (let i = 0; i < FREQ.length; i++) {
    const d = Math.abs(bandPos(i, 0).x - x);
    if (d < dist) { dist = d; best = i; }
  }
  return best;
}

eqCanvas.addEventListener('pointerdown', e => {
  if (!eqOn) return;
  stopTween();
  const { x, y } = pointerPos(e);
  activeBand = nearestBand(x);
  eqCanvas.classList.add('dragging');
  eqCanvas.setPointerCapture(e.pointerId);
  const g = yToGain(y);
  gains[activeBand] = g;
  eqDisplay[activeBand] = g;
  save('eq', gains);
  syncEqControls();
  drawEqMap();
  updateReadout(activeBand);
  applyEq();
});
eqCanvas.addEventListener('pointermove', e => {
  const { x, y } = pointerPos(e);
  const idx = nearestBand(x);
  if (activeBand >= 0) {
    activeBand = idx;
    const g = yToGain(y);
    gains[activeBand] = g;
    eqDisplay[activeBand] = g;
    save('eq', gains);
    syncEqControls();
    drawEqMap();
    updateReadout(activeBand);
    applyEq();
  } else if (hoverBand !== idx) {
    hoverBand = idx;
    updateReadout(hoverBand);
    drawEqMap();
  }
});
const endDrag = () => {
  if (activeBand >= 0) { activeBand = -1; eqCanvas.classList.remove('dragging'); drawEqMap(); }
};
eqCanvas.addEventListener('pointerup', endDrag);
eqCanvas.addEventListener('pointercancel', endDrag);
eqCanvas.addEventListener('pointerleave', () => {
  if (activeBand < 0) { hoverBand = -1; updateReadout(-1); drawEqMap(); }
});
eqCanvas.addEventListener('dblclick', e => {
  if (!eqOn) return;
  const idx = nearestBand(pointerPos(e).x);
  const target = gains.slice();
  target[idx] = 0;
  morphTo(target);
  updateReadout(idx);
});

const bands = FREQ.map((f, i) => {
  const wrap = el('label', 'band'), out = el('output'), input = el('input');
  Object.assign(input, { type: 'range', min: -12, max: 12, step: 0.5 });
  const name = FREQ_LABEL[i];
  input.setAttribute('aria-label', name + ' hertz');
  input.oninput = () => {
    stopTween();
    gains[i] = +input.value;
    eqDisplay[i] = gains[i];
    save('eq', gains);
    syncEqControls();
    drawEqMap();
    updateReadout(i);
    applyEq();
  };
  wrap.append(out, input, el('span', '', name));
  $('bands').append(wrap);
  return { input, out };
});
const presetButtons = Object.keys(PRESETS).map(name => {
  const b = el('button', 'ex-btn ex-outlined ex-chip', name); b.type = 'button';
  b.onclick = () => { morphTo(PRESETS[name]); Expressive.toast(`EQ: ${name}`, 'equalizer'); };
  $('presets').append(b);
  return b;
});
function syncEqControls(values = eqDisplay) {
  bands.forEach((b, i) => {
    b.input.value = values[i];
    b.input.style.setProperty('--v', (values[i] + 12) / 24 * 100 + '%');
    b.out.textContent = (values[i] > 0 ? '+' : '') + Math.round(values[i]);
  });
  presetButtons.forEach(b => b.setAttribute('aria-pressed', String(PRESETS[b.textContent]) === String(gains)));
}
let tween = 0;
const stopTween = () => cancelAnimationFrame(tween);
function morphTo(target) {
  stopTween();
  const from = eqDisplay.slice(), t0 = performance.now(), length = $('calm').checked ? 1 : 420 / animSpeed;
  gains = target.slice(); save('eq', gains); applyEq();
  const frame = now => {
    const k = Math.min(1, (now - t0) / length), e = 1 - (1 - k) ** 3;
    eqDisplay = from.map((v, i) => v + (target[i] - v) * e);
    syncEqControls(eqDisplay);
    drawEqMap(eqDisplay);
    if (k < 1) tween = requestAnimationFrame(frame);
    else { eqDisplay = gains.slice(); syncEqControls(); drawEqMap(); }
  };
  tween = requestAnimationFrame(frame);
}
function paintEqState() {
  body.classList.toggle('eq-off', !eqOn);
  $('eq-badge').textContent = eqOn ? 'ON' : 'OFF';
}
$('eq-on').onchange = () => {
  eqOn = $('eq-on').checked; save('eqOn', eqOn);
  paintEqState(); applyEq();
  Expressive.toast(eqOn ? 'Equaliser enabled' : 'Equaliser bypassed', 'equalizer');
};
$('eq-reset').onclick = () => { morphTo(PRESETS.Flat); updateReadout(-1); Expressive.toast('Equaliser reset to Flat', 'restart_alt'); };
$('eq-toggle-sliders').onclick = () => {
  const show = $('eq-sliders-card').hidden;
  $('eq-sliders-card').hidden = !show;
  $('eq-toggle-sliders').setAttribute('aria-pressed', show);
  $('eq-toggle-sliders').setAttribute('aria-expanded', show);
};
$('preamp').oninput = () => {
  pre = +$('preamp').value; save('preamp', pre);
  $('pre-out').textContent = (pre > 0 ? '+' : '') + pre + ' dB';
  applyEq();
};

$('anim').oninput = () => { animSpeed = +$('anim').value; save('anim', animSpeed); $('anim-out').textContent = animSpeed + 'x'; tune(); };
$('calm').onchange = () => { save('calm', $('calm').checked); body.classList.toggle('calm', $('calm').checked); };
$('morph').onchange = () => save('morph', $('morph').checked);
$('fade').onchange = () => save('fade', $('fade').checked);

function renderFolders() {
  $('music-path').textContent = lib.music;
  $('use-music').checked = lib.useMusic;
  $('folders').replaceChildren(...lib.folders.map(f => {
    const r = el('div', 'folder'), b = el('button', 'ex-btn ex-text ex-xs', 'Remove'); b.type = 'button';
    b.onclick = () => api.call('remove-folder', f).then(setLibrary);
    r.append(icon('folder'), el('span', '', f), b);
    return r;
  }));
  $('restore').hidden = !lib.hidden;
  $('restore').textContent = 'Restore removed songs (' + lib.hidden + ')';
}
$('use-music').onchange = () => api.call('use-music', $('use-music').checked).then(setLibrary);
$('add-folder').onclick = () => api.call('add-folder').then(setLibrary);
$('rescan').onclick = () => api.call('scan').then(d => { setLibrary(d); Expressive.toast(d.tracks.length + (d.tracks.length === 1 ? ' song' : ' songs') + ' in your library', 'library_music'); });
$('restore').onclick = () => api.call('restore').then(setLibrary);
$('startup').onchange = () => api.call('startup', $('startup').checked).then(v => { $('startup').checked = v; });
$('minimised').onchange = () => api.call('start-minimised', $('minimised').checked);
$('float-on-close').onchange = () => api.call('float-on-close', $('float-on-close').checked);
api.on('library', setLibrary);
api.on('scan-progress', p => { if (!tracks.length) $('list').replaceChildren(empty(`Reading your music… ${p.done} of ${p.total}`)); });

const shapes = [[9, .06], [5, .07], [2, .08], [12, .045], [4, .08], [0, 0]];
let phase = 0, amp = 0, spin = 0, last = 0;
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(50, now - last); last = now;
  const on = !audio.paused && !$('calm').checked;
  amp += ((on ? 1 : 0) - amp) * Math.min(1, dt / 150);
  if (on) phase += dt / 160 * animSpeed;
  if (on && $('morph').checked) spin += dt / 1400 * animSpeed;
  if (rainbow && !$('calm').checked && now - lastRainbowStep >= 220) {
    lastRainbowStep = now;
    rainbowHue = (rainbowHue + 4 * animSpeed) % 360;
    document.documentElement.style.setProperty('--ex-h', Math.round(rainbowHue));
    if (now - lastRainbowSync >= 550) {
      lastRainbowSync = now;
      if (body.classList.contains('settings-open')) $('hue').value = Math.round(rainbowHue);
      if (body.classList.contains('eq-open')) drawEqMap();
      syncMini(false);
    }
  }
  const p = dragging ? seek.value / 1000 : audio.duration ? audio.currentTime / audio.duration : 0;
  $('mini-bar').style.scale = `${p} 1`;
  if (!audio.paused) syncMini(false);
  if (!body.classList.contains('expanded')) return;
  if (!dragging) { seek.value = Math.round(p * 1000); $('cur').textContent = fmt(audio.currentTime); }
  const w = $('wave').ownerSVGElement.clientWidth;
  if (w) {
    const end = 4 + (w - 8) * p; let d = 'M4 18';
    for (let x = 4; x <= end; x += 2) d += 'L' + x + ' ' + (18 + 5 * amp * Math.sin(x / 40 * 2 * Math.PI - phase)).toFixed(2);
    $('wave').setAttribute('d', d);
    $('rest').setAttribute('d', end + 14 < w - 4 ? `M${end + 14} 18H${w - 4}` : '');
    $('knob').setAttribute('d', `M${end + 1} 6V30`);
  }
  const s = spin % shapes.length, i = Math.floor(s), f = s - i, k = f * f * (3 - 2 * f), a = shapes[i], b = shapes[(i + 1) % shapes.length];
  const pts = [];
  for (let n = 0; n < 90; n++) {
    const q = n / 90 * 2 * Math.PI, rad = c => (1 + c[1] * Math.cos(c[0] * (q - spin))) / (1 + c[1]);
    const r = 50 * (rad(a) * (1 - k) + rad(b) * k);
    pts.push((50 + r * Math.cos(q)).toFixed(2) + '% ' + (50 + r * Math.sin(q)).toFixed(2) + '%');
  }
  $('art').style.clipPath = `polygon(${pts.join(',')})`;
}

(async () => {
  await api.ready;
  slide($('volume'), load('volume', 100));
  applyShowVol(showVol);
  slide($('preamp'), pre);
  slide($('anim'), animSpeed);
  $('eq-on').checked = eqOn; paintEqState();
  $('calm').checked = load('calm', matchMedia('(prefers-reduced-motion: reduce)').matches); body.classList.toggle('calm', $('calm').checked);
  $('morph').checked = load('morph', true);
  $('fade').checked = load('fade', true);
  const rate = load('rate', '1'); choose('rate', rate); audio.defaultPlaybackRate = audio.playbackRate = +rate;
  const theme = load('theme', 'system'); choose('theme', theme); await api.call('theme', theme);
  const sys = await api.call('system');
  accentHex = sys.accent; if (!accentHex) { $('win-accent').hidden = true; useAccent = false; }
  $('startup').checked = sys.startup; $('minimised').checked = sys.startMinimised;
  $('float-on-close').checked = sys.floatOnClose !== false;
  $('rainbow').checked = rainbow;
  paintColour(); syncEqControls(); resizeEqCanvas(); drawEqMap(); paintRepeat(); paint(); render();
  requestAnimationFrame(frame);
  setLibrary(await api.call('scan'));
  render();
})();
})();

const { app, BrowserWindow, protocol, ipcMain, dialog, nativeTheme, systemPreferences, shell, nativeImage, screen, Tray, Menu } = require('electron');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const https = require('https');

const APP_VERSION_LABEL = '2.0.1 Beta';
const AUDIO = /\.(mp3|m4a|m4b|mp4|aac|flac|wav|ogg|opus|webm)$/i;
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.m4b': 'audio/mp4', '.mp4': 'audio/mp4',
  '.aac': 'audio/aac', '.flac': 'audio/flac', '.wav': 'audio/wav', '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg', '.webm': 'audio/webm'
};
const sha = s => crypto.createHash('sha1').update(s).digest('hex').slice(0, 16);

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
]);

let win, miniWin, tray, isQuitting = false, isPlaying = false;
let state, stateFile, coverDir, binDir, ytCookieFile, watchers = [], rescanTimer, scanning = null;
let lastMiniState = { title: 'Nothing playing', artist: '', cover: '', playing: false, progress: 0, hue: '295', mono: false, theme: 'system' };
const paths = new Map();
const ytStreamCache = new Map();

const defaults = () => ({
  useMusic: true, folders: [], files: [], hidden: [], cache: {},
  startMinimised: false, bounds: null, miniBounds: null,
  floatOnClose: true,
  ytToken: '', ytDlpPath: ''
});
function loadState() {
  try { return { ...defaults(), ...JSON.parse(fs.readFileSync(stateFile, 'utf8')) }; }
  catch { return defaults(); }
}
function saveState() {
  try {
    fs.writeFileSync(stateFile + '.tmp', JSON.stringify(state));
    fs.renameSync(stateFile + '.tmp', stateFile);
  } catch (e) { console.error(e); }
}
const roots = () => [...(state.useMusic ? [app.getPath('music')] : []), ...state.folders];

async function walk(dir, out, depth = 0) {
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name.startsWith('$')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth < 12) await walk(p, out, depth + 1); }
    else if (AUDIO.test(e.name)) out.add(p);
  }
}

async function readTags(file, stat) {
  const name = path.basename(file, path.extname(file)), parts = name.split(' - ');
  const t = {
    title: parts.length > 1 ? parts.slice(1).join(' - ') : name,
    artist: parts.length > 1 ? parts[0] : 'Unknown artist',
    album: path.basename(path.dirname(file)),
    track: 0, duration: 0, cover: '', mtime: stat.mtimeMs, size: stat.size
  };
  try {
    const mm = await import('music-metadata');
    let m = await mm.parseFile(file);
    if (!m.format.duration) m = await mm.parseFile(file, { duration: true });
    const c = m.common;
    if (c.title) t.title = c.title;
    if (c.artist) t.artist = c.artist;
    if (c.album) t.album = c.album;
    t.track = c.track?.no || 0;
    t.duration = m.format.duration || 0;
    const pic = c.picture?.[0];
    if (pic) {
      t.cover = sha(Buffer.from(pic.data)) + (/png/i.test(pic.format) ? '.png' : '.jpg');
      await fsp.writeFile(path.join(coverDir, t.cover), pic.data, { flag: 'wx' }).catch(() => {});
    }
  } catch {}

  if (!t.cover) {
    const baseNoExt = path.join(path.dirname(file), name);
    for (const ext of ['.jpg', '.jpeg', '.png', '.webp']) {
      const sidecar = baseNoExt + ext;
      if (fs.existsSync(sidecar)) {
        try {
          const data = await fsp.readFile(sidecar);
          t.cover = sha(data) + (ext === '.jpeg' ? '.jpg' : ext);
          await fsp.writeFile(path.join(coverDir, t.cover), data, { flag: 'wx' }).catch(() => {});
          break;
        } catch {}
      }
    }
  }
  return t;
}

async function doScan() {
  const found = new Set();
  for (const r of roots()) await walk(r, found);
  for (const f of state.files) if (fs.existsSync(f)) found.add(f);
  const cache = {}, tracks = [], hidden = new Set(state.hidden);
  let n = 0;
  for (const file of found) {
    n++;
    let stat;
    try { stat = await fsp.stat(file); } catch { continue; }
    let t = state.cache[file];
    if (!t || t.mtime !== stat.mtimeMs || t.size !== stat.size) {
      t = await readTags(file, stat);
      if (n % 25 === 0) win?.webContents.send('scan-progress', { done: n, total: found.size });
    }
    cache[file] = t;
    if (hidden.has(file)) continue;
    const id = sha(file);
    paths.set(id, file);
    tracks.push({ id, title: t.title, artist: t.artist, album: t.album, track: t.track, duration: t.duration, cover: t.cover, added: t.mtime });
  }
  state.cache = cache;
  saveState();
  return { tracks, folders: state.folders, music: app.getPath('music'), useMusic: state.useMusic, hidden: state.hidden.length };
}
function scan() {
  scanning = (scanning || Promise.resolve()).catch(() => {}).then(doScan);
  return scanning;
}

function watch() {
  watchers.forEach(w => w.close());
  watchers = [];
  for (const r of roots()) {
    try {
      const w = fs.watch(r, { recursive: true }, () => {
        clearTimeout(rescanTimer);
        rescanTimer = setTimeout(async () => win?.webContents.send('library', await scan()), 2500);
      });
      w.on('error', () => {});
      watchers.push(w);
    } catch {}
  }
}

function findYtDlp() {
  const candidates = [];
  if (state.ytDlpPath) candidates.push(state.ytDlpPath);
  if (binDir) candidates.push(path.join(binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp'));
  candidates.push(path.join(path.dirname(process.execPath), 'resources', 'bin', 'yt-dlp.exe'));
  candidates.push(path.join(__dirname, 'bin', 'yt-dlp.exe'));
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
}

function writeCookieFile(raw) {
  if (!raw || !raw.trim()) {
    try { fs.unlinkSync(ytCookieFile); } catch {}
    return '';
  }
  const trimmed = raw.trim();
  if (trimmed.includes('\t') && (trimmed.startsWith('# Netscape') || trimmed.includes('.youtube.com'))) {
    fs.writeFileSync(ytCookieFile, trimmed, 'utf8');
    return ytCookieFile;
  }
  const cleaned = trimmed.replace(/^cookie:\s*/i, '');
  const lines = ['# Netscape HTTP Cookie File'];
  const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 365;
  for (const part of cleaned.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (!k) continue;
    const secure = /^(__Secure-|__Host-|SAPISID|HSID|SSID|APISID|SID)/i.test(k) ? 'TRUE' : 'FALSE';
    lines.push(`.youtube.com\tTRUE\t/\t${secure}\t${exp}\t${k}\t${v}`);
  }
  if (lines.length === 1) {
    lines.push(`.youtube.com\tTRUE\t/\tTRUE\t${exp}\tSAPISID\t${cleaned}`);
  }
  fs.writeFileSync(ytCookieFile, lines.join('\n') + '\n', 'utf8');
  return ytCookieFile;
}

function execYtDlp(args, useCookies = false, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const bin = findYtDlp();
    const fullArgs = ['--no-warnings', ...args];
    if (useCookies && state.ytToken && state.ytToken.trim()) {
      try {
        const cf = writeCookieFile(state.ytToken);
        if (cf) fullArgs.push('--cookies', cf);
      } catch {}
    }
    execFile(bin, fullArgs, { timeout: timeoutMs, maxBuffer: 12 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || err.message || 'yt-dlp error').toString().trim();
        return reject(new Error(err.code === 'ENOENT' ? 'yt-dlp not found' : msg));
      }
      resolve(stdout.toString());
    });
  });
}

async function runYtDlpSmart(args, timeoutMs = 45000) {
  try {
    return await execYtDlp(args, false, timeoutMs);
  } catch (e1) {
    if (state.ytToken && state.ytToken.trim()) {
      try {
        return await execYtDlp(args, true, timeoutMs);
      } catch {}
    }
    throw e1;
  }
}

function checkYtDlp() {
  return new Promise(resolve => {
    const bin = findYtDlp();
    execFile(bin, ['--version'], { timeout: 8000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve({ ok: false, path: bin, version: '' });
      resolve({ ok: true, path: bin, version: stdout.toString().trim() });
    });
  });
}

function downloadFile(url, dest, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('Too many redirects'));
    https.get(url, { headers: { 'User-Agent': 'Playwey-V2' } }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        return resolve(downloadFile(res.headers.location, dest, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode}`)); }
      const tmp = dest + '.tmp';
      const file = fs.createWriteStream(tmp);
      res.pipe(file);
      file.on('finish', () => file.close(() => fs.rename(tmp, dest, err => (err ? reject(err) : resolve(dest)))));
      file.on('error', err => { try { fs.unlinkSync(tmp); } catch {} reject(err); });
    }).on('error', reject);
  });
}

async function resolveYtStream(videoId) {
  const cached = ytStreamCache.get(videoId);
  if (cached && cached.expires > Date.now()) return cached;
  const target = /^https?:\/\//i.test(videoId) ? videoId : `https://www.youtube.com/watch?v=${videoId}`;
  const out = await runYtDlpSmart([
    '-f', 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
    '-j', '--no-playlist', target
  ]);
  const info = JSON.parse(out.trim().split('\n')[0]);
  const url = info.url;
  if (!url) throw new Error('No playable stream URL');
  const ext = (info.ext || 'm4a').toLowerCase();
  const mime = TYPES['.' + ext] || 'audio/mp4';
  const entry = {
    url, mime,
    expires: Date.now() + 1000 * 60 * 60 * 3,
    headers: info.http_headers || {}
  };
  ytStreamCache.set(videoId, entry);
  return entry;
}

async function proxyYtAudio(videoId, request) {
  try {
    const info = await resolveYtStream(videoId);
    const reqHeaders = {
      'User-Agent': info.headers['User-Agent'] || 'Mozilla/5.0',
      'Referer': info.headers['Referer'] || 'https://www.youtube.com/'
    };
    const range = request.headers.get('range');
    if (range) reqHeaders['Range'] = range;
    let upstream = await fetch(info.url, { headers: reqHeaders });
    if (upstream.status === 403 || upstream.status === 410) {
      ytStreamCache.delete(videoId);
      const fresh = await resolveYtStream(videoId);
      upstream = await fetch(fresh.url, { headers: reqHeaders });
    }
    const headers = new Headers();
    headers.set('Content-Type', upstream.headers.get('content-type') || info.mime);
    headers.set('Accept-Ranges', 'bytes');
    const cl = upstream.headers.get('content-length');
    const cr = upstream.headers.get('content-range');
    if (cl) headers.set('Content-Length', cl);
    if (cr) headers.set('Content-Range', cr);
    return new Response(upstream.body, { status: upstream.status, headers });
  } catch (e) {
    console.error('YT proxy error:', e);
    return new Response(String(e.message || e), { status: 502 });
  }
}

async function serve(file, request) {
  let stat;
  try { stat = await fsp.stat(file); } catch { return new Response('Not found', { status: 404 }); }
  const headers = { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Accept-Ranges': 'bytes' };
  let start = 0, end = stat.size - 1, status = 200;
  const m = /bytes=(\d*)-(\d*)/.exec(request.headers.get('range') || '');
  if (m && (m[1] || m[2])) {
    if (m[1]) { start = +m[1]; if (m[2]) end = Math.min(+m[2], end); } else start = Math.max(0, stat.size - +m[2]);
    if (start > end) return new Response('', { status: 416, headers: { 'Content-Range': `bytes */${stat.size}` } });
    status = 206;
    headers['Content-Range'] = `bytes ${start}-${end}/${stat.size}`;
  }
  headers['Content-Length'] = String(Math.max(0, end - start + 1));
  let handle, pos = start;
  const close = async () => { const h = handle; handle = null; await h?.close().catch(() => {}); };
  const body = new ReadableStream({
    async start() { handle = await fsp.open(file, 'r'); },
    async pull(c) {
      const buf = Buffer.alloc(Math.min(262144, end - pos + 1));
      const { bytesRead } = buf.length && handle ? await handle.read(buf, 0, buf.length, pos) : { bytesRead: 0 };
      if (!bytesRead) { await close(); return c.close(); }
      pos += bytesRead;
      c.enqueue(new Uint8Array(buf.buffer, buf.byteOffset, bytesRead));
    },
    cancel: close
  });
  return new Response(body, { status, headers });
}

function handle(request) {
  const url = new URL(request.url);
  const parts = decodeURIComponent(url.pathname).split('/');
  const kind = parts[1], name = parts.slice(2).join('/');
  if (kind === 'media') return paths.has(name) ? serve(paths.get(name), request) : new Response('Not found', { status: 404 });
  if (kind === 'cover') return serve(path.join(coverDir, path.basename(name || '')), request);
  if (kind === 'yt') return proxyYtAudio(name, request);
  const rel = decodeURIComponent(url.pathname).slice(1);
  const ui = path.join(__dirname, 'ui'), file = path.join(ui, rel || 'index.html');
  return file.startsWith(ui + path.sep) ? serve(file, request) : new Response('Not found', { status: 404 });
}

const icon = n => nativeImage.createFromPath(path.join(__dirname, 'ui', n + '.png'));
function thumbar(playing) {
  isPlaying = !!playing;
  if (process.platform === 'win32' && win && !win.isDestroyed()) {
    const send = c => () => win.webContents.send('command', c);
    win.setThumbarButtons([
      { tooltip: 'Previous', icon: icon('tb-prev'), click: send('prev') },
      { tooltip: playing ? 'Pause' : 'Play', icon: icon(playing ? 'tb-pause' : 'tb-play'), click: send('toggle') },
      { tooltip: 'Next', icon: icon('tb-next'), click: send('next') }
    ]);
  }
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: isPlaying ? 'Pause' : 'Play Quickly', click: () => win?.webContents.send('command', 'toggle') },
    { type: 'separator' },
    { label: 'Open Full App', click: () => hideMiniAndRestore() },
    { label: 'Open Mini Player', click: () => showMini() },
    { type: 'separator' },
    { label: 'Close', click: () => { isQuitting = true; app.quit(); } }
  ]);
  tray.setContextMenu(menu);
}

function setupTrayAndJumpList() {
  if (process.platform === 'win32') {
    const exe = process.execPath;
    const ico = path.join(__dirname, 'ui', 'icon.png');
    try {
      app.setUserTasks([
        { program: exe, arguments: '--cmd=toggle', iconPath: exe, iconIndex: 0, title: 'Play / Pause Quickly', description: 'Toggle playback in PlayWave' },
        { program: exe, arguments: '--cmd=open', iconPath: exe, iconIndex: 0, title: 'Open Full App', description: 'Show the full PlayWave window' },
        { program: exe, arguments: '--cmd=mini', iconPath: exe, iconIndex: 0, title: 'Open Mini Player', description: 'Show the floating mini player' }
      ]);
    } catch {}
    try {
      const trayImg = nativeImage.createFromPath(ico).resize({ width: 16, height: 16 });
      tray = new Tray(trayImg);
      tray.setToolTip(`PlayWave ${APP_VERSION_LABEL}`);
      tray.on('click', () => hideMiniAndRestore());
      tray.on('double-click', () => hideMiniAndRestore());
      updateTrayMenu();
    } catch {}
  }
}

const accent = () => { try { return systemPreferences.getAccentColor().slice(0, 6); } catch { return ''; } };
const login = () => app.getLoginItemSettings({ args: ['--startup'] }).openAtLogin;

function createMiniWindow() {
  if (miniWin && !miniWin.isDestroyed()) return miniWin;
  const disp = screen.getPrimaryDisplay().workArea;
  const w = 412, h = 92;
  const defX = disp.x + disp.width - w - 18;
  const defY = disp.y + 18;
  const pos = state.miniBounds ? { x: state.miniBounds.x, y: state.miniBounds.y } : { x: defX, y: defY };

  miniWin = new BrowserWindow({
    width: w, height: h, x: pos.x, y: pos.y,
    frame: false, transparent: true, resizable: false,
    alwaysOnTop: true, skipTaskbar: true, show: false,
    hasShadow: false, backgroundColor: '#00000000', title: 'Playwey Mini',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  miniWin.setAlwaysOnTop(true, 'floating');
  miniWin.on('moved', () => {
    if (!miniWin || miniWin.isDestroyed()) return;
    const [x, y] = miniWin.getPosition();
    state.miniBounds = { x, y };
    saveState();
  });
  miniWin.on('closed', () => { miniWin = null; });
  miniWin.webContents.on('did-finish-load', () => {
    if (miniWin && !miniWin.isDestroyed()) miniWin.webContents.send('mini-state', lastMiniState);
  });
  miniWin.loadURL('app://playwave/mini.html');
  return miniWin;
}

function showMini() {
  const m = createMiniWindow();
  m.show();
  if (m.webContents && !m.webContents.isLoading()) {
    m.webContents.send('mini-state', lastMiniState);
  }
  if (win && !win.isDestroyed()) win.hide();
}
function hideMiniAndRestore() {
  if (miniWin && !miniWin.isDestroyed()) miniWin.hide();
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
}

function createWindow() {
  const dark = nativeTheme.shouldUseDarkColors;
  win = new BrowserWindow({
    width: 1120, height: 760, ...(state.bounds || {}), minWidth: 400, minHeight: 620, show: false, title: `PlayWave ${APP_VERSION_LABEL}`,
    icon: path.join(__dirname, 'ui', 'icon.png'), backgroundColor: dark ? '#141019' : '#f8f5ff',
    titleBarStyle: 'hidden', titleBarOverlay: { color: dark ? '#141019' : '#f8f5ff', symbolColor: dark ? '#ffffff' : '#000000', height: 44 },
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false }
  });
  win.removeMenu();
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.once('ready-to-show', () => {
    win.show();
    if (process.argv.includes('--startup') && state.startMinimised) win.minimize();
    thumbar(false);
  });
  win.on('close', e => {
    state.bounds = win.getNormalBounds();
    saveState();
    if (!isQuitting && state.floatOnClose) {
      e.preventDefault();
      showMini();
    }
  });
  win.on('closed', () => { win = null; });
  win.loadURL('app://playwave/index.html');
}

function ipc() {
  const rescan = async () => { watch(); return scan(); };
  ipcMain.handle('scan', () => scan());
  ipcMain.handle('add-folder', async () => {
    const r = await dialog.showOpenDialog(win, { title: 'Add a music folder', properties: ['openDirectory'] });
    if (r.canceled) return null;
    state.folders = [...new Set([...state.folders, r.filePaths[0]])];
    state.hidden = state.hidden.filter(f => !f.startsWith(r.filePaths[0] + path.sep));
    return rescan();
  });
  const addPaths = async list => {
    for (const p of list) {
      let s;
      try { s = await fsp.stat(p); } catch { continue; }
      if (s.isDirectory()) state.folders = [...new Set([...state.folders, p])];
      else if (AUDIO.test(p)) { state.files = [...new Set([...state.files, p])]; state.hidden = state.hidden.filter(f => f !== p); }
    }
    return rescan();
  };
  ipcMain.handle('add-files', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Add music', properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Audio', extensions: ['mp3', 'm4a', 'm4b', 'mp4', 'aac', 'flac', 'wav', 'ogg', 'opus', 'webm'] }]
    });
    return r.canceled ? null : addPaths(r.filePaths);
  });
  ipcMain.handle('drop', (_e, list) => addPaths(list.filter(p => typeof p === 'string' && p)));
  ipcMain.handle('remove-folder', (_e, f) => { state.folders = state.folders.filter(x => x !== f); return rescan(); });
  ipcMain.handle('use-music', (_e, v) => { state.useMusic = !!v; return rescan(); });
  ipcMain.handle('hide', (_e, id) => {
    const p = paths.get(id);
    if (p) { state.hidden.push(p); state.files = state.files.filter(f => f !== p); saveState(); }
    return scan();
  });
  ipcMain.handle('restore', () => { state.hidden = []; return scan(); });
  ipcMain.handle('reveal', (_e, id) => { if (paths.has(id)) shell.showItemInFolder(paths.get(id)); });
  ipcMain.handle('system', () => ({
    startup: login(),
    startMinimised: state.startMinimised,
    floatOnClose: state.floatOnClose,
    accent: accent(),
    version: APP_VERSION_LABEL
  }));
  ipcMain.handle('startup', (_e, v) => { app.setLoginItemSettings({ openAtLogin: !!v, args: ['--startup'] }); return login(); });
  ipcMain.handle('start-minimised', (_e, v) => { state.startMinimised = !!v; saveState(); });
  ipcMain.handle('float-on-close', (_e, v) => { state.floatOnClose = !!v; saveState(); });
  ipcMain.handle('theme', (_e, v) => { if (['system', 'light', 'dark'].includes(v)) nativeTheme.themeSource = v; });
  ipcMain.handle('titlebar', (_e, c) => { try { win?.setTitleBarOverlay({ color: c.color, symbolColor: c.symbol, height: 44 }); win?.setBackgroundColor(c.color); } catch {} });
  ipcMain.handle('playing', (_e, v) => thumbar(!!v));
  ipcMain.handle('open-url', (_e, url) => {
    if (typeof url === 'string' && /^https:\/\//i.test(url)) shell.openExternal(url);
  });

  ipcMain.handle('mini-open', () => showMini());
  ipcMain.handle('mini-restore', () => hideMiniAndRestore());
  ipcMain.handle('mini-quit', () => { isQuitting = true; app.quit(); });
  ipcMain.handle('mini-get-state', () => lastMiniState);
  ipcMain.handle('mini-sync', (_e, data) => {
    lastMiniState = { ...lastMiniState, ...data };
    if (miniWin && !miniWin.isDestroyed()) miniWin.webContents.send('mini-state', lastMiniState);
  });
  ipcMain.handle('mini-cmd', (_e, cmd) => {
    if (cmd === 'restore') return hideMiniAndRestore();
    if (cmd === 'quit') { isQuitting = true; return app.quit(); }
    win?.webContents.send('command', cmd);
  });

  ipcMain.handle('yt-get-config', async () => ({
    token: state.ytToken || '',
    ytDlpPath: state.ytDlpPath || '',
    musicDir: app.getPath('music'),
    status: await checkYtDlp()
  }));
  ipcMain.handle('yt-save-token', (_e, token) => {
    state.ytToken = String(token || '').trim();
    saveState();
    ytStreamCache.clear();
    try { writeCookieFile(state.ytToken); } catch {}
    return { ok: true, hasToken: !!state.ytToken };
  });
  ipcMain.handle('yt-pick-cookie-file', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Select YouTube cookies.txt',
      properties: ['openFile'],
      filters: [{ name: 'Cookies', extensions: ['txt'] }, { name: 'All files', extensions: ['*'] }]
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const text = await fsp.readFile(r.filePaths[0], 'utf8');
    state.ytToken = text.trim();
    saveState();
    try { writeCookieFile(state.ytToken); } catch {}
    return { token: state.ytToken };
  });
  ipcMain.handle('yt-pick-bin', async () => {
    const r = await dialog.showOpenDialog(win, {
      title: 'Locate yt-dlp executable',
      properties: ['openFile'],
      filters: [{ name: 'Executable', extensions: ['exe', '*'] }]
    });
    if (r.canceled || !r.filePaths[0]) return null;
    state.ytDlpPath = r.filePaths[0];
    saveState();
    return checkYtDlp();
  });
  ipcMain.handle('yt-install-bin', async () => {
    fs.mkdirSync(binDir, { recursive: true });
    const dest = path.join(binDir, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');
    const url = process.platform === 'win32'
      ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
      : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';
    await downloadFile(url, dest);
    state.ytDlpPath = dest;
    saveState();
    return checkYtDlp();
  });
  ipcMain.handle('yt-search', async (_e, query) => {
    const q = String(query || '').trim();
    if (!q) return { kind: 'search', title: '', items: [] };
    const isUrl = /^https?:\/\//i.test(q);
    const isPlaylist = isUrl && /[?&]list=|\/playlist\b/i.test(q);
    const args = isPlaylist
      ? ['--flat-playlist', '--dump-single-json', '--yes-playlist', q]
      : isUrl
        ? ['--flat-playlist', '--dump-single-json', '--no-playlist', q]
        : ['--flat-playlist', '--dump-json', `ytsearch15:${q}`];
    const out = await runYtDlpSmart(args, 45000);
    const items = [];
    let playlistTitle = '';
    for (const line of out.split('\n')) {
      const s = line.trim();
      if (!s) continue;
      try {
        const d = JSON.parse(s);
        if (isPlaylist && d.title && !playlistTitle) playlistTitle = d.title;
        const list = Array.isArray(d.entries) ? d.entries : [d];
        for (const e of list) {
          if (!e || !e.id) continue;
          const thumb = (e.thumbnails && e.thumbnails.length)
            ? e.thumbnails[e.thumbnails.length - 1].url
            : (e.thumbnail || `https://i.ytimg.com/vi/${e.id}/hqdefault.jpg`);
          items.push({
            id: e.id,
            title: e.title || 'Unknown title',
            artist: e.uploader || e.channel || e.artist || 'YouTube',
            album: playlistTitle || 'YouTube Music',
            duration: Number(e.duration) || 0,
            thumb,
            url: e.url && /^https?:\/\//i.test(e.url) ? e.url : `https://www.youtube.com/watch?v=${e.id}`
          });
        }
      } catch {}
    }
    return { kind: isPlaylist ? 'playlist' : 'search', title: playlistTitle, items };
  });
  ipcMain.handle('yt-download', async (_e, item) => {
    if (!item || !item.id) throw new Error('Invalid YouTube track');
    const musicDir = app.getPath('music');
    fs.mkdirSync(musicDir, { recursive: true });
    const bin = findYtDlp();
    const target = item.url || `https://www.youtube.com/watch?v=${item.id}`;
    const safeTitle = String(item.title || item.id).replace(/[<>:"/\\|?*\x00-\x1F]/g, '').trim().slice(0, 120) || item.id;
    const safeArtist = String(item.artist || '').replace(/[<>:"/\\|?*\x00-\x1F]/g, '').trim().slice(0, 60);
    const outTpl = path.join(musicDir, `${safeArtist ? safeArtist + ' - ' : ''}${safeTitle}.%(ext)s`);

    const runDownload = useCookies => new Promise((resolve, reject) => {
      const args = [
        '--no-warnings', '--newline', '--no-playlist',
        '-f', 'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
        '-o', outTpl,
        target
      ];
      if (useCookies && state.ytToken && state.ytToken.trim()) {
        try { const cf = writeCookieFile(state.ytToken); if (cf) args.push('--cookies', cf); } catch {}
      }
      const p = spawn(bin, args, { windowsHide: true });
      let errBuf = '';
      p.stdout.on('data', chunk => {
        const line = chunk.toString();
        const m = /(\d+(?:\.\d+)?)%/.exec(line);
        if (m) win?.webContents.send('yt-progress', { id: item.id, percent: parseFloat(m[1]), title: item.title });
      });
      p.stderr.on('data', d => { errBuf += d.toString(); });
      p.on('error', err => reject(new Error(err.code === 'ENOENT' ? 'yt-dlp not found' : err.message)));
      p.on('close', code => code === 0 ? resolve() : reject(new Error(errBuf.trim() || `yt-dlp exited ${code}`)));
    });

    try {
      await runDownload(false);
    } catch (e1) {
      if (state.ytToken && state.ytToken.trim()) await runDownload(true);
      else throw e1;
    }

    const baseName = `${safeArtist ? safeArtist + ' - ' : ''}${safeTitle}`;
    const thumbCandidates = [
      `https://i.ytimg.com/vi/${item.id}/maxresdefault.jpg`,
      item.thumb,
      `https://i.ytimg.com/vi/${item.id}/hqdefault.jpg`
    ].filter(Boolean);
    const sidecarPath = path.join(musicDir, baseName + '.jpg');
    for (const tUrl of thumbCandidates) {
      try {
        await downloadFile(tUrl, sidecarPath);
        if (fs.existsSync(sidecarPath) && fs.statSync(sidecarPath).size > 2000) {

          const data = await fsp.readFile(sidecarPath);
          const coverName = sha(data) + '.jpg';
          await fsp.writeFile(path.join(coverDir, coverName), data, { flag: 'wx' }).catch(() => {});
          break;
        }
      } catch {}
    }

    const libData = await scan();
    win?.webContents.send('library', libData);
    return { ok: true, musicDir, library: libData };
  });
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--cmd=toggle')) { win?.webContents.send('command', 'toggle'); return; }
    if (argv.includes('--cmd=mini')) { showMini(); return; }
    hideMiniAndRestore();
  });
  app.whenReady().then(() => {
    app.setAppUserModelId('com.mrday7s1204.playwave');
    stateFile = path.join(app.getPath('userData'), 'library.json');
    coverDir = path.join(app.getPath('userData'), 'covers');
    binDir = path.join(app.getPath('userData'), 'bin');
    ytCookieFile = path.join(app.getPath('userData'), 'yt-cookies.txt');
    fs.mkdirSync(coverDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    state = loadState();
    protocol.handle('app', handle);
    ipc();
    createWindow();
    setupTrayAndJumpList();
    watch();
    systemPreferences.on?.('accent-color-changed', () => win?.webContents.send('accent', accent()));
  });
  app.on('window-all-closed', () => {
    if (isQuitting || !state.floatOnClose) app.quit();
  });
}

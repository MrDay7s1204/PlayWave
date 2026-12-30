#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use lofty::file::{AudioFile, TaggedFileExt};
use lofty::probe::Probe;
use lofty::tag::Accessor;
use notify::{Event, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha1::{Digest, Sha1};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder};
use tiny_http::{Header, Response, Server, StatusCode};
use walkdir::WalkDir;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

const APP_VERSION: &str = "2.0.4";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
struct CachedTrack {
    title: String,
    artist: String,
    album: String,
    track: u32,
    duration: f64,
    cover: String,
    mtime: u64,
    size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
struct AppStateData {
    #[serde(rename = "useMusic")]
    use_music: bool,
    folders: Vec<String>,
    files: Vec<String>,
    hidden: Vec<String>,
    cache: HashMap<String, CachedTrack>,
    #[serde(rename = "startMinimised")]
    start_minimised: bool,
    #[serde(rename = "floatOnClose")]
    float_on_close: bool,
    #[serde(rename = "ytDlpPath")]
    yt_dlp_path: String,
    #[serde(rename = "miniPos")]
    mini_pos: Option<(i32, i32)>,
}

impl Default for AppStateData {
    fn default() -> Self {
        Self {
            use_music: true,
            folders: vec![],
            files: vec![],
            hidden: vec![],
            cache: HashMap::new(),
            start_minimised: false,
            float_on_close: true,
            yt_dlp_path: String::new(),
            mini_pos: None,
        }
    }
}

#[derive(Clone)]
struct YtStreamEntry {
    url: String,
    mime: String,
    user_agent: String,
    referer: String,
    expires: Instant,
}

struct RuntimeState {
    data: AppStateData,
    paths: HashMap<String, PathBuf>,
    yt_cache: HashMap<String, YtStreamEntry>,
    last_mini: Value,
    is_quitting: bool,
    is_playing: bool,
}

struct Shared {
    inner: Mutex<RuntimeState>,
    state_file: PathBuf,
    cover_dir: PathBuf,
    bin_dir: PathBuf,
    music_dir: PathBuf,
    media_port: AtomicU16,
    http: reqwest::blocking::Client,
}

fn sha_short(bytes: &[u8]) -> String {
    let mut h = Sha1::new();
    h.update(bytes);
    let out = h.finalize();
    hex::encode(&out[..8])
}

fn is_audio(path: &Path) -> bool {
    matches!(
        path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()).as_deref(),
        Some("mp3" | "m4a" | "m4b" | "mp4" | "aac" | "flac" | "wav" | "ogg" | "opus" | "webm")
    )
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("mp3") => "audio/mpeg",
        Some("m4a" | "m4b" | "mp4") => "audio/mp4",
        Some("aac") => "audio/aac",
        Some("flac") => "audio/flac",
        Some("wav") => "audio/wav",
        Some("ogg" | "opus") => "audio/ogg",
        Some("webm") => "audio/webm",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        _ => "application/octet-stream",
    }
}

fn load_state(path: &Path) -> AppStateData {
    fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

fn save_state(shared: &Shared) {
    if let Ok(guard) = shared.inner.lock() {
        if let Ok(json_str) = serde_json::to_string(&guard.data) {
            let tmp = shared.state_file.with_extension("tmp");
            if fs::write(&tmp, json_str).is_ok() {
                let _ = fs::rename(&tmp, &shared.state_file);
            }
        }
    }
}

fn read_tags(file: &Path, cover_dir: &Path, mtime: u64, size: u64) -> CachedTrack {
    let stem = file.file_stem().and_then(|s| s.to_str()).unwrap_or("Unknown");
    let parts: Vec<&str> = stem.split(" - ").collect();
    let mut t = CachedTrack {
        title: if parts.len() > 1 { parts[1..].join(" - ") } else { stem.to_string() },
        artist: if parts.len() > 1 { parts[0].to_string() } else { "Unknown artist".to_string() },
        album: file.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()).unwrap_or("").to_string(),
        track: 0,
        duration: 0.0,
        cover: String::new(),
        mtime,
        size,
    };

    if let Ok(tagged) = Probe::open(file).and_then(|p| p.read()) {
        t.duration = tagged.properties().duration().as_secs_f64();
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(v) = tag.title() {
                if !v.is_empty() { t.title = v.to_string(); }
            }
            if let Some(v) = tag.artist() {
                if !v.is_empty() { t.artist = v.to_string(); }
            }
            if let Some(v) = tag.album() {
                if !v.is_empty() { t.album = v.to_string(); }
            }
            t.track = tag.track().unwrap_or(0);
            if let Some(pic) = tag.pictures().first() {
                let data = pic.data();
                let ext = if pic.mime_type().map(|m| m.as_str().contains("png")).unwrap_or(false) { "png" } else { "jpg" };
                let cname = format!("{}.{}", sha_short(data), ext);
                let out = cover_dir.join(&cname);
                if !out.exists() {
                    let _ = fs::write(&out, data);
                }
                t.cover = cname;
            }
        }
    }

    if t.cover.is_empty() {
        if let Some(parent) = file.parent() {
            for ext in ["jpg", "jpeg", "png", "webp"] {
                let sidecar = parent.join(format!("{}.{}", stem, ext));
                if sidecar.exists() {
                    if let Ok(data) = fs::read(&sidecar) {
                        let out_ext = if ext == "jpeg" { "jpg" } else { ext };
                        let cname = format!("{}.{}", sha_short(&data), out_ext);
                        let out = cover_dir.join(&cname);
                        if !out.exists() {
                            let _ = fs::write(&out, &data);
                        }
                        t.cover = cname;
                        break;
                    }
                }
            }
        }
    }
    t
}

fn do_scan(shared: &Shared) -> Value {
    let (roots, extra_files, hidden, old_cache) = {
        let g = shared.inner.lock().unwrap();
        let mut r = Vec::new();
        if g.data.use_music {
            r.push(shared.music_dir.clone());
        }
        for f in &g.data.folders {
            r.push(PathBuf::from(f));
        }
        (
            r,
            g.data.files.clone(),
            g.data.hidden.iter().cloned().collect::<HashSet<_>>(),
            g.data.cache.clone(),
        )
    };

    let mut found: HashSet<PathBuf> = HashSet::new();
    for root in &roots {
        if !root.exists() { continue; }
        for entry in WalkDir::new(root).max_depth(12).into_iter().filter_map(|e| e.ok()) {
            let p = entry.path();
            if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                if name.starts_with('.') || name.starts_with('$') { continue; }
            }
            if p.is_file() && is_audio(p) {
                found.insert(p.to_path_buf());
            }
        }
    }
    for f in extra_files {
        let p = PathBuf::from(f);
        if p.exists() {
            found.insert(p);
        }
    }

    let mut new_cache: HashMap<String, CachedTrack> = HashMap::new();
    let mut new_paths: HashMap<String, PathBuf> = HashMap::new();
    let mut tracks: Vec<Value> = Vec::new();

    for file in found {
        let meta = match fs::metadata(&file) { Ok(m) => m, Err(_) => continue };
        let mtime = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or(0);
        let size = meta.len();
        let key = file.to_string_lossy().to_string();
        let t = match old_cache.get(&key) {
            Some(c) if c.mtime == mtime && c.size == size => c.clone(),
            _ => read_tags(&file, &shared.cover_dir, mtime, size),
        };
        new_cache.insert(key.clone(), t.clone());
        if hidden.contains(&key) { continue; }
        let id = sha_short(key.as_bytes());
        new_paths.insert(id.clone(), file);
        tracks.push(json!({
            "id": id,
            "title": t.title,
            "artist": t.artist,
            "album": t.album,
            "track": t.track,
            "duration": t.duration,
            "cover": t.cover,
            "added": t.mtime
        }));
    }

    let (folders, use_music, hidden_len) = {
        let mut g = shared.inner.lock().unwrap();
        g.data.cache = new_cache;
        g.paths = new_paths;
        (g.data.folders.clone(), g.data.use_music, g.data.hidden.len())
    };
    save_state(shared);

    json!({
        "tracks": tracks,
        "folders": folders,
        "music": shared.music_dir.to_string_lossy().to_string(),
        "useMusic": use_music,
        "hidden": hidden_len
    })
}

fn hidden_cmd(bin: &str) -> Command {
    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);
    cmd
}

fn find_ytdlp(shared: &Shared) -> String {
    let custom = shared.inner.lock().unwrap().data.yt_dlp_path.clone();
    let bin_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
    let candidates = [
        PathBuf::from(&custom),
        shared.bin_dir.join(bin_name),
    ];
    for c in candidates {
        if !c.as_os_str().is_empty() && c.exists() {
            return c.to_string_lossy().to_string();
        }
    }
    bin_name.to_string()
}

fn check_ytdlp(shared: &Shared) -> Value {
    let bin = find_ytdlp(shared);
    match hidden_cmd(&bin).arg("--version").output() {
        Ok(out) if out.status.success() => json!({
            "ok": true,
            "path": bin,
            "version": String::from_utf8_lossy(&out.stdout).trim()
        }),
        _ => json!({ "ok": false, "path": bin, "version": "" }),
    }
}

fn resolve_yt_stream(shared: &Shared, video_id: &str) -> Result<YtStreamEntry, String> {
    {
        let g = shared.inner.lock().unwrap();
        if let Some(cached) = g.yt_cache.get(video_id) {
            if cached.expires > Instant::now() {
                return Ok(cached.clone());
            }
        }
    }
    let bin = find_ytdlp(shared);
    let target = if video_id.starts_with("http://") || video_id.starts_with("https://") {
        video_id.to_string()
    } else {
        format!("https://www.youtube.com/watch?v={}", video_id)
    };
    let out = hidden_cmd(&bin)
        .args(["--no-warnings", "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best", "-j", "--no-playlist", &target])
        .output()
        .map_err(|e| format!("yt-dlp error: {}", e))?;
    if !out.status.success() {
        return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
    }
    let first = String::from_utf8_lossy(&out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .to_string();
    let info: Value = serde_json::from_str(&first).map_err(|e| e.to_string())?;
    let url = info.get("url").and_then(|v| v.as_str()).ok_or("No stream URL")?.to_string();
    let ext = info.get("ext").and_then(|v| v.as_str()).unwrap_or("m4a");
    let mime = match ext {
        "webm" => "audio/webm",
        "mp3" => "audio/mpeg",
        "ogg" | "opus" => "audio/ogg",
        _ => "audio/mp4",
    }.to_string();
    let ua = info.pointer("/http_headers/User-Agent").and_then(|v| v.as_str()).unwrap_or("Mozilla/5.0").to_string();
    let ref_url = info.pointer("/http_headers/Referer").and_then(|v| v.as_str()).unwrap_or("https://www.youtube.com/").to_string();

    let entry = YtStreamEntry {
        url,
        mime,
        user_agent: ua,
        referer: ref_url,
        expires: Instant::now() + Duration::from_secs(3 * 3600),
    };
    shared.inner.lock().unwrap().yt_cache.insert(video_id.to_string(), entry.clone());
    Ok(entry)
}

fn cors_headers() -> Vec<Header> {
    vec![
        Header::from_bytes(&b"Access-Control-Allow-Origin"[..], &b"*"[..]).unwrap(),
        Header::from_bytes(&b"Access-Control-Allow-Headers"[..], &b"Range"[..]).unwrap(),
        Header::from_bytes(&b"Accept-Ranges"[..], &b"bytes"[..]).unwrap(),
    ]
}

fn serve_file_range(req: tiny_http::Request, path: &Path) {
    let mut file = match File::open(path) {
        Ok(f) => f,
        Err(_) => {
            let _ = req.respond(Response::from_string("Not found").with_status_code(404));
            return;
        }
    };
    let size = match file.metadata() { Ok(m) => m.len(), Err(_) => 0 };
    let range_hdr = req.headers().iter()
        .find(|h| h.field.equiv("Range"))
        .map(|h| h.value.as_str().to_string());

    let mut start: u64 = 0;
    let mut end: u64 = size.saturating_sub(1);
    let mut status: u16 = 200;

    if let Some(r) = range_hdr {
        if let Some(spec) = r.strip_prefix("bytes=") {
            let parts: Vec<&str> = spec.split('-').collect();
            if parts.len() == 2 {
                if !parts[0].is_empty() {
                    start = parts[0].parse().unwrap_or(0);
                    if !parts[1].is_empty() {
                        end = parts[1].parse().unwrap_or(end).min(end);
                    }
                    status = 206;
                } else if !parts[1].is_empty() {
                    let suffix: u64 = parts[1].parse().unwrap_or(0);
                    start = size.saturating_sub(suffix);
                    status = 206;
                }
            }
        }
    }

    if start > end && size > 0 {
        let mut resp = Response::empty(416);
        resp.add_header(Header::from_bytes(&b"Content-Range"[..], format!("bytes */{}", size).as_bytes()).unwrap());
        let _ = req.respond(resp);
        return;
    }

    let len = if size == 0 { 0 } else { end - start + 1 };
    let _ = file.seek(SeekFrom::Start(start));
    let reader = file.take(len);

    let mut headers = cors_headers();
    headers.push(Header::from_bytes(&b"Content-Type"[..], mime_for(path).as_bytes()).unwrap());
    headers.push(Header::from_bytes(&b"Content-Length"[..], len.to_string().as_bytes()).unwrap());
    if status == 206 {
        headers.push(Header::from_bytes(&b"Content-Range"[..], format!("bytes {}-{}/{}", start, end, size).as_bytes()).unwrap());
    }
    let mut resp = Response::new(StatusCode(status), headers, reader, Some(len as usize), None);
    resp.add_header(Header::from_bytes(&b"Cache-Control"[..], &b"no-cache"[..]).unwrap());
    let _ = req.respond(resp);
}

fn serve_yt_proxy(req: tiny_http::Request, shared: &Shared, video_id: &str) {
    let range_hdr = req.headers().iter()
        .find(|h| h.field.equiv("Range"))
        .map(|h| h.value.as_str().to_string());

    let mut entry = match resolve_yt_stream(shared, video_id) {
        Ok(e) => e,
        Err(e) => {
            let _ = req.respond(Response::from_string(e).with_status_code(502));
            return;
        }
    };

    let fetch_once = |en: &YtStreamEntry| {
        let mut rb = shared.http.get(&en.url)
            .header("User-Agent", &en.user_agent)
            .header("Referer", &en.referer);
        if let Some(ref rg) = range_hdr {
            rb = rb.header("Range", rg);
        }
        rb.send()
    };

    let mut up = match fetch_once(&entry) {
        Ok(r) => r,
        Err(e) => {
            let _ = req.respond(Response::from_string(e.to_string()).with_status_code(502));
            return;
        }
    };

    if matches!(up.status().as_u16(), 403 | 410) {
        shared.inner.lock().unwrap().yt_cache.remove(video_id);
        if let Ok(fresh) = resolve_yt_stream(shared, video_id) {
            entry = fresh;
            if let Ok(r2) = fetch_once(&entry) {
                up = r2;
            }
        }
    }

    let status = up.status().as_u16();
    let mut headers = cors_headers();
    let ct = up.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or(&entry.mime).to_string();
    headers.push(Header::from_bytes(&b"Content-Type"[..], ct.as_bytes()).unwrap());
    let cl = up.headers().get("content-length").and_then(|v| v.to_str().ok()).and_then(|s| s.parse::<usize>().ok());
    if let Some(len) = cl {
        headers.push(Header::from_bytes(&b"Content-Length"[..], len.to_string().as_bytes()).unwrap());
    }
    if let Some(cr) = up.headers().get("content-range").and_then(|v| v.to_str().ok()) {
        headers.push(Header::from_bytes(&b"Content-Range"[..], cr.as_bytes()).unwrap());
    }
    let resp = Response::new(StatusCode(status), headers, up, cl, None);
    let _ = req.respond(resp);
}

fn start_media_server(shared: Arc<Shared>) -> u16 {
    let server = Server::http("127.0.0.1:0").expect("media server bind failed");
    let port = server.server_addr().to_ip().unwrap().port();
    std::thread::spawn(move || {
        for req in server.incoming_requests() {
            let shared = Arc::clone(&shared);
            std::thread::spawn(move || {
                let raw = req.url().split('?').next().unwrap_or("/");
                let decoded = raw.replace("%20", " ");
                if let Some(id) = decoded.strip_prefix("/media/") {
                    let p = shared.inner.lock().unwrap().paths.get(id).cloned();
                    if let Some(path) = p {
                        serve_file_range(req, &path);
                    } else {
                        let _ = req.respond(Response::from_string("Not found").with_status_code(404));
                    }
                } else if let Some(name) = decoded.strip_prefix("/cover/") {
                    let safe = Path::new(name).file_name().unwrap_or_default();
                    serve_file_range(req, &shared.cover_dir.join(safe));
                } else if let Some(vid) = decoded.strip_prefix("/yt/") {
                    serve_yt_proxy(req, &shared, vid);
                } else {
                    let _ = req.respond(Response::from_string("OK").with_status_code(200));
                }
            });
        }
    });
    port
}

#[cfg(target_os = "windows")]
fn get_windows_accent() -> String {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok(key) = hkcu.open_subkey("Software\\Microsoft\\Windows\\DWM") {
        if let Ok(abgr) = key.get_value::<u32, _>("AccentColor") {
            let r = abgr & 0xFF;
            let g = (abgr >> 8) & 0xFF;
            let b = (abgr >> 16) & 0xFF;
            return format!("{:02x}{:02x}{:02x}", r, g, b);
        }
    }
    String::new()
}

#[cfg(not(target_os = "windows"))]
fn get_windows_accent() -> String { String::new() }

#[cfg(target_os = "windows")]
fn get_startup() -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    hkcu.open_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run")
        .and_then(|k| k.get_value::<String, _>("PlayWave"))
        .is_ok()
}

#[cfg(not(target_os = "windows"))]
fn get_startup() -> bool { false }

#[cfg(target_os = "windows")]
fn set_startup(on: bool) -> bool {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    let hkcu = RegKey::predef(HKEY_CURRENT_USER);
    if let Ok((key, _)) = hkcu.create_subkey("Software\\Microsoft\\Windows\\CurrentVersion\\Run") {
        if on {
            if let Ok(exe) = std::env::current_exe() {
                let _ = key.set_value("PlayWave", &format!("\"{}\" --startup", exe.display()));
            }
        } else {
            let _ = key.delete_value("PlayWave");
        }
    }
    get_startup()
}

#[cfg(not(target_os = "windows"))]
fn set_startup(_on: bool) -> bool { false }

fn show_mini(app: &AppHandle, shared: &Shared) {
    let last_state = shared.inner.lock().unwrap().last_mini.clone();
    let saved_pos = shared.inner.lock().unwrap().data.mini_pos;

    if let Some(m) = app.get_webview_window("mini") {
        let _ = m.show();
        let _ = m.set_focus();
        let _ = m.emit("mini-state", last_state);
    } else {
        let mut builder = WebviewWindowBuilder::new(app, "mini", WebviewUrl::App("mini.html".into()))
            .title("PlayWave Mini")
            .inner_size(420.0, 94.0)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false);

        if let Some((x, y)) = saved_pos {
            builder = builder.position(x as f64, y as f64);
        }

        if let Ok(m) = builder.build() {
            if saved_pos.is_none() {
                if let Ok(Some(mon)) = m.primary_monitor() {
                    let s = mon.size();
                    let p = mon.position();
                    let x = p.x + s.width as i32 - 438;
                    let y = p.y + 18;
                    let _ = m.set_position(PhysicalPosition::new(x, y));
                }
            }
            let _ = m.show();
            let _ = m.emit("mini-state", last_state);
        }
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.hide();
    }
}

fn restore_main(app: &AppHandle) {
    if let Some(m) = app.get_webview_window("mini") {
        let _ = m.hide();
    }
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
}

fn download_url(client: &reqwest::blocking::Client, url: &str, dest: &Path) -> Result<(), String> {
    let mut resp = client.get(url).header("User-Agent", "PlayWave-2.0.4").send().map_err(|e| e.to_string())?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let tmp = dest.with_extension("tmp");
    let mut f = File::create(&tmp).map_err(|e| e.to_string())?;
    std::io::copy(&mut resp, &mut f).map_err(|e| e.to_string())?;
    drop(f);
    fs::rename(&tmp, dest).map_err(|e| e.to_string())
}

#[tauri::command]
async fn api_call(app: AppHandle, shared: tauri::State<'_, Arc<Shared>>, name: String, arg: Option<Value>) -> Result<Value, String> {
    let shared = Arc::clone(&shared);
    tauri::async_runtime::spawn_blocking(move || handle_api(&app, &shared, &name, arg.unwrap_or(Value::Null)))
        .await
        .map_err(|e| e.to_string())?
}

fn handle_api(app: &AppHandle, shared: &Shared, name: &str, arg: Value) -> Result<Value, String> {
    match name {
        "media-base" => Ok(json!(format!("http://127.0.0.1:{}", shared.media_port.load(Ordering::Relaxed)))),
        "scan" => Ok(do_scan(shared)),
        "add-folder" => {
            if let Some(folder) = rfd::FileDialog::new().set_title("Add a music folder").pick_folder() {
                let s = folder.to_string_lossy().to_string();
                let mut g = shared.inner.lock().unwrap();
                if !g.data.folders.contains(&s) { g.data.folders.push(s.clone()); }
                let prefix = format!("{}{}", s, std::path::MAIN_SEPARATOR);
                g.data.hidden.retain(|h| !h.starts_with(&prefix));
                drop(g);
                return Ok(do_scan(shared));
            }
            Ok(Value::Null)
        }
        "add-files" => {
            if let Some(files) = rfd::FileDialog::new()
                .set_title("Add music")
                .add_filter("Audio", &["mp3", "m4a", "m4b", "mp4", "aac", "flac", "wav", "ogg", "opus", "webm"])
                .pick_files()
            {
                let mut g = shared.inner.lock().unwrap();
                for f in files {
                    let s = f.to_string_lossy().to_string();
                    if !g.data.files.contains(&s) { g.data.files.push(s.clone()); }
                    g.data.hidden.retain(|h| h != &s);
                }
                drop(g);
                return Ok(do_scan(shared));
            }
            Ok(Value::Null)
        }
        "drop" => {
            if let Some(arr) = arg.as_array() {
                let mut g = shared.inner.lock().unwrap();
                for v in arr {
                    if let Some(s) = v.as_str() {
                        let p = Path::new(s);
                        if p.is_dir() {
                            if !g.data.folders.contains(&s.to_string()) { g.data.folders.push(s.to_string()); }
                        } else if p.is_file() && is_audio(p) {
                            if !g.data.files.contains(&s.to_string()) { g.data.files.push(s.to_string()); }
                            g.data.hidden.retain(|h| h != s);
                        }
                    }
                }
                drop(g);
                return Ok(do_scan(shared));
            }
            Ok(Value::Null)
        }
        "remove-folder" => {
            if let Some(f) = arg.as_str() {
                shared.inner.lock().unwrap().data.folders.retain(|x| x != f);
            }
            Ok(do_scan(shared))
        }
        "use-music" => {
            shared.inner.lock().unwrap().data.use_music = arg.as_bool().unwrap_or(true);
            Ok(do_scan(shared))
        }
        "hide" => {
            if let Some(id) = arg.as_str() {
                let mut g = shared.inner.lock().unwrap();
                if let Some(p) = g.paths.get(id).cloned() {
                    let s = p.to_string_lossy().to_string();
                    if !g.data.hidden.contains(&s) { g.data.hidden.push(s.clone()); }
                    g.data.files.retain(|x| x != &s);
                }
            }
            save_state(shared);
            Ok(do_scan(shared))
        }
        "restore" => {
            shared.inner.lock().unwrap().data.hidden.clear();
            Ok(do_scan(shared))
        }
        "reveal" => {
            if let Some(id) = arg.as_str() {
                if let Some(p) = shared.inner.lock().unwrap().paths.get(id).cloned() {
                    #[cfg(target_os = "windows")]
                    {
                        let _ = Command::new("explorer").arg(format!("/select,{}", p.display())).spawn();
                    }
                    #[cfg(not(target_os = "windows"))]
                    {
                        if let Some(dir) = p.parent() { let _ = open::that(dir); }
                    }
                }
            }
            Ok(Value::Null)
        }
        "system" => {
            let g = shared.inner.lock().unwrap();
            Ok(json!({
                "startup": get_startup(),
                "startMinimised": g.data.start_minimised,
                "floatOnClose": g.data.float_on_close,
                "accent": get_windows_accent(),
                "version": APP_VERSION
            }))
        }
        "startup" => Ok(json!(set_startup(arg.as_bool().unwrap_or(false)))),
        "start-minimised" => {
            shared.inner.lock().unwrap().data.start_minimised = arg.as_bool().unwrap_or(false);
            save_state(shared);
            Ok(Value::Null)
        }
        "float-on-close" => {
            shared.inner.lock().unwrap().data.float_on_close = arg.as_bool().unwrap_or(true);
            save_state(shared);
            Ok(Value::Null)
        }
        "theme" | "titlebar" => Ok(Value::Null),
        "playing" => {
            shared.inner.lock().unwrap().is_playing = arg.as_bool().unwrap_or(false);
            Ok(Value::Null)
        }
        "open-url" => {
            if let Some(u) = arg.as_str() {
                if u.starts_with("https://") {
                    let _ = open::that(u);
                }
            }
            Ok(Value::Null)
        }
        "win-min" => {
            if let Some(w) = app.get_webview_window("main") { let _ = w.minimize(); }
            Ok(Value::Null)
        }
        "win-max" => {
            if let Some(w) = app.get_webview_window("main") {
                if w.is_maximized().unwrap_or(false) { let _ = w.unmaximize(); } else { let _ = w.maximize(); }
            }
            Ok(Value::Null)
        }
        "win-close" => {
            let float = shared.inner.lock().unwrap().data.float_on_close;
            if float {
                show_mini(app, shared);
            } else {
                shared.inner.lock().unwrap().is_quitting = true;
                app.exit(0);
            }
            Ok(Value::Null)
        }
        "mini-open" => { show_mini(app, shared); Ok(Value::Null) }
        "mini-restore" => { restore_main(app); Ok(Value::Null) }
        "mini-quit" => {
            shared.inner.lock().unwrap().is_quitting = true;
            app.exit(0);
            Ok(Value::Null)
        }
        "mini-get-state" => Ok(shared.inner.lock().unwrap().last_mini.clone()),
        "mini-sync" => {
            if let Value::Object(map) = arg {
                let updated = {
                    let mut g = shared.inner.lock().unwrap();
                    if let Value::Object(ref mut cur) = g.last_mini {
                        for (k, v) in map { cur.insert(k, v); }
                    }
                    g.last_mini.clone()
                };
                let _ = app.emit_to("mini", "mini-state", updated);
            }
            Ok(Value::Null)
        }
        "mini-cmd" => {
            match arg.as_str().unwrap_or("") {
                "restore" => restore_main(app),
                "quit" => {
                    shared.inner.lock().unwrap().is_quitting = true;
                    app.exit(0);
                }
                other => { let _ = app.emit_to("main", "command", other); }
            }
            Ok(Value::Null)
        }
        "yt-get-config" => Ok(json!({
            "musicDir": shared.music_dir.to_string_lossy().to_string(),
            "status": check_ytdlp(shared)
        })),
        "yt-pick-bin" => {
            if let Some(f) = rfd::FileDialog::new()
                .set_title("Locate yt-dlp executable")
                .add_filter("Executable", &["exe"])
                .pick_file()
            {
                shared.inner.lock().unwrap().data.yt_dlp_path = f.to_string_lossy().to_string();
                save_state(shared);
                return Ok(check_ytdlp(shared));
            }
            Ok(Value::Null)
        }
        "yt-install-bin" => {
            let _ = fs::create_dir_all(&shared.bin_dir);
            let bin_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
            let dest = shared.bin_dir.join(bin_name);
            let url = if cfg!(windows) {
                "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
            } else {
                "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
            };
            download_url(&shared.http, url, &dest)?;
            shared.inner.lock().unwrap().data.yt_dlp_path = dest.to_string_lossy().to_string();
            save_state(shared);
            Ok(check_ytdlp(shared))
        }
        "yt-search" => {
            let q = arg.as_str().unwrap_or("").trim().to_string();
            if q.is_empty() {
                return Ok(json!({ "kind": "search", "title": "", "items": [] }));
            }
            let is_url = q.starts_with("http://") || q.starts_with("https://");
            let is_playlist = is_url && (q.contains("list=") || q.contains("/playlist"));
            let bin = find_ytdlp(shared);
            let mut cmd = hidden_cmd(&bin);
            cmd.arg("--no-warnings");
            if is_playlist {
                cmd.args(["--flat-playlist", "--dump-single-json", "--yes-playlist", &q]);
            } else if is_url {
                cmd.args(["--flat-playlist", "--dump-single-json", "--no-playlist", &q]);
            } else {
                cmd.args(["--flat-playlist", "--dump-json", &format!("ytsearch15:{}", q)]);
            }
            let out = cmd.output().map_err(|_| "yt-dlp not found. Install it in Settings → YouTube.".to_string())?;
            if !out.status.success() {
                return Err(String::from_utf8_lossy(&out.stderr).trim().to_string());
            }
            let mut items: Vec<Value> = Vec::new();
            let mut playlist_title = String::new();
            for line in String::from_utf8_lossy(&out.stdout).lines() {
                let s = line.trim();
                if s.is_empty() { continue; }
                if let Ok(d) = serde_json::from_str::<Value>(s) {
                    if is_playlist && playlist_title.is_empty() {
                        if let Some(pt) = d.get("title").and_then(|v| v.as_str()) {
                            playlist_title = pt.to_string();
                        }
                    }
                    let entries: Vec<Value> = d.get("entries")
                        .and_then(|v| v.as_array())
                        .cloned()
                        .unwrap_or_else(|| vec![d]);
                    for e in entries {
                        let id = match e.get("id").and_then(|v| v.as_str()) { Some(i) => i, None => continue };
                        let thumb = e.get("thumbnails")
                            .and_then(|v| v.as_array())
                            .and_then(|a| a.last())
                            .and_then(|t| t.get("url"))
                            .and_then(|v| v.as_str())
                            .or_else(|| e.get("thumbnail").and_then(|v| v.as_str()))
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", id));
                        let url = e.get("url").and_then(|v| v.as_str())
                            .filter(|u| u.starts_with("http"))
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("https://www.youtube.com/watch?v={}", id));
                        items.push(json!({
                            "id": id,
                            "title": e.get("title").and_then(|v| v.as_str()).unwrap_or("Unknown title"),
                            "artist": e.get("uploader").or_else(|| e.get("channel")).or_else(|| e.get("artist")).and_then(|v| v.as_str()).unwrap_or("YouTube"),
                            "album": if playlist_title.is_empty() { "YouTube Music" } else { &playlist_title },
                            "duration": e.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0),
                            "thumb": thumb,
                            "url": url
                        }));
                    }
                }
            }
            Ok(json!({
                "kind": if is_playlist { "playlist" } else { "search" },
                "title": playlist_title,
                "items": items
            }))
        }
        "yt-download" => {
            let id = arg.get("id").and_then(|v| v.as_str()).ok_or("Invalid track")?.to_string();
            let title = arg.get("title").and_then(|v| v.as_str()).unwrap_or(&id).to_string();
            let artist = arg.get("artist").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let thumb = arg.get("thumb").and_then(|v| v.as_str()).unwrap_or("").to_string();
            let url = arg.get("url").and_then(|v| v.as_str()).map(|s| s.to_string())
                .unwrap_or_else(|| format!("https://www.youtube.com/watch?v={}", id));

            let sanitize = |s: &str, max: usize| -> String {
                s.chars()
                    .filter(|c| !matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') && (*c as u32) >= 32)
                    .take(max)
                    .collect::<String>()
                    .trim()
                    .to_string()
            };
            let safe_title = sanitize(&title, 120);
            let safe_artist = sanitize(&artist, 60);
            let base = if safe_artist.is_empty() {
                if safe_title.is_empty() { id.clone() } else { safe_title }
            } else {
                format!("{} - {}", safe_artist, safe_title)
            };
            let _ = fs::create_dir_all(&shared.music_dir);
            let out_tpl = shared.music_dir.join(format!("{}.%(ext)s", base));
            let bin = find_ytdlp(shared);

            let mut child = hidden_cmd(&bin)
                .args([
                    "--no-warnings", "--newline", "--no-playlist",
                    "-f", "bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best",
                    "-o", &out_tpl.to_string_lossy(),
                    &url
                ])
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|_| "yt-dlp not found. Install it in Settings → YouTube.".to_string())?;

            if let Some(stdout) = child.stdout.take() {
                for line in BufReader::new(stdout).lines().flatten() {
                    if let Some(idx) = line.find('%') {
                        let start = line[..idx].rfind(|c: char| !c.is_ascii_digit() && c != '.').map(|i| i + 1).unwrap_or(0);
                        if let Ok(pct) = line[start..idx].trim().parse::<f64>() {
                            let _ = app.emit_to("main", "yt-progress", json!({ "id": id, "percent": pct, "title": title }));
                        }
                    }
                }
            }
            let status = child.wait().map_err(|e| e.to_string())?;
            if !status.success() {
                return Err("yt-dlp download failed".to_string());
            }

            let sidecar = shared.music_dir.join(format!("{}.jpg", base));
            for c_url in [
                format!("https://i.ytimg.com/vi/{}/maxresdefault.jpg", id),
                thumb,
                format!("https://i.ytimg.com/vi/{}/hqdefault.jpg", id),
            ] {
                if c_url.is_empty() { continue; }
                if download_url(&shared.http, &c_url, &sidecar).is_ok() {
                    if fs::metadata(&sidecar).map(|m| m.len() > 2000).unwrap_or(false) {
                        break;
                    }
                }
            }

            let lib = do_scan(shared);
            let _ = app.emit_to("main", "library", lib.clone());
            Ok(json!({ "ok": true, "musicDir": shared.music_dir.to_string_lossy(), "library": lib }))
        }
        _ => Ok(Value::Null),
    }
}

fn main() {
    let data_dir = dirs::data_dir().unwrap_or_else(|| PathBuf::from(".")).join("PlayWave");
    let music_dir = dirs::audio_dir().unwrap_or_else(|| dirs::home_dir().unwrap_or_else(|| PathBuf::from(".")).join("Music"));
    let cover_dir = data_dir.join("covers");
    let bin_dir = data_dir.join("bin");
    let state_file = data_dir.join("library.json");
    let _ = fs::create_dir_all(&cover_dir);
    let _ = fs::create_dir_all(&bin_dir);

    let state_data = load_state(&state_file);
    let http = reqwest::blocking::Client::builder()
        .timeout(Duration::from_secs(60))
        .build()
        .expect("http client");

    let shared = Arc::new(Shared {
        inner: Mutex::new(RuntimeState {
            data: state_data,
            paths: HashMap::new(),
            yt_cache: HashMap::new(),
            last_mini: json!({
                "title": "Nothing playing",
                "artist": "",
                "cover": "",
                "playing": false,
                "progress": 0.0,
                "hue": "295",
                "mono": false,
                "theme": "system"
            }),
            is_quitting: false,
            is_playing: false,
        }),
        state_file,
        cover_dir,
        bin_dir,
        music_dir: music_dir.clone(),
        media_port: AtomicU16::new(0),
        http,
    });

    let port = start_media_server(Arc::clone(&shared));
    shared.media_port.store(port, Ordering::Relaxed);

    let shared_setup = Arc::clone(&shared);
    let shared_close = Arc::clone(&shared);

    tauri::Builder::default()
        .manage(shared)
        .invoke_handler(tauri::generate_handler![api_call])
        .setup(move |app| {
            let handle = app.handle().clone();
            let s_tray = Arc::clone(&shared_setup);
            let s_watch = Arc::clone(&shared_setup);

            let i_toggle = MenuItem::with_id(app, "toggle", "Play Quickly", true, None::<&str>)?;
            let i_sep1 = PredefinedMenuItem::separator(app)?;
            let i_open = MenuItem::with_id(app, "open", "Open Full App", true, None::<&str>)?;
            let i_mini = MenuItem::with_id(app, "mini", "Open Mini Player", true, None::<&str>)?;
            let i_sep2 = PredefinedMenuItem::separator(app)?;
            let i_quit = MenuItem::with_id(app, "quit", "Close", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&i_toggle, &i_sep1, &i_open, &i_mini, &i_sep2, &i_quit])?;

            let mut tray_builder = TrayIconBuilder::new()
                .menu(&menu)
                .tooltip("PlayWave 2.0.4")
                .on_menu_event(move |app_h, event| {
                    match event.id().as_ref() {
                        "toggle" => { let _ = app_h.emit_to("main", "command", "toggle"); }
                        "open" => restore_main(app_h),
                        "mini" => show_mini(app_h, &s_tray),
                        "quit" => {
                            s_tray.inner.lock().unwrap().is_quitting = true;
                            app_h.exit(0);
                        }
                        _ => {}
                    }
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev {
                        restore_main(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon() {
                tray_builder = tray_builder.icon(icon.clone());
            }
            let _ = tray_builder.build(app)?;

            std::thread::spawn(move || {
                let last_scan = Arc::new(Mutex::new(Instant::now()));
                let handle_w = handle.clone();
                let s_w = Arc::clone(&s_watch);
                let ls = Arc::clone(&last_scan);
                let mut watcher = notify::recommended_watcher(move |res: notify::Result<Event>| {
                    if res.is_ok() {
                        let mut prev = ls.lock().unwrap();
                        if prev.elapsed() > Duration::from_secs(3) {
                            *prev = Instant::now();
                            drop(prev);
                            let lib = do_scan(&s_w);
                            let _ = handle_w.emit_to("main", "library", lib);
                        }
                    }
                }).ok();
                if let Some(ref mut w) = watcher {
                    if music_dir.exists() {
                        let _ = w.watch(&music_dir, RecursiveMode::Recursive);
                    }
                }
                loop { std::thread::sleep(Duration::from_secs(3600)); }
            });

            Ok(())
        })
        .on_window_event(move |window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "main" {
                    let g = shared_close.inner.lock().unwrap();
                    let should_float = g.data.float_on_close && !g.is_quitting;
                    drop(g);
                    if should_float {
                        api.prevent_close();
                        show_mini(window.app_handle(), &shared_close);
                    }
                }
            } else if let tauri::WindowEvent::Moved(pos) = event {
                if window.label() == "mini" {
                    shared_close.inner.lock().unwrap().data.mini_pos = Some((pos.x, pos.y));
                    save_state(&shared_close);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error running PlayWave");
}

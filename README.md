# PlayWave

A fast, lightweight Material 3 Expressive music player for Windows built with **Rust** and **Tauri v2** (WebView2). It ships as a single **~14 MB** native executable with a visual 10-band equaliser, a draggable floating mini player, system tray controls, and YouTube streaming/offline downloads via `yt-dlp`.

Created and maintained by **[MrDay7s1204](https://github.com/MrDay7s1204)**.

---

## Architecture

- **Rust Backend (`src-tauri/src/main.rs`)**: Native library scanning & tag/cover extraction (`lofty`), live file watching (`notify`), local byte-range audio server (`tiny_http`), YouTube audio range proxy (`reqwest`), `yt-dlp` integration, system tray, floating mini player window, and Windows accent/startup integration.
- **UI Layer (`ui/`)**: Crisp HTML, CSS, and JavaScript using the Expressive UI design system, Roboto Flex, and Material Symbols Rounded, rendered via Windows' built-in WebView2.

## Features

- **Tabbed Settings** — General, Appearance, and YouTube organized in a full-window view
- **Visual 10-Band Equaliser** — Interactive dot-matrix frequency map in its own slide-out panel with presets and optional fine sliders
- **Floating Mini Player** — Always-on-top, draggable pill with cover art, progress bar, and quick controls
- **System Tray Controls** — Right-click to play/pause, open the full app, pop out the mini player, or close
- **YouTube Support (`yt-dlp`)** — Search songs, open playlists by URL, like tracks into Favourites, and save songs offline with cover artwork
- **Theme & Motion** — Matches your Windows theme and accent colour, with custom hue and smooth Rainbow Mode

---

## Permissions & Privacy

PlayWave only asks for what it needs to play and manage your music. It collects **no telemetry or analytics**.

| Permission / Access | Purpose |
| :--- | :--- |
| **Local File System (Read)** | Scans and streams audio files from your Windows Music folder and any folders you manually add. Removing a song hides it inside PlayWave only — files are never deleted. |
| **Local File System (Write)** | Saves app settings, cached artwork, optional `yt-dlp` binary, and offline YouTube downloads into your Music folder when requested. |
| **Network Access (HTTPS)** | Used only when searching/streaming/downloading from YouTube via `yt-dlp`, fetching thumbnails, downloading `yt-dlp`, or opening external links. |
| **Windows System Preferences** | Reads your Windows accent colour for theming and optionally adds a startup registry entry if you enable **Start with Windows**. |
| **System Tray** | Shows the tray icon for quick playback and window controls. |
| **Audio Output (Web Audio API)** | Routes local and streamed audio through the built-in 10-band equaliser and optional fade ramp. |

Local data is stored inside `%APPDATA%\PlayWave`.

---

## Install

### Linux (one command)

```bash
curl -fsSL https://raw.githubusercontent.com/MrDay7s1204/PlayWave/main/install.sh | bash
```

Installs the latest `.deb` (on Debian/Ubuntu) or `.AppImage` with desktop menu integration automatically. Uses PlayWave's built-in Material 3 Expressive colour palette (no Linux desktop colour override).

### Windows

Download the latest standalone `PlayWave.exe` or portable `.zip` from the [Releases](https://github.com/MrDay7s1204/PlayWave/releases) page.

## Build from Source

Requires Rust (`stable-x86_64-pc-windows-msvc`) and Windows WebView2:

```bash
cd src-tauri
cargo build --release
```

The standalone executable is written to `src-tauri/target/release/playwave.exe`.

---

## Releases

Download the latest standalone `.exe` or portable `.zip` from the [Releases](https://github.com/MrDay7s1204/PlayWave/releases) page.

## License

Open source under the [MIT License](LICENSE). You are free to use, modify, and redistribute PlayWave — please include credit to **[MrDay7s1204](https://github.com/MrDay7s1204)**.

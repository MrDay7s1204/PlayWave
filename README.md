# PlayWave

A lightweight Windows music player — essentially a fast, modern web application running inside a minimal Windows desktop wrapper (Electron). It pairs a Material 3 Expressive interface with a visual 10-band equaliser, a draggable floating mini player, system tray and taskbar controls, and YouTube streaming/offline downloads via `yt-dlp`.

Created and maintained by **[MrDay7s1204](https://github.com/MrDay7s1204)**.

---

## Architecture

PlayWave keeps its footprint simple and transparent:

- **UI layer (`ui/`)**: Standard HTML, CSS, and JavaScript using the Expressive UI design system, Roboto Flex, and Material Symbols Rounded.
- **Desktop wrapper (`main.js`, `preload.js`)**: Lightweight Electron shell providing local file streaming with byte-range seeking, Windows taskbar/tray integration, the floating mini player window, and optional `yt-dlp` integration.

## Key Features

- **Material 3 Expressive Design**: Dynamic Windows accent colours, light/dark/system themes, custom hue slider, and a smooth, low-CPU **Rainbow mode**.
- **Visual 10-Band Equaliser**: Interactive dot-matrix frequency map in a dedicated sidepanel with draggable points, presets, preamp gain, and optional fine sliders.
- **Full-Window Settings**: Clean tabbed interface (`General`, `Appearance`, `YouTube`) with smooth transitions.
- **Floating Mini Player**: Closing the main window keeps audio playing and opens a draggable Material 3 pill in the top-right corner with live cover art, progress bar, playback controls, restore button, and quit button.
- **Taskbar & System Tray Controls**: Right-click the tray icon for **Play Quickly / Pause**, **Open Full App**, **Open Mini Player**, or **Close**, plus Windows taskbar jump list actions and thumbnail controls.
- **YouTube via `yt-dlp`**: Search songs, paste video or playlist URLs, like YouTube tracks into Favourites, and save songs offline directly to your Windows Music folder with cover artwork.
- **Right-Click Context Menu**: Quick actions for local tracks, YouTube tracks, and Now Playing.
- **Windows-First Volume**: Volume slider is hidden by default so Windows controls volume (can be enabled in Settings → General).

---

## Permissions & Privacy

PlayWave requests only the permissions required for its features. It includes **no telemetry, no analytics, and no built-in accounts or credentials**.

| Permission / Access | Purpose |
| :--- | :--- |
| **Local File System (Read)** | Scans and streams audio files from your Windows Music folder and any folders you manually add. Files you remove from the library are hidden only inside PlayWave — never deleted from disk. |
| **Local File System (Write)** | Stores app settings, cached album artwork, downloaded `yt-dlp` binary (if you click Download), and saves offline YouTube tracks into your Music folder when requested. |
| **Network Access (HTTPS)** | Used only when you search/stream/download from YouTube via `yt-dlp`, fetch track thumbnails, click the Download `yt-dlp` button, or open an external link. |
| **Windows System Preferences** | Reads your Windows light/dark theme and accent colour to match the interface, and optionally registers a startup entry if you enable **Start with Windows**. |
| **Taskbar & System Tray** | Displays playback thumbnail buttons, taskbar jump list shortcuts, and the system tray icon for quick control while minimised or in mini-player mode. |
| **Audio Output (Web Audio API)** | Routes local and streamed audio through the built-in 10-band equaliser and optional fade-in/fade-out ramp. |

All local data stays inside your Windows user profile (`%APPDATA%\playwave`). External links open in your default browser and navigation inside the app window is blocked.

---

## Running from Source

```bash
npm install
npm start
```

## Building a Windows Installer

```bash
npm run dist
```

Or using NSIS with the included script:

```bash
npx electron-builder --win dir --x64
makensis build/installer.nsi
```

---

## Releases

Prebuilt Windows universal packages are published on the [Releases](https://github.com/MrDay7s1204/PlayWave/releases) page.

## License

Open source under the [MIT License](LICENSE). You are free to use, modify, and redistribute PlayWave — please include credit to **[MrDay7s1204](https://github.com/MrDay7s1204)**.

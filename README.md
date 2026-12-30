# PlayWave 2.0.1 Beta

A smooth, Material 3 Expressive music player for Windows 11 with a visual 10-band equaliser, floating draggable mini player, system tray & taskbar controls, and YouTube playback/offline downloads via `yt-dlp`.

Made by **Vlad** · [github.com/MrDay7s1204](https://github.com/MrDay7s1204)

## Features

- **Material 3 Expressive UI**: Dynamic Windows accent colours, light/dark/system themes, custom hue slider, and lag-free **Rainbow mode**.
- **Visual Equaliser**: Nothing-inspired dot-matrix frequency map inside a dedicated sidepanel with draggable curve points, profiles, preamp, and optional fine sliders.
- **Full-Window Settings**: Clean tabbed settings screen (`General`, `Appearance`, `YouTube`) with smooth transitions.
- **Floating Mini Player**: Closing the app keeps music playing and pops a draggable Material 3 pill in the top-right corner with live cover art, progress, playback controls, restore, and quit buttons.
- **Taskbar & System Tray**: Stays ready in your Windows tray with quick actions (**Play / Pause Quickly**, **Open Full App**, **Open Mini Player**, **Close**), plus Windows taskbar jump list & thumbnail buttons.
- **YouTube via `yt-dlp`**: Search songs, paste video or playlist URLs, like YouTube tracks into your Favourites, and save songs offline directly to your Windows Music folder with cover artwork.
- **Right-Click Context Menu**: Quick actions on local tracks, YouTube tracks, and Now Playing.
- **Windows-First Volume**: Volume slider is hidden by default so Windows controls volume (can be toggled on in Settings → General).

## Project Structure

- `main.js` — Electron main process, library scanning, `yt-dlp` integration, tray & taskbar jump list, floating mini player window
- `preload.js` — Secure IPC bridge
- `ui/index.html`, `ui/app.css`, `ui/app.js` — Main player, library, full-window settings, visual EQ map
- `ui/mini.html`, `ui/mini.js` — Draggable Material 3 floating mini player
- `ui/expressive.css`, `ui/expressive.js` — Expressive UI component system (MIT)
- `ui/fonts/` — Roboto Flex & Material Symbols Rounded
- `build/` — App icon and NSIS installer script

## Run from Source

```bash
npm install
npm start
```

## Build Installer

```bash
npm run dist
```

## License

Open source under the [MIT License](LICENSE). You are free to use, modify, and share PlayWave — please keep credit to **Vlad** ([MrDay7s1204](https://github.com/MrDay7s1204)).

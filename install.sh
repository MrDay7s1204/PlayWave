#!/usr/bin/env bash
set -euo pipefail

REPO="MrDay7s1204/PlayWave"
APP_NAME="PlayWave"
INSTALL_DIR="$HOME/.local/bin"
ICON_DIR="$HOME/.local/share/icons/hicolor/256x256/apps"
DESKTOP_FILE="$HOME/.local/share/applications/playwave.desktop"

echo "Installing $APP_NAME for Linux..."

if command -v apt-get >/dev/null 2>&1; then
  DEB_URL="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
    | grep -oE '"browser_download_url":\s*"[^"]+\.deb"' \
    | head -n1 \
    | cut -d'"' -f4 || true)"
  if [ -n "$DEB_URL" ]; then
    TMP_DEB="$(mktemp --suffix=.deb)"
    curl -fsSL "$DEB_URL" -o "$TMP_DEB"
    sudo apt-get install -y "$TMP_DEB"
    rm -f "$TMP_DEB"
    echo "$APP_NAME installed via .deb! Run: playwave"
    exit 0
  fi
fi

APPIMAGE_URL="$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" \
  | grep -oE '"browser_download_url":\s*"[^"]+\.AppImage"' \
  | head -n1 \
  | cut -d'"' -f4 || true)"

if [ -z "$APPIMAGE_URL" ]; then
  echo "Error: Could not find a Linux release asset in $REPO."
  exit 1
fi

mkdir -p "$INSTALL_DIR" "$ICON_DIR" "$(dirname "$DESKTOP_FILE")"
curl -fsSL "$APPIMAGE_URL" -o "$INSTALL_DIR/playwave"
chmod +x "$INSTALL_DIR/playwave"

curl -fsSL "https://raw.githubusercontent.com/$REPO/main/src-tauri/icons/icon.png" \
  -o "$ICON_DIR/playwave.png" || true

cat > "$DESKTOP_FILE" <<EOF
[Desktop Entry]
Name=PlayWave
Comment=Material 3 Expressive music player
Exec=$INSTALL_DIR/playwave
Icon=playwave
Terminal=false
Type=Application
Categories=AudioVideo;Audio;Player;
EOF

if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$(dirname "$DESKTOP_FILE")" >/dev/null 2>&1 || true
fi

echo "$APP_NAME installed to $INSTALL_DIR/playwave!"
echo "Launch it from your app menu or run: playwave"

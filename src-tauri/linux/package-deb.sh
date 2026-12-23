#!/usr/bin/env bash
# Build the Debian package identity and launcher for the Tauri desktop host.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 022
version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
arch=$(dpkg --print-architecture)
artifact="release/pidesk-desktop_${version}_${arch}.deb"
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
chmod 755 "$root"
app="$root/opt/PiDesk"
tools="$app/lib/PiDesk/tools"
mkdir -p release "$root/DEBIAN" "$tools"

# No daemon or Node native bindings are shipped with the desktop host.
install -Dm755 "${CARGO_TARGET_DIR:-src-tauri/target}/release/pidesk-tauri" "$app/bin/pidesk-desktop"
install -m755 src-tauri/linux/pidesk-desktop "$app/"
install -m644 dist/tauri/tools/config.cjs src-tauri/linux/idle.cjs "$tools/"
install -Dm644 LICENSE "$root/usr/share/doc/pidesk-desktop/copyright"
install -Dm644 src-tauri/linux/pidesk-desktop.desktop "$root/usr/share/applications/pidesk-desktop.desktop"
for icon in build/icons/*x*.png; do
    size=$(basename "$icon" .png)
    install -Dm644 "$icon" "$root/usr/share/icons/hicolor/$size/apps/pidesk-desktop.png"
done

# Node can be supplied by nvm, so a hard nodejs dependency would require a
# second runtime even when the user's existing pi installation already has it.
cat > "$root/DEBIAN/control" <<EOF
Package: pidesk-desktop
Version: $version
Section: devel
Priority: optional
Architecture: $arch
Maintainer: PiDesk contributors <lhz3791@gmail.com>
Installed-Size: $(du -sk "$root" | cut -f1)
Depends: libwebkit2gtk-4.1-0, libgtk-3-0t64 | libgtk-3-0, xdg-utils, libnotify-bin, xclip
Recommends: nodejs (>= 22.12), xdg-desktop-portal, xdg-desktop-portal-backend
Description: PiDesk - Tauri desktop client for the pi coding agent
 Requires Node.js 22.12 or newer on PATH or in nvm. Install a CLI in PiDesk with npm or use an existing one.
EOF
cat > "$root/DEBIAN/postinst" <<'EOF'
#!/bin/sh
set -e
if [ "$1" = configure ]; then
    update-alternatives --install /usr/bin/pidesk-desktop pidesk-desktop /opt/PiDesk/pidesk-desktop 100
fi
EOF
cat > "$root/DEBIAN/postrm" <<'EOF'
#!/bin/sh
set -e
if [ "$1" = remove ]; then
    update-alternatives --remove pidesk-desktop /opt/PiDesk/pidesk-desktop
fi
EOF
chmod 755 "$root/DEBIAN/postinst" "$root/DEBIAN/postrm"
dpkg-deb --root-owner-group -Zxz --build "$root" "$artifact"

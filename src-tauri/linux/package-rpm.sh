#!/usr/bin/env bash
# Build an RPM package with the same /opt/PiDesk layout and launcher as the Debian package.
set -euo pipefail
cd "$(dirname "$0")/../.."
umask 022

if ! command -v rpmbuild >/dev/null 2>&1; then
    echo "rpmbuild is required to build .rpm packages (Ubuntu/Debian: sudo apt install rpm; Fedora/RHEL: sudo dnf install rpm-build)." >&2
    exit 1
fi

version=$(node -p 'require("./src-tauri/tauri.conf.json").version')
rpm_version=${version//-/\~}
arch=$(uname -m)
case "$arch" in
    x86_64|aarch64) lib_suffix='()(64bit)' ;;
    *) lib_suffix='' ;;
esac

artifact="release/pidesk-desktop-${version}-1.${arch}.rpm"
topdir=$(mktemp -d)
trap 'rm -rf "$topdir"' EXIT
mkdir -p release "$topdir"/{BUILD,BUILDROOT,RPMS,SOURCES,SPECS,SRPMS}

stage="$topdir/SOURCES/payload"
app="$stage/opt/PiDesk"
tools="$app/lib/PiDesk/tools"
mkdir -p "$tools" "$stage/usr/bin" "$stage/usr/share/applications" "$stage/usr/share/doc/pidesk-desktop"

install -Dm755 "${CARGO_TARGET_DIR:-src-tauri/target}/release/pidesk-tauri" "$app/bin/pidesk-desktop"
install -m755 src-tauri/linux/pidesk-desktop "$app/"
install -m644 dist/tauri/tools/config.cjs src-tauri/linux/idle.cjs "$tools/"
ln -s /opt/PiDesk/pidesk-desktop "$stage/usr/bin/pidesk-desktop"
install -Dm644 LICENSE "$stage/usr/share/doc/pidesk-desktop/LICENSE"
install -Dm644 src-tauri/linux/pidesk-desktop.desktop "$stage/usr/share/applications/pidesk-desktop.desktop"
for icon in build/icons/*x*.png; do
    size=$(basename "$icon" .png)
    install -Dm644 "$icon" "$stage/usr/share/icons/hicolor/$size/apps/pidesk-desktop.png"
done

cat > "$topdir/SPECS/pidesk-desktop.spec" <<EOF
%global debug_package %{nil}
%global __brp_strip %{nil}
%global __brp_check_rpaths %{nil}

Name:           pidesk-desktop
Version:        ${rpm_version}
Release:        1
Summary:        PiDesk - Tauri desktop client for the pi coding agent
License:        MIT
URL:            https://github.com/lhz3791/PiDesk
AutoReqProv:    no
Requires:       libwebkit2gtk-4.1.so.0${lib_suffix}
Requires:       libgtk-3.so.0${lib_suffix}
Requires:       xdg-utils
Requires:       xclip
Recommends:     libnotify
Recommends:     xdg-desktop-portal

%description
PiDesk is an unofficial Tauri desktop client for the pi coding agent.
Requires Node.js 22.12 or newer on PATH or in nvm. Install a CLI in PiDesk with npm or use an existing one.

%install
cp -a ${stage}/* %{buildroot}/

%files
%defattr(-,root,root,-)
/opt/PiDesk
/usr/bin/pidesk-desktop
/usr/share/applications/pidesk-desktop.desktop
/usr/share/doc/pidesk-desktop/LICENSE
/usr/share/icons/hicolor/*/apps/pidesk-desktop.png
EOF

rpmbuild --quiet --define "_topdir $topdir" --target "$arch" -bb "$topdir/SPECS/pidesk-desktop.spec"
built=$(find "$topdir/RPMS" -name '*.rpm' -type f | head -n 1)
if [[ -z "$built" ]]; then
    echo "rpmbuild did not produce an .rpm file" >&2
    exit 1
fi
install -m644 "$built" "$artifact"
echo "Built $artifact"

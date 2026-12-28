#!/bin/sh
set -eu

script_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
bundle_dir="$script_dir/target/Cargo Chat Rust.app"

cargo build --release --manifest-path "$script_dir/Cargo.toml"
mkdir -p "$bundle_dir/Contents/MacOS"
cp "$script_dir/target/release/cargo-chat-desktop" "$bundle_dir/Contents/MacOS/CargoChat"
chmod 755 "$bundle_dir/Contents/MacOS/CargoChat"

cat > "$bundle_dir/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>com.cargo.chat.rust</string>
  <key>CFBundleName</key>
  <string>Cargo Chat Rust</string>
  <key>CFBundleDisplayName</key>
  <string>Cargo Chat · Rust</string>
  <key>CFBundleExecutable</key>
  <string>CargoChat</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
PLIST

codesign --force --deep --sign - "$bundle_dir"
printf 'Built %s\n' "$bundle_dir"

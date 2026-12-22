#!/usr/bin/env bash
# Regenerates each brand's icon PNGs and favicon from the SVG templates here and the marks in
# ../brand.ts (needs Node, rsvg-convert and ImageMagick).
set -euo pipefail
cd "$(dirname "$0")"

generate() {
  local repository="$1" top="$2" out mark bottom
  out="$(GITHUB_REPOSITORY="$repository" node ../brand.ts assets)"
  mark="$(GITHUB_REPOSITORY="$repository" node ../brand.ts markPath)"
  bottom="$(GITHUB_REPOSITORY="$repository" node ../brand.ts background)"
  mkdir -p "$out"
  render() {
    local template="$1" size="$2"
    sed "s|{{MARK}}|$mark|; s|{{TOP}}|$top|; s|{{BOTTOM}}|$bottom|" "$template" |
      rsvg-convert -w "$size" -h "$size"
  }
  render icon-macos.svg 1024 > "$out/macos-1024.png"
  render icon-full.svg 1024 > "$out/universal-1024.png"
  for size in 16 32 180 192 512; do render icon-full.svg "$size" > "$out/web-$size.png"; done
  magick "$out/web-16.png" "$out/web-32.png" "$out/web-favicon.ico"
  # iOS rejects app icons with an alpha channel; it rounds the corners itself.
  render icon-ios.svg 1024 | magick - -alpha off "$out/ios-1024.png"
  render android-mark.svg 432 > "$out/android-mark.png"
  render android-notification.svg 96 > "$out/android-notification.png"
  # The Nitro client: its SideStore icon and Android launcher foreground (the iOS app icon is the
  # Icon Composer project rebrand.ts rewrites).
  render nitro-icon-ios.svg 1024 | magick - -alpha off "$out/nitro-ios-1024.png"
  render nitro-android-mark.svg 432 > "$out/nitro-android-mark.png"
}

generate DIGIMONDO-GmbH/d8code "#3B82F6"
generate jappyjan/j4code "#14B8A6"

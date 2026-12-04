#!/usr/bin/env bash
# Renders docs/life-os-walkthrough.mp4 from the running app (macOS only).
#   npm run walkthrough            (dev server must be running on APP_URL, default http://localhost:3300)
# Steps: reseed the demo account → record (Chrome + screencast + narration) → encode (AVFoundation) → AAC audio (avconvert).
set -euo pipefail
cd "$(dirname "$0")/../.."
WORK="${WALKTHROUGH_DIR:-.walkthrough}"
OUT="${1:-docs/life-os-walkthrough.mp4}"
mkdir -p "$WORK" "$(dirname "$OUT")"

[[ "$(uname)" == "Darwin" ]] || { echo "The walkthrough renderer needs macOS (say, AVFoundation, avconvert)."; exit 1; }
[[ -d "/Applications/Google Chrome.app" ]] || { echo "Google Chrome is required."; exit 1; }
curl -sf -o /dev/null "${APP_URL:-http://localhost:3300}/login" || { echo "Start the dev server first (npm run dev)."; exit 1; }

echo "▸ Seeding demo account"
node scripts/seed-demo.mjs

echo "▸ Compiling encoder"
if [[ ! -x "$WORK/encode" || scripts/walkthrough/encode.swift -nt "$WORK/encode" ]]; then
  swiftc -O scripts/walkthrough/encode.swift -o "$WORK/encode" 2>&1 | grep -E "error:" || true
fi

echo "▸ Recording (about 4 minutes)"
WALKTHROUGH_DIR="$WORK" node scripts/walkthrough/record.mjs

echo "▸ Encoding"
"$WORK/encode" "$WORK" "$WORK/pcm.mp4"
avconvert --preset PresetHighestQuality --source "$WORK/pcm.mp4" --output "$OUT" --replace >/dev/null 2>&1
echo "✓ Wrote $OUT"

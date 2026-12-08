#!/usr/bin/env bash
# Downloads Inter + JetBrains Mono (OFL, google/fonts repo) into ./fonts. Not committed.
set -euo pipefail
cd "$(dirname "$0")"; mkdir -p fonts
B=https://raw.githubusercontent.com/google/fonts/main/ofl
curl -fsSL --max-time 60 -o fonts/Inter.ttf "$B/inter/Inter%5Bopsz%2Cwght%5D.ttf"
curl -fsSL --max-time 60 -o fonts/JetBrainsMono.ttf "$B/jetbrainsmono/JetBrainsMono%5Bwght%5D.ttf"
ls -l fonts

#!/bin/bash
# Run the widget's browser tests against the widget harness (no FortiSOAR box needed).
#   tests/e2e/run.sh [playwright args, e.g. -g "several collections"]
# HARNESS_DIR: the fortisoar-widget-harness checkout (default: next to this repo).
set -e
HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
HARNESS_DIR="${HARNESS_DIR:-$REPO/../fortisoar-widget-harness}"
SRC="$(mktemp -d)"
trap 'rm -rf "$SRC"' EXIT
mkdir -p "$SRC/playbookControlPanel"
cp -R "$REPO/widget" "$SRC/playbookControlPanel/widget"
# The release tooling rewrites the versioned asset path in view.html; do the same in this throwaway copy.
VER="$(sed -n 's/.*"version": *"\([0-9.]*\)".*/\1/p' "$REPO/widget/info.json" | head -1)"
sed -i.bak -E "s#playbookControlPanel-[0-9.]+/#playbookControlPanel-$VER/#g" "$SRC/playbookControlPanel/widget/view.html"
rm -f "$SRC/playbookControlPanel/widget/view.html.bak"
export E2E_WIDGETS_SRC="$SRC" HARNESS_DIR
cd "$HARNESS_DIR"
exec npx playwright test --config "$HERE/playwright.config.js" "$@"

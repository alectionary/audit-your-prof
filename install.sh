#!/usr/bin/env bash
set -euo pipefail

# Audit Your Prof one-line installer for macOS & Linux
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/alectionary/audit-your-prof/main/install.sh | bash

INSTALL_ROOT="${AUDIT_YOUR_PROF_INSTALL_DIR:-$HOME/AuditYourProf}"
PUBBUG_DIR="$INSTALL_ROOT/pubbug"
APP_DIR="$INSTALL_ROOT/audit-your-prof"

echo ""
echo "=== Audit Your Prof Installer (Local-First · Private · Powered by PubBug) ==="
echo ""

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 22+ is required (free installer at https://nodejs.org)."
  if [[ "$(uname -s)" == "Darwin" ]] && command -v brew >/dev/null 2>&1; then
    echo "Or run: brew install node"
  fi
  exit 1
fi

NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
if [[ "$NODE_MAJOR" -lt 22 ]]; then
  echo "Found Node.js $(node -v), but Node.js 22+ is required. Update at https://nodejs.org."
  exit 1
fi

mkdir -p "$INSTALL_ROOT/labs"

download_repo() {
  local repo_slug="$1"
  local dest="$2"
  local repo_name="${repo_slug##*/}"
  if [[ -d "$dest/.git" ]] && command -v git >/dev/null 2>&1; then
    echo "Updating $repo_slug..."
    git -C "$dest" remote set-url origin "https://github.com/$repo_slug.git" >/dev/null 2>&1 || true
    git -C "$dest" fetch --depth 1 origin main >/dev/null 2>&1 || true
    git -C "$dest" pull --ff-only origin main >/dev/null 2>&1 || true
  elif command -v git >/dev/null 2>&1; then
    echo "Downloading $repo_slug..."
    rm -rf "$dest"
    git clone --depth 1 "https://github.com/$repo_slug.git" "$dest" >/dev/null
  else
    echo "Downloading $repo_slug archive (git not required)..."
    local tmpzip
    tmpzip="$(mktemp -t "${repo_name}.XXXXXX.zip")"
    curl -fsSL "https://github.com/$repo_slug/archive/refs/heads/main.zip" -o "$tmpzip"
    rm -rf "$dest"
    unzip -q "$tmpzip" -d "$INSTALL_ROOT"
    mv "$INSTALL_ROOT/${repo_name}-main" "$dest"
    rm -f "$tmpzip"
  fi
}

download_repo "dnncha/pubbug" "$PUBBUG_DIR"
download_repo "alectionary/audit-your-prof" "$APP_DIR"

if [[ ! -d "$PUBBUG_DIR/node_modules/typescript" ]]; then
  echo "Installing PubBug engine dependencies..."
  npm --prefix "$PUBBUG_DIR" install --no-audit --no-fund >/dev/null
fi

if [[ "$(uname -s)" == "Darwin" ]]; then
  bash "$APP_DIR/desktop/macos/build-mac-app.sh" "$HOME/Applications"
  echo ""
  echo "Done! Next time, just double-click: ~/Applications/Audit Your Prof.app"
  echo "Launching Audit Your Prof now..."
  open "$HOME/Applications/Audit Your Prof.app"
else
  echo ""
  echo "Done! Launching Audit Your Prof locally at http://127.0.0.1:4322 ..."
  node "$APP_DIR/bin/audit-your-prof.mjs" app --port 4322 --open
fi

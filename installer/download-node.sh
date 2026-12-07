#!/bin/bash
set -euo pipefail

# Bundled Node.js runtime version — single source of truth for the installer.
# Policy: latest patch of the current Active LTS line (see ARCHITECTURE.md
# "Node.js support policy"). Bump this on every release; verify.sh in the
# release pipeline warns when this pin falls behind the latest LTS patch.
NODE_VERSION="26.14.0"
NODE_MAJOR="${NODE_VERSION%%.*}"
PLATFORM="${1:-darwin-arm64}"

DIST_DIR="$(cd "$(dirname "$0")" && pwd)/dist"
mkdir -p "$DIST_DIR/runtime"

case "$PLATFORM" in
  darwin-arm64)
    ARCHIVE="node-v${NODE_VERSION}-darwin-arm64.tar.gz"
    ;;
  darwin-x64)
    ARCHIVE="node-v${NODE_VERSION}-darwin-x64.tar.gz"
    ;;
  win-x64)
    ARCHIVE="node-v${NODE_VERSION}-win-x64.zip"
    ;;
  *)
    echo "Unsupported platform: $PLATFORM"
    echo "Usage: $0 [darwin-arm64|darwin-x64|win-x64]"
    exit 1
    ;;
esac

BASE_URL="https://nodejs.org/dist/v${NODE_VERSION}"
URL="${BASE_URL}/${ARCHIVE}"

TMPDIR="$(mktemp -d)"
trap 'rm -rf "$TMPDIR"' EXIT

# --- Staleness check (best-effort; never fails the build) ---
if curl -fsSL "https://nodejs.org/dist/index.json" -o "$TMPDIR/index.json" 2>/dev/null; then
  LATEST_LTS="$(grep -o "\"version\":\"v${NODE_MAJOR}\.[0-9]*\.[0-9]*\"" "$TMPDIR/index.json" | head -1 | sed 's/"version":"v//; s/"//' || true)"
  if [ -n "$LATEST_LTS" ] && [ "$LATEST_LTS" != "$NODE_VERSION" ]; then
    echo "WARNING: bundled Node pin v${NODE_VERSION} is behind the latest v${NODE_MAJOR} LTS patch v${LATEST_LTS}."
    echo "         Bump NODE_VERSION in installer/download-node.sh before releasing."
  fi
fi

echo "Downloading Node.js v${NODE_VERSION} for ${PLATFORM}..."
curl -fsSL "$URL" -o "$TMPDIR/$ARCHIVE"

# --- Integrity verification (mandatory) ---
# The bundled runtime executes with user privileges alongside authenticated
# browser sessions, so an unverified download is a supply-chain hole:
# verify the archive against the official SHASUMS256.txt before shipping it.
echo "Verifying ${ARCHIVE} against official SHASUMS256.txt..."
curl -fsSL "${BASE_URL}/SHASUMS256.txt" -o "$TMPDIR/SHASUMS256.txt"
(
  cd "$TMPDIR"
  grep " ${ARCHIVE}\$" SHASUMS256.txt > "${ARCHIVE}.sha256"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c "${ARCHIVE}.sha256"
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 -c "${ARCHIVE}.sha256"
  else
    echo "ERROR: neither sha256sum nor shasum is available to verify the download." >&2
    exit 1
  fi
)

# --- Signature verification (when GPG + release keys are available) ---
# If the Node.js release public key is already in the local keyring we can
# verify SHASUMS256.txt.asc end-to-end. A missing key only warns (the
# checksum above is still mandatory); a present-but-invalid signature fails.
if command -v gpg >/dev/null 2>&1; then
  if curl -fsSL "${BASE_URL}/SHASUMS256.txt.asc" -o "$TMPDIR/SHASUMS256.txt.asc" 2>/dev/null; then
    # SHASUMS256.txt.asc is a clearsigned document, verified on its own.
    GPG_OUT="$(cd "$TMPDIR" && gpg --verify SHASUMS256.txt.asc 2>&1)" && GPG_STATUS=0 || GPG_STATUS=$?
    if [ "$GPG_STATUS" -eq 0 ]; then
      echo "GPG signature on SHASUMS256.txt verified."
    elif echo "$GPG_OUT" | grep -qi "no public key"; then
      echo "Note: GPG release key not in keyring — skipping signature check (checksum already verified)."
      echo "      To enable it: import the Node.js release keys from https://github.com/nodejs/release-keys"
    else
      echo "ERROR: GPG signature verification failed:" >&2
      echo "$GPG_OUT" >&2
      exit 1
    fi
  fi
fi

if [[ "$PLATFORM" == win-* ]]; then
  unzip -q "$TMPDIR/$ARCHIVE" -d "$TMPDIR"
  cp "$TMPDIR/node-v${NODE_VERSION}-${PLATFORM}/node.exe" "$DIST_DIR/runtime/node.exe"
else
  tar -xzf "$TMPDIR/$ARCHIVE" -C "$TMPDIR"
  cp "$TMPDIR/node-v${NODE_VERSION}-${PLATFORM}/bin/node" "$DIST_DIR/runtime/node"
  chmod +x "$DIST_DIR/runtime/node"
fi

echo "Node.js v${NODE_VERSION} (checksum-verified) extracted to $DIST_DIR/runtime/"
ls -lh "$DIST_DIR/runtime/"

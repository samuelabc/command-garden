#!/bin/bash
# Regression test for installer/scripts/cg symlink resolution.
#
# Builds a fake .app-style bundle in a temp dir, symlinks `cg` from a
# different directory (mimicking /usr/local/bin/cg -> .../Resources/bin/cg),
# and asserts the wrapper finds the bundled runtime through the symlink.
# Before the fix, the wrapper resolved its directory from the symlink's
# location and tried to exec <symlink-dir>/../runtime/node, which does not
# exist.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
# Canonicalize (macOS resolves /var -> /private/var) so path comparisons match
TMP="$(cd "$TMP" && pwd -P)"
trap 'rm -rf "$TMP"' EXIT

# Fake bundle layout: Resources/{bin,runtime,app/cli/dist}
RES="$TMP/commandGarden.app/Contents/Resources"
mkdir -p "$RES/bin" "$RES/runtime" "$RES/app/cli/dist"
cp "$SCRIPT_DIR/cg" "$RES/bin/cg"
chmod +x "$RES/bin/cg"

# Fake runtime + CLI entry that echo their arguments
cat > "$RES/runtime/node" <<'EOF'
#!/bin/bash
echo "fake-node:$1"
EOF
chmod +x "$RES/runtime/node"
cat > "$RES/app/cli/dist/main.js" <<'EOF'
// placeholder
EOF

# Symlink from an unrelated "bin" dir, like /usr/local/bin/cg
mkdir -p "$TMP/usr-local-bin"
ln -s "$RES/bin/cg" "$TMP/usr-local-bin/cg"

fail=0

# 1. Direct invocation
out="$("$RES/bin/cg" --version 2>&1)" || { echo "FAIL: direct invocation errored: $out"; fail=1; }
[ "$out" = "fake-node:$RES/app/cli/dist/main.js" ] || { echo "FAIL: direct invocation: got '$out'"; fail=1; }

# 2. Through the symlink (the reported bug)
out="$("$TMP/usr-local-bin/cg" --version 2>&1)" || { echo "FAIL: symlinked invocation errored: $out"; fail=1; }
[ "$out" = "fake-node:$RES/app/cli/dist/main.js" ] || { echo "FAIL: symlinked invocation: got '$out'"; fail=1; }

# 3. Through a double symlink chain
mkdir -p "$TMP/chain"
ln -s "$TMP/usr-local-bin/cg" "$TMP/chain/cg"
out="$("$TMP/chain/cg" --version 2>&1)" || { echo "FAIL: double-symlink invocation errored: $out"; fail=1; }
[ "$out" = "fake-node:$RES/app/cli/dist/main.js" ] || { echo "FAIL: double-symlink invocation: got '$out'"; fail=1; }

# 4. Missing runtime -> actionable error, non-zero exit
rm "$RES/runtime/node"
if out="$("$TMP/usr-local-bin/cg" --version 2>&1)"; then
  echo "FAIL: missing runtime should exit non-zero"
  fail=1
elif ! echo "$out" | grep -q "bundled Node runtime not found"; then
  echo "FAIL: missing runtime should explain itself, got: $out"
  fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo "=== cg wrapper tests FAILED ==="
  exit 1
fi
echo "=== cg wrapper tests passed ==="

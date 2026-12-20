#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SUPERXD_DIR="${SUPERXD_DIR:-/home/galaxyous/Projects/SelfProjects/SuperXD}"
KEY_FILE="${MANGA_SIGNING_KEY:-$HOME/.local/share/superxd-manga-repo/repo.pem}"
KEY_ID="${MANGA_KEY_ID:-superxd-community}"
BASE_URL="${MANGA_BASE_URL:-}"
MODE="--first"
if [ -f "$REPO_DIR/dist/catalog.json" ] && [ "${MANGA_FIRST:-0}" != "1" ]; then
  MODE="--previous"
fi

if [ ! -f "$KEY_FILE" ]; then
  echo "Missing Ed25519 signing key: $KEY_FILE" >&2
  echo "Generate one with: (umask 077 && openssl genpkey -algorithm ed25519 -out '$KEY_FILE')" >&2
  exit 1
fi

export PUB_HOSTED_URL=https://pub.dev
export SUPERXD_MANGA_NATIVE_CACHE_DIR="${SUPERXD_MANGA_NATIVE_CACHE_DIR:-/home/galaxyous/.gemini/antigravity-cli/brain/19454328-3db8-417c-a68d-f4ee299c4f8d/scratch/m0_native_cache}"

PKG_DIR="$REPO_DIR/build/packages"
rm -rf "$PKG_DIR"
mkdir -p "$PKG_DIR" "$REPO_DIR/dist"

cd "$SUPERXD_DIR"
for src in "$REPO_DIR"/sources/*; do
  [ -d "$src" ] || continue
  name="$(basename "$src")"
  echo "=== Testing & Packing $name ==="
  if [ -f "$src/samples/suite.json" ]; then
    dart run tool/manga_runner.dart "$src"
  fi
  dart run tool/manga_plugin_pack.dart "$src" "$PKG_DIR/$name.sxdmanga"
done

echo "=== Building & Signing Third-Party Catalog ==="
CATALOG_ARGS=(
  tool/manga_catalog.dart
  --third-party
  --key-id "$KEY_ID"
  --input "$REPO_DIR/catalog_config.json"
  --packages "$PKG_DIR"
  --output "$REPO_DIR/dist"
  --signing-key "$KEY_FILE"
)
if [ "$MODE" = "--previous" ]; then
  CATALOG_ARGS+=(--previous "$REPO_DIR/dist/catalog.json")
else
  CATALOG_ARGS+=(--first)
fi
if [ -n "$BASE_URL" ]; then
  CATALOG_ARGS+=(--base-url "$BASE_URL")
fi

OUT="$(dart run "${CATALOG_ARGS[@]}")"
echo "$OUT"

echo "=== Verifying Signed Catalog ==="
VERIFY="$(dart run tool/content_signing.dart check-manga "$REPO_DIR/dist/catalog.json" --third-party)"
echo "$VERIFY"

python3 - "$REPO_DIR" "$BASE_URL" "$VERIFY" <<'PY'
import json, re, sys, urllib.parse
from pathlib import Path

repo = Path(sys.argv[1])
base_override = sys.argv[2]
verify = sys.argv[3]
cfg = json.loads((repo / "catalog_config.json").read_text())
base = (base_override or cfg["baseUrl"]).rstrip("/")
catalog_url = f"{base}/catalog.json"
m = re.search(r"fingerprint=([0-9A-F ]+)", verify)
fp_fmt = m.group(1).strip() if m else ""
fp_raw = fp_fmt.replace(" ", "")
deep_link = f"superxd-manga://add-repo?url={urllib.parse.quote(catalog_url, safe='')}&fingerprint={fp_raw}"

html = f"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{cfg.get('name', 'SuperXD 扩展仓库')}</title>
<style>
  body {{ font-family: system-ui, -apple-system, sans-serif; max-width: 640px; margin: 40px auto; padding: 0 20px; line-height: 1.6; color: #1a1f2c; background: #f6f8fc; }}
  .card {{ background: #fff; border-radius: 18px; padding: 24px; box-shadow: 0 8px 30px rgba(24,42,84,.08); }}
  h1 {{ margin-top: 0; font-size: 22px; }}
  .btn {{ display: inline-block; padding: 12px 22px; background: #2d6cdf; color: #fff; text-decoration: none; border-radius: 999px; font-weight: 600; margin: 12px 0; }}
  code, pre {{ background: #eef2fa; padding: 10px 12px; border-radius: 10px; display: block; overflow-x: auto; font-size: 13px; }}
  .muted {{ color: #5b6577; font-size: 14px; }}
</style>
</head>
<body>
  <div class="card">
    <h1>{cfg.get('name', 'SuperXD 扩展仓库')}</h1>
    <p class="muted">适用于 SuperXD 百宝箱漫画模块（Android / iOS / HarmonyOS 三端通用 `.sxdmanga` 签名扩展）。</p>
    <a class="btn" href="{deep_link}">一键添加到 SuperXD</a>
    <h3>仓库地址（手动粘贴）</h3>
    <code>{catalog_url}</code>
    <h3>Ed25519 公钥指纹（SHA-256，添加时核对）</h3>
    <pre>{fp_fmt}</pre>
  </div>
</body>
</html>
"""
(repo / "dist" / "index.html").write_text(html)
print("Generated:", repo / "dist" / "index.html")
print("Deep link:", deep_link)
PY

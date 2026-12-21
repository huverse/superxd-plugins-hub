#!/usr/bin/env bash
set -euo pipefail

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
if [ "${SYNC_EDU_SNAPSHOT:-0}" = "1" ]; then
  # 教务仓库只读，默认不联网。发布快照需显式要求并由维护者复核官方签名。
  python3 "$REPO_DIR/scripts/sync_edu_snapshot.py" --edu-repo "${EDU_REPO:-$REPO_DIR/../superxd-edu-plugins}"
fi
python3 "$REPO_DIR/scripts/check_structure.py"

SUPERXD_DIR="${SUPERXD_DIR:-$REPO_DIR/../SuperXD}"
KEY_FILE="${MANGA_SIGNING_KEY:-$HOME/.local/share/superxd-manga-repo/repo.pem}"
KEY_ID="${MANGA_KEY_ID:-superxd-community}"
BASE_URL="${MANGA_BASE_URL:-}"
MODE="--first"
if [ -f "$REPO_DIR/dist/catalog.json" ] && [ "${MANGA_FIRST:-0}" != "1" ]; then
  MODE="--previous"
fi

if [ ! -f "$KEY_FILE" ]; then
  echo "未找到仓库外的 Ed25519 签名文件，请检查 MANGA_SIGNING_KEY。" >&2
  exit 1
fi

export PUB_HOSTED_URL="${PUB_HOSTED_URL:-https://pub.dev}"

PKG_DIR="$REPO_DIR/build/packages"
# 仅清理已生成的包和旁文件，避免将已下架的旧包重新签入目录。
if [[ -L "$REPO_DIR/build" || -L "$PKG_DIR" || -L "$REPO_DIR/dist" || -L "$REPO_DIR/dist/icons" || -L "$REPO_DIR/dist/plugins" ]]; then
  echo "构建目录不能是符号链接。" >&2
  exit 1
fi
rm -f -- "$PKG_DIR"/*.sxdmanga "$PKG_DIR"/*.meta.json
mkdir -p "$PKG_DIR" "$REPO_DIR/dist"

cd "$SUPERXD_DIR"
for demo in "$REPO_DIR"/examples/*; do
  [ -d "$demo" ] || continue
  echo "=== 离线回放示例 ${demo##*/} ==="
  dart run tool/manga_runner.dart "$demo"
done

for src in "$REPO_DIR"/sources/*; do
  [ -d "$src" ] || continue
  name="$(basename "$src")"
  echo "=== 离线回放并打包 $name ==="
  dart run tool/manga_runner.dart "$src"
  dart run tool/manga_plugin_pack.dart "$src" "$PKG_DIR/$name.sxdmanga"
  python3 "$REPO_DIR/scripts/build_portal.py" --metadata "$name" --require-icons
done

echo "=== 签发第三方目录 ==="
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

# 同一目录工具从包提取图标，先写 dist/icons/<sha256>.<ext>，再发布带摘要和地址的目录。
dart run "${CATALOG_ARGS[@]}"

echo "=== 复验第三方目录 ==="
dart run tool/content_signing.dart check-manga "$REPO_DIR/dist/catalog.json" --third-party

python3 "$REPO_DIR/scripts/build_portal.py" --base-url "$BASE_URL" --require-icons

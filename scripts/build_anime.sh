#!/usr/bin/env bash
# 仅构建动漫仓库。示例只回放并试打包，正式目录只扫描本轮 sources 的包。
set -euo pipefail
REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd -P)"
OUTPUT="$REPO_DIR/dist/anime"
SUPERXD_DIR="${SUPERXD_DIR:-$REPO_DIR/../SuperXD}"
KEY_ID="${ANIME_KEY_ID:-superxd-community}"

python3 "$REPO_DIR/scripts/check_structure.py"
for path in "$REPO_DIR/build" "$REPO_DIR/dist" "$OUTPUT" "$OUTPUT/plugins" "$OUTPUT/icons" "$OUTPUT/catalog.json"; do
  if [[ -L "$path" ]]; then
    echo "动漫构建与发布路径不能是符号链接。" >&2
    exit 1
  fi
done

if [[ -z "${ANIME_SIGNING_KEY:-}" || ! -f "$ANIME_SIGNING_KEY" || -L "$ANIME_SIGNING_KEY" ]]; then
  echo "请用 ANIME_SIGNING_KEY 指定仓库外的 Ed25519 私钥文件。" >&2
  exit 1
fi
KEY_FILE="$(realpath -- "$ANIME_SIGNING_KEY")"
if [[ "$KEY_FILE" == "$REPO_DIR/"* || "$KEY_FILE" == "$(cd "$SUPERXD_DIR" && pwd -P)/"* ]]; then
  echo "签名私钥须放在插件中心与引擎仓库之外。" >&2
  exit 1
fi
unset ANIME_SIGNING_KEY
mode=(--first)
if [[ -f "$OUTPUT/catalog.json" ]]; then
  if [[ "${ANIME_FIRST:-0}" == 1 ]]; then
    echo "已有动漫目录，不能覆盖首次签发。" >&2
    exit 1
  fi
  mode=(--previous "$OUTPUT/catalog.json")
fi

mkdir -p "$REPO_DIR/build"
stage="$(mktemp -d "$REPO_DIR/build/anime.XXXXXXXX")"
trap 'rm -rf -- "$stage"' EXIT
mkdir "$stage/examples" "$stage/sources"
cd "$SUPERXD_DIR"
shopt -s nullglob
for family in examples sources; do
  for source in "$REPO_DIR/anime/$family"/*; do
    name="${source##*/}"
    echo "=== 动漫离线回放与打包 $family/$name ==="
    PUB_HOSTED_URL=https://pub.dev dart run tool/anime_runner.dart "$source"
    PUB_HOSTED_URL=https://pub.dev dart run tool/anime_plugin_pack.dart "$source" "$stage/$family/$name.sxdanime"
  done
done

echo "=== 签发和复验第三方动漫目录 ==="
PUB_HOSTED_URL=https://pub.dev dart run tool/anime_catalog.dart \
  --third-party --key-id "$KEY_ID" --signing-key "$KEY_FILE" "${mode[@]}" \
  --input "$REPO_DIR/anime/catalog_config.json" --packages "$stage/sources" --output "$OUTPUT"
PUB_HOSTED_URL=https://pub.dev dart run tool/content_signing.dart check-anime "$OUTPUT/catalog.json" --third-party
python3 "$REPO_DIR/scripts/build_portal.py" --base-url ""

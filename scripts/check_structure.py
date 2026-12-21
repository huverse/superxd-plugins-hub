#!/usr/bin/env python3
"""检查 SuperXD 图源、离线示例与插件中心输入的结构和安全边界。"""

from __future__ import annotations

import re
import struct
import sys
import zlib
from pathlib import Path
from typing import Any

if __package__:
    from .portal_data import SECRET_RE, loads_json, read_json, valid_https, validate_generic, validate_registry
    from .sync_edu_snapshot import validate_snapshot
else:
    from portal_data import SECRET_RE, loads_json, read_json, valid_https, validate_generic, validate_registry
    from sync_edu_snapshot import validate_snapshot

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = ("manifest.json", "index.js", "LICENSE", "changelog.md", "samples/suite.json")
ICON_NAMES = ("icon.png", "icon.webp")
ICON_LIMIT = 128 * 1024
SEMVER = re.compile(
    r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
)
ID_RE = re.compile(r"^(?!superxd\.builtin\.)(?:[a-z][a-z0-9_-]*\.)+[a-z][a-z0-9_-]*$")
STABLE_RE = re.compile(r"^[a-z][a-z0-9_-]*$")
HEADER_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
FORBIDDEN_HEADERS = {
    "host", "cookie", "set-cookie", "connection", "keep-alive", "te", "trailer",
    "transfer-encoding", "upgrade", "content-length", "expect", "forwarded",
    "via", "accept-encoding", "referer", "origin",
}


def parse_changelog(text: str) -> tuple[str, str]:
    """提取唯一的 Info 和 Update 段，返回清理后的正文。"""
    if not isinstance(text, str):
        raise ValueError("changelog 不是文本")
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    headings = [i for i, line in enumerate(lines) if line.strip() in ("> Info", "> Update")]
    if len(headings) != 2 or lines[headings[0]].strip() != "> Info" or lines[headings[1]].strip() != "> Update":
        raise ValueError("changelog 必须按顺序各有一个 > Info 和 > Update 段")
    info_at, update_at = headings

    def body(start: int, end: int, limit: int, label: str) -> str:
        value = "\n".join(lines[start:end]).strip()
        if not value:
            raise ValueError(f"changelog 的 {label} 段不能为空")
        # Dart String.length 按 UTF-16 代码单元计数。
        if len(value.encode("utf-16-le")) > limit * 2:
            raise ValueError(f"changelog 的 {label} 段超过 {limit} 字符")
        return value

    return body(info_at + 1, update_at, 160, "> Info"), body(update_at + 1, len(lines), 1200, "> Update")


def _error(path: Path, message: str) -> str:
    return f"{path}: {message}"


def _check_option(item: Any, path: Path, group: str, errors: list[str]) -> None:
    if not isinstance(item, dict):
        errors.append(_error(path, f"{group} 项必须是对象"))
        return
    if not isinstance(item.get("id"), str) or not item["id"]:
        errors.append(_error(path, f"{group} 缺少 id"))
    if not isinstance(item.get("label"), str) or not item["label"].strip():
        errors.append(_error(path, f"{group} 缺少 label"))
    choices = ("sort", "select") if group == "filters" else ("choice",)
    if item.get("type") not in (*choices, "text", "toggle"):
        errors.append(_error(path, f"{group} 类型无效"))
    if "hint" in item and not isinstance(item["hint"], str):
        errors.append(_error(path, f"{group} hint 必须是字符串"))
    options = item.get("options")
    labels = item.get("optionLabels")
    if item.get("type") not in choices and options is None and "optionLabels" not in item:
        return
    if (not isinstance(options, list) or not 1 <= len(options) <= 40
            or any(not isinstance(v, str) for v in options) or len(set(options)) != len(options)):
        errors.append(_error(path, f"{group} options 必须是 1 至 40 个不同字符串"))
    elif (not isinstance(labels, dict) or set(labels) != set(options)
          or any(not isinstance(v, str) or not v.strip() for v in labels.values())):
        errors.append(_error(path, f"{group} optionLabels 必须覆盖所有选项且不能有多余项"))


def _check_manifest(manifest: Any, path: Path, seen_ids: set[str], seen_pairs: set[tuple[str, str]], errors: list[str]) -> None:
    if not isinstance(manifest, dict):
        errors.append(_error(path, "清单必须是对象"))
        return
    ident = manifest.get("id")
    if not isinstance(ident, str) or not ID_RE.fullmatch(ident) or len(ident) > 80:
        errors.append(_error(path, "id 格式无效"))
    elif ident in seen_ids:
        errors.append(_error(path, "id 在 sources 中重复"))
    else:
        seen_ids.add(ident)
    version = manifest.get("version")
    match = SEMVER.fullmatch(version) if isinstance(version, str) else None
    if not match or (match.group(4) and any(part.isdigit() and len(part) > 1 and part.startswith("0") for part in match.group(4).split("."))):
        errors.append(_error(path, "version 不是有效 SemVer"))
    if type(manifest.get("apiVersion")) is not int or manifest.get("apiVersion") != 1:
        errors.append(_error(path, "apiVersion 必须是整数 1"))
    network = manifest.get("network")
    if not isinstance(network, list) or not 1 <= len(network) <= 32:
        errors.append(_error(path, "network 须含 1 至 32 条规则"))
    else:
        for index, rule in enumerate(network):
            where = path.with_name(f"manifest.json network[{index}]")
            if not isinstance(rule, dict) or not valid_https(rule.get("origin"), origin_only=True):
                errors.append(_error(where, "origin 必须是无凭据的 HTTPS 源"))
                continue
            prefix = rule.get("pathPrefix")
            if not isinstance(prefix, str) or not prefix.startswith("/") or re.search(r"[\\?#\x00-\x20\x7f]", prefix) or ".." in prefix.split("/"):
                errors.append(_error(where, "pathPrefix 必须是路径"))
            if not isinstance(rule.get("methods"), list) or not rule["methods"] or any(x not in ("GET", "POST") for x in rule["methods"]):
                errors.append(_error(where, "methods 只能包含 GET 或 POST"))
            if rule.get("purpose") not in ("metadata", "image"):
                errors.append(_error(where, "purpose 必须为 metadata 或 image"))
            elif rule.get("purpose") == "image" and isinstance(rule.get("methods"), list) and "GET" not in rule["methods"]:
                errors.append(_error(where, "图片规则必须允许 GET"))
            headers = rule.get("allowedHeaders", [])
            if not isinstance(headers, list) or len(headers) > 16 or not all(isinstance(h, str) for h in headers) or len(set(headers)) != len(headers):
                errors.append(_error(where, "allowedHeaders 不能重复且最多 16 项"))
            elif any(not HEADER_RE.fullmatch(x) or x in FORBIDDEN_HEADERS
                     or x.startswith(("proxy-", "x-forwarded-")) for x in headers):
                errors.append(_error(where, "allowedHeaders 含未授权名称"))
            if not isinstance(rule.get("includeSubdomains", False), bool):
                errors.append(_error(where, "includeSubdomains 应为布尔值"))
    sources = manifest.get("sources")
    if not isinstance(sources, list) or not (1 <= len(sources) <= 20):
        errors.append(_error(path, "sources 必须含 1 至 20 项"))
        return
    for index, source in enumerate(sources):
        where = path.with_name(f"manifest.json sources[{index}]")
        if not isinstance(source, dict):
            errors.append(_error(where, "source 必须是对象"))
            continue
        stable = source.get("stableId")
        if not isinstance(stable, str) or len(stable) > 48 or not STABLE_RE.fullmatch(stable):
            errors.append(_error(where, "stableId 格式无效"))
        elif isinstance(ident, str) and (ident, stable) in seen_pairs:
            errors.append(_error(where, "(id, stableId) 重复"))
        elif isinstance(ident, str):
            seen_pairs.add((ident, stable))
        if not isinstance(source.get("name"), str) or not isinstance(source.get("language"), str) or source.get("rating") not in ("everyone", "teen", "mature", "adults"):
            errors.append(_error(where, "source 缺少有效 name、language 或 rating"))
        caps = source.get("capabilities")
        if not isinstance(caps, list) or not caps or any(not isinstance(x, str) for x in caps):
            errors.append(_error(where, "capabilities 必须是非空字符串数组"))
        for group in ("filters", "preferences"):
            values = source.get(group, [])
            if not isinstance(values, list) or len(values) > 16:
                errors.append(_error(where, f"{group} 最多 16 项"))
                continue
            ids: set[str] = set()
            for item in values:
                item_id = item.get("id") if isinstance(item, dict) else None
                if isinstance(item_id, str) and item_id in ids:
                    errors.append(_error(where, f"{group} 的 id 重复"))
                if isinstance(item_id, str):
                    ids.add(item_id)
                _check_option(item, where, group, errors)


def validate_icon(name: str, data: bytes) -> None:
    if not 0 < len(data) <= ICON_LIMIT:
        raise ValueError("图标须非空且不超过 128 KiB")
    if name == "icon.png":
        if (not data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
                or not data.endswith(b"\x00\x00\x00\x00IEND\xaeB\x60\x82")):
            raise ValueError("PNG 图标头尾无效")
        width, height = struct.unpack_from(">II", data, 16)
        offset, has_pixels = 8, False
        while offset < len(data):
            size = int.from_bytes(data[offset:offset + 4], "big")
            end = offset + 8 + size
            chunk = data[offset + 4:offset + 8]
            if (end + 4 > len(data) or zlib.crc32(data[offset + 4:end]) != int.from_bytes(data[end:end + 4], "big")
                    or (chunk == b"IEND" and end + 4 != len(data))):
                raise ValueError("PNG 图标数据块或校验和无效")
            if chunk == b"acTL" and int.from_bytes(data[offset + 8:offset + 12], "big") > 1:
                raise ValueError("图标须为静态图片")
            if chunk == b"IDAT" and size > 0:
                has_pixels = True
            offset = end + 4
        if not has_pixels:
            raise ValueError("PNG 图标缺少图像数据")
    elif name == "icon.webp":
        if (data[:4] != b"RIFF" or data[8:12] != b"WEBP"
                or int.from_bytes(data[4:8], "little") != len(data) - 8):
            raise ValueError("WebP 图标头或长度无效")
        offset, has_pixels = 12, False
        while offset < len(data):
            chunk = data[offset:offset + 4]
            chunk_size = int.from_bytes(data[offset + 4:offset + 8], "little")
            if chunk in (b"ANIM", b"ANMF"):
                raise ValueError("图标须为静态图片")
            if chunk in (b"VP8L", b"VP8 ") and chunk_size > 0:
                has_pixels = True
            offset += 8 + chunk_size + (chunk_size & 1)
            if offset > len(data):
                raise ValueError("WebP 图标数据块越界")
        if not has_pixels:
            raise ValueError("WebP 图标缺少图像数据")
        kind = data[12:16]
        if kind == b"VP8X" and len(data) >= 30:
            if data[20] & 2:
                raise ValueError("图标须为静态图片")
            width = int.from_bytes(data[24:27], "little") + 1
            height = int.from_bytes(data[27:30], "little") + 1
        elif kind == b"VP8L" and len(data) >= 25 and data[20] == 0x2f:
            bits = int.from_bytes(data[21:25], "little")
            width, height = (bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1
        elif kind == b"VP8 " and len(data) >= 30 and data[23:26] == b"\x9d\x01\x2a":
            width, height = (value & 0x3fff for value in struct.unpack_from("<HH", data, 26))
        else:
            raise ValueError("WebP 图标缺少有效尺寸")
    else:
        raise ValueError("图标仅支持 icon.png 或 icon.webp")
    if not (1 <= width <= 1024 and 1 <= height <= 1024):
        raise ValueError("图标尺寸须在 1 至 1024 像素内")


def read_source_icon(source: Path, *, required: bool) -> tuple[str, bytes] | None:
    paths = [source / name for name in ICON_NAMES if (source / name).exists() or (source / name).is_symlink()]
    if not paths and not required:
        return None
    if len(paths) != 1:
        raise ValueError("图源须有且仅有一个 icon.png 或 icon.webp")
    path = paths[0]
    if path.is_symlink() or not path.is_file():
        raise ValueError("图标须为普通文件，不能是符号链接")
    with path.open("rb") as icon:
        data = icon.read(ICON_LIMIT + 1)
    validate_icon(path.name, data)
    return path.name, data


def _read_package(package: Path, errors: list[str]) -> dict[str, str]:
    """遍历一次，拒绝符号链接和密钥文件，不读取它们的内容。"""
    texts = {}
    for path in package.rglob("*"):
        if path.is_symlink():
            errors.append(_error(path, "禁止符号链接"))
            continue
        if path.suffix.lower() in {".pem", ".key"}:
            errors.append(_error(path, "禁止密钥文件"))
            continue
        if path.is_dir():
            continue
        if not path.is_file():
            errors.append(_error(path, "仅允许普通文件"))
            continue
        relative = path.relative_to(package).as_posix()
        if relative in ICON_NAMES:
            continue
        if relative.lower().startswith("icon."):
            errors.append(_error(path, "图标仅支持 icon.png 或 icon.webp"))
            continue
        try:
            if path.stat().st_size == 0:
                errors.append(_error(path, "文件不能为空"))
                continue
            text = path.read_text(encoding="utf-8")
        except UnicodeError:
            if relative in REQUIRED:
                errors.append(_error(path, "必需文件须为 UTF-8 文本"))
            continue
        except OSError:
            errors.append(_error(path, "文件读取失败"))
            continue
        if not text.strip():
            errors.append(_error(path, "文件不能只有空白"))
        if SECRET_RE.search(text):
            errors.append(_error(path, "疑似硬编码凭据，请移除后重试"))
        if relative in REQUIRED:
            texts[relative] = text
    for name in REQUIRED:
        if name not in texts:
            errors.append(_error(package / name, "缺少可用的必需文件"))
    return texts


def load_portal(root: Path) -> tuple[dict, dict]:
    """只读取签入的注册表和快照，结构检查与构建均不联网。"""
    registry = read_json(root / "portal_modules.json")
    try:
        validate_registry(registry)
    except ValueError as exc:
        raise ValueError(f"portal_modules.json 无效，{exc}") from exc
    snapshots = {}
    for module in registry["modules"]:
        if "snapshot" not in module:
            continue
        path = root / module["snapshot"]
        snapshot = read_json(path)
        try:
            if module["id"] == "edu":
                validate_snapshot(snapshot)
                if any(module[field] != snapshot[field] for field in ("repoUrl", "catalogUrl")):
                    raise ValueError("教务模块须与 portal_modules.json 使用一致的官方分发地址")
            else:
                validate_generic(snapshot)
        except ValueError as exc:
            raise ValueError(f"{path.name} 无效，{exc}") from exc
        snapshots[module["id"]] = snapshot
    return registry, snapshots


def check_repository(root: Path | str = ROOT) -> list[str]:
    errors: list[str] = []
    try:
        load_portal(Path(root))
    except (ValueError, OSError) as exc:
        errors.append(f"插件中心输入检查失败，{exc}")
    except RecursionError:
        errors.append("插件中心注册表或快照嵌套过深")
    source_ids: set[str] = set()
    pairs: set[tuple[str, str]] = set()
    for family in ("sources", "examples"):
        parent = Path(root) / family
        if parent.is_symlink() or not parent.is_dir():
            errors.append(_error(parent, "目录不存在或为符号链接"))
            continue
        for package in sorted(parent.iterdir()):
            if package.is_symlink() or not package.is_dir() or package.name.startswith("."):
                errors.append(_error(package, "图源目录须为可见普通目录"))
                continue
            texts = _read_package(package, errors)
            try:
                read_source_icon(package, required=family == "sources")
            except (ValueError, OSError) as exc:
                errors.append(_error(package, str(exc)))
            if "changelog.md" in texts:
                try:
                    parse_changelog(texts["changelog.md"])
                except ValueError as exc:
                    errors.append(_error(package / "changelog.md", str(exc)))
            for name in ("manifest.json", "samples/suite.json"):
                if name not in texts:
                    continue
                path = package / name
                try:
                    data = loads_json(texts[name])
                except (ValueError, RecursionError):
                    errors.append(_error(path, "JSON 无效或对象键重复"))
                    continue
                if name == "manifest.json":
                    _check_manifest(data, path, source_ids if family == "sources" else set(), pairs, errors)
                elif (not isinstance(data, dict) or data.get("format") != 1
                      or not isinstance(data.get("scenarios"), list) or not data["scenarios"]):
                    errors.append(_error(path, "回放套件需要 format 1 和非空 scenarios 数组"))
    return errors


def main() -> int:
    errors = check_repository(ROOT)
    if errors:
        print(f"结构检查失败，共 {len(errors)} 项：", file=sys.stderr)
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1
    print("结构检查通过，图源、示例、插件中心注册表和快照均有效。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

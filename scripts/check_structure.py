#!/usr/bin/env python3
"""检查 SuperXD 漫画与动漫扩展、离线示例及插件中心输入的结构和安全边界。"""

from __future__ import annotations

import re
import struct
import sys
import zlib
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlsplit

if __package__:
    from .portal_data import SECRET_RE, check_sensitive, loads_json, read_json, valid_https, validate_generic, validate_registry
    from .sync_edu_snapshot import validate_snapshot
else:
    from portal_data import SECRET_RE, check_sensitive, loads_json, read_json, valid_https, validate_generic, validate_registry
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


def _semver(version: Any) -> bool:
    match = SEMVER.fullmatch(version) if isinstance(version, str) else None
    return bool(match and not any(part.isdigit() and len(part) > 1 and part.startswith("0")
                                  for part in (match.group(4) or "").split(".")))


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
    if not _semver(manifest.get("version")):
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


# 与 SuperXD anime_plugin_package.dart 的脚本清单对齐。公共后缀、ZIP 和实际请求
# 的最终判定由 build_anime.sh 调用同一套 Dart 引擎完成。
ANIME_CAPABILITIES = {"search", "detail", "episodes", "resolve", "danmaku", "routes"}
ANIME_OVERRIDES = {"_method", "x-http-method-override", "x-http-method", "x-method-override",
                   "x-original-url", "x-rewrite-url"}
ANIME_CREDENTIAL = re.compile(
    r"authorization|cookie|password|token|secret|session|(?:^|[-_])(?:auth|pwd|(?:api[-_]?)?key|signature)(?:$|[-_])"
)
ANIME_UNSAFE_PATH = re.compile(
    r"%(?![a-f0-9]{2})|%(?:0[\da-f]|1[\da-f]|25|2e|2f|3b|3f|5c|7f)|(?:^|/)\.{1,2}(?:/|$)|[;\\]|//", re.I
)
ANIME_UNSAFE_TEXT = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]")


def valid_anime_id(value) -> bool:
    return (isinstance(value, str) and len(value) <= 96
            and re.fullmatch(r"[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*", value) is not None)


def _anime_text(value, limit):
    return (isinstance(value, str) and value and value == value.strip()
            and len(value.encode("utf-16-le")) <= limit * 2
            and not ANIME_UNSAFE_TEXT.search(value))


def valid_number(value, minimum=1, maximum=0x7fffffff) -> bool:
    return type(value) is int and minimum <= value <= maximum


def _strings(values, minimum, maximum):
    return (isinstance(values, list) and minimum <= len(values) <= maximum
            and all(isinstance(value, str) for value in values) and len(set(values)) == len(values))


def validate_anime_metadata(item) -> None:
    if not isinstance(item, dict) or set(item) - {"summary", "changelog", "semver"}:
        raise ValueError("动漫扩展说明字段无效")
    if "semver" in item and (not _semver(item["semver"]) or len(item["semver"]) > 96):
        raise ValueError("动漫扩展语义版本无效")
    # 与签发工具一致，按字段覆盖时允许以显式空串清除说明。
    summary = item.get("summary", "")
    changelog = item.get("changelog", "")
    if (summary != "" and not _anime_text(summary, 160)
            or not isinstance(changelog, str) or len(changelog.encode("utf-16-le")) > 1200 * 2
            or ANIME_UNSAFE_TEXT.search(re.sub(r"\r?\n", "", changelog))
            or any(re.search(r"</?[a-zA-Z][^<>]*>|<!--", text) for text in (summary, changelog))):
        raise ValueError("动漫扩展摘要须为单行纯文本，更新说明须为纯文本")


def validate_anime_config(data, module) -> list[datetime]:
    check_sensitive(data)
    if (not isinstance(data, dict) or not valid_anime_id(data.get("repoId"))
            or not valid_number(data.get("version"), maximum=2**53 - 1)
            or not valid_https(data.get("baseUrl"))
            or data["baseUrl"].rstrip("/") + "/catalog.json" != module["catalogUrl"]
            or "website" in data and not valid_https(data["website"])
            or "name" in data and not _anime_text(data["name"], 80)):
        raise ValueError("动漫目录标识、名称、版本或分发地址无效")
    times = []
    for field in ("publishedAt", "expiresAt"):
        if field == "expiresAt" and field not in data:
            continue
        value = data.get(field)
        if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z", value):
            raise ValueError("动漫目录的发布时间和过期时间须为 UTC 时间")
        times.append(datetime.fromisoformat(value[:-1] + "+00:00"))
    if len(times) == 2 and times[1] <= times[0]:
        raise ValueError("过期时间须晚于发布时间")
    metadata = data.get("pluginMetadata", {})
    if not isinstance(metadata, dict) or len(metadata) > 200:
        raise ValueError("动漫扩展说明配置无效")
    for ident, item in metadata.items():
        if not valid_anime_id(ident):
            raise ValueError("动漫扩展标识无效")
        validate_anime_metadata(item)
    withdrawn = data.get("withdrawn", [])
    if (not isinstance(withdrawn, list) or len(withdrawn) > 200
            or any(not isinstance(item, dict) or not valid_anime_id(item.get("id")) or not valid_number(item.get("version"))
                   for item in withdrawn)):
        raise ValueError("动漫下架列表须列出每个包的标识和整数版本")
    return times


def _anime_network(rule, example):
    if not isinstance(rule, dict) or set(rule) - {"origin", "methods", "pathPrefix", "includeSubdomains", "allowedHeaders"}:
        raise ValueError("动漫 network 规则字段无效")
    origin = rule.get("origin")
    if not valid_https(origin, origin_only=True) or not re.fullmatch(r"https://[A-Za-z0-9.-]+(?::[0-9]{1,5})?/?", origin):
        raise ValueError("动漫 origin 必须为无凭据的公网 HTTPS 源")
    host = urlsplit(origin).hostname
    if host.split(".")[-1] in ("lan", "localdomain", "home", "arpa"):
        raise ValueError("动漫 origin 不能是本地来源")
    if example and not host.endswith(".invalid"):
        raise ValueError("动漫示例仅使用 .invalid 保留域名")
    prefix = rule.get("pathPrefix")
    if (not _anime_text(prefix, 512) or not prefix.startswith("/") or ANIME_UNSAFE_PATH.search(prefix)
            or re.search(r"[\s?#]", prefix)):
        raise ValueError("动漫 pathPrefix 无效")
    methods = rule.get("methods")
    if not _strings(methods, 1, 2) or not set(methods) <= {"GET", "POST"}:
        raise ValueError("动漫 methods 只能包含 GET、POST，不得重复")
    if not isinstance(rule.get("includeSubdomains", False), bool):
        raise ValueError("动漫 includeSubdomains 应为布尔值")
    headers = rule.get("allowedHeaders", [])
    if (not _strings(headers, 0, 16)
            or any(not HEADER_RE.fullmatch(key) or ANIME_CREDENTIAL.search(key)
                   or key in FORBIDDEN_HEADERS or key in ANIME_OVERRIDES
                   or key in {"x-real-ip", "true-client-ip", "cf-connecting-ip"}
                   or key.startswith(("proxy-", "sec-", "x-forwarded-")) for key in headers)):
        raise ValueError("动漫 allowedHeaders 含无效、重复或敏感请求头")


def _anime_url_allowed(url, network, method, limit):
    if (not _anime_text(url, limit) or re.search(r"[\\\s#]", url)
            or not valid_https(url.partition("?")[0])):
        return False
    target = urlsplit(url)
    path = target.path or "/"
    if ANIME_UNSAFE_PATH.search(path) or any(
            key.lower() in ANIME_OVERRIDES or ANIME_CREDENTIAL.search(key.lower())
            for key, _ in parse_qsl(target.query, keep_blank_values=True)):
        return False
    for rule in network:
        origin = urlsplit(rule["origin"])
        prefix = rule["pathPrefix"]
        if (method in rule["methods"] and (origin.port or 443) == (target.port or 443)
                and (target.hostname == origin.hostname
                     or rule.get("includeSubdomains") and target.hostname.endswith("." + origin.hostname))
                and (path == prefix or path.startswith(prefix.rstrip("/") + "/"))):
            return True
    return False


def validate_anime_manifest(manifest, *, example=False):
    check_sensitive(manifest)
    fields = {"id", "name", "version", "minAppBuild", "lang", "mode", "maxContentRating",
              "network", "capabilities", "routes", "changelog", "pacing"}
    if not isinstance(manifest, dict) or set(manifest) - fields or manifest.get("mode") != "script":
        raise ValueError("动漫脚本清单字段无效或 mode 不是 script")
    if (not valid_anime_id(manifest.get("id")) or not _anime_text(manifest.get("name"), 80)
            or not valid_number(manifest.get("version")) or not valid_number(manifest.get("minAppBuild"), 0)):
        raise ValueError("动漫扩展 id、名称、整数版本或最低构建号无效")
    lang = manifest.get("lang")
    caps = manifest.get("capabilities")
    if (not _anime_text(lang, 32) or not re.fullmatch(r"[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*", lang)
            or manifest.get("maxContentRating") not in ("everyone", "teen", "mature", "adults")
            or not _strings(caps, 1, len(ANIME_CAPABILITIES)) or not set(caps) <= ANIME_CAPABILITIES):
        raise ValueError("动漫扩展语言、内容分级或能力无效")
    pace = manifest.get("pacing", {})
    if (not isinstance(pace, dict) or set(pace) - {"requests", "windowMs"}
            or not valid_number(pace.get("requests", 4), 1, 20) or not valid_number(pace.get("windowMs", 1000), 1000, 60000)):
        raise ValueError("动漫请求频率配置无效")
    changes = manifest.get("changelog", "")
    if (not isinstance(changes, str) or len(changes.encode("utf-16-le")) > 4096 * 2
            or ANIME_UNSAFE_TEXT.search(changes.replace("\n", ""))):
        raise ValueError("动漫扩展内嵌更新说明无效")
    network = manifest.get("network")
    if not isinstance(network, list) or not 1 <= len(network) <= 32:
        raise ValueError("动漫 network 须含 1 至 32 条规则")
    for rule in network:
        _anime_network(rule, example)
    routes = manifest.get("routes", [])
    if not isinstance(routes, list) or len(routes) > 16 or routes and "routes" not in caps:
        raise ValueError("动漫 routes 未授权或数量无效")
    seen = set()
    for route in routes:
        if (not isinstance(route, dict) or set(route) != {"id", "name", "url"}
                or not valid_anime_id(route["id"]) or route["id"] in seen or not _anime_text(route["name"], 80)
                or not _anime_url_allowed(route["url"], network, "GET", 2048)):
            raise ValueError("动漫线路无效、重复或超出 GET 授权")
        seen.add(route["id"])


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


ANIME_FILE_LIMITS = {"manifest.json": 64 << 10, "index.js": 1 << 20, "LICENSE": 1 << 20,
                     "changelog.md": 16 << 10, "samples/suite.json": 16 << 20}


def _read_package(package: Path, errors: list[str], *, anime=False) -> dict[str, str]:
    """遍历一次，拒绝符号链接和密钥文件，不读取它们的内容。"""
    texts = {}
    for path in package.rglob("*"):
        if path.is_symlink():
            errors.append(_error(path, "禁止符号链接"))
            continue
        if path.suffix.lower() in {".pem", ".key"}:
            errors.append(_error(path, "禁止密钥文件"))
            continue
        relative = path.relative_to(package).as_posix()
        if (anime and not relative.startswith("samples/") and relative not in ICON_NAMES
                and relative not in (("samples",) if path.is_dir() else REQUIRED)):
            errors.append(_error(path, "动漫扩展根目录含多余条目"))
            continue
        if path.is_dir():
            continue
        if not path.is_file():
            errors.append(_error(path, "仅允许普通文件"))
            continue
        if relative in ICON_NAMES:
            continue
        if relative.lower().startswith("icon."):
            errors.append(_error(path, "图标仅支持 icon.png 或 icon.webp"))
            continue
        try:
            size = path.stat().st_size
            if size == 0:
                errors.append(_error(path, "文件不能为空"))
                continue
            if anime and size > ANIME_FILE_LIMITS.get(relative, 16 << 20):
                errors.append(_error(path, "动漫扩展文件过大"))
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
        if anime and ("\x00" in text or relative == "index.js" and re.search(r"\b(?:async|import)\b", text, re.ASCII)):
            errors.append(_error(path, "含空字符或 QuickJS 禁用的异步、导入语法"))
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
                validate_generic(snapshot, module=module)
        except ValueError as exc:
            raise ValueError(f"{path.name} 无效，{exc}") from exc
        snapshots[module["id"]] = snapshot
    return registry, snapshots


def _check_anime_result(call, manifest):
    # runner 只自动解码搜索结果。分集与解析还要满足 AnimeExtensionSearch 和 AnimeSourcesBinding。
    method = call["method"]
    value = call["expect"]
    params = call.get("input", {})
    if method in ("search", "episodes"):
        if not isinstance(value, list) or len(value) > 2000:
            raise ValueError("动漫搜索或线路结果须为至多 2000 项的数组")
        count = 0
        for item in value:
            if not isinstance(item, dict) or not _anime_text(item.get("name"), 512):
                raise ValueError("动漫作品或线路名称无效")
            if method == "search":
                if not _anime_text(item.get("sourceRef"), 8192):
                    raise ValueError("动漫搜索结果缺少作品标识")
                continue
            episodes = item.get("episodes")
            if not isinstance(episodes, list) or len(episodes) > 2000 - count:
                raise ValueError("动漫线路须包含 episodes 数组，合计最多 2000 集")
            count += len(episodes)
            for episode in episodes:
                if (not isinstance(episode, dict) or not _anime_text(episode.get("name"), 512)
                        or not _anime_text(episode.get("url"), 8192)):
                    raise ValueError("动漫分集缺少名称或 url")
                number = episode.get("number")
                if (number is not None and (type(number) not in (int, float) or not 0 <= number < 1000000)
                        or episode.get("kind") not in (None, "regular", "special", "ova", "movie", "trailer", "unknown")):
                    raise ValueError("动漫分集编号或类型无效")
    if method in ("episodes", "resolve") and not _anime_text(params.get("sourceRef"), 8192):
        raise ValueError("动漫选集与解析需要 sourceRef")
    if method == "resolve":
        if (not _anime_text(params.get("url"), 8192)
                or not valid_number(params.get("roadIndex"), 0, 1999)
                or not valid_number(params.get("episodeIndex"), 0, 1999)):
            raise ValueError("动漫解析需要分集 url、线路与分集下标")
        if not isinstance(value, dict) or not _anime_url_allowed(value.get("url"), manifest["network"], "GET", 8192):
            raise ValueError("动漫解析结果不在清单的 HTTPS GET 授权内")
        media_format = value.get("format")
        if (media_format not in (None, "mp4", "hls")
                or media_format is None and not urlsplit(value["url"]).path.lower().endswith((".mp4", ".m3u8"))):
            raise ValueError("动漫解析结果须为可识别的 HLS 或 MP4")


def _check_anime_suite(data, manifest):
    check_sensitive(data)
    if type(data["format"]) is not int or len(data["scenarios"]) > 100:
        raise ValueError("动漫回放套件版本或场景数量无效")
    for scenario in data["scenarios"]:
        calls = scenario.get("calls") if isinstance(scenario, dict) else None
        if not isinstance(calls, list) or not 1 <= len(calls) <= 100:
            raise ValueError("动漫场景须有 1 至 100 次调用")
        for call in calls:
            if (not isinstance(call, dict) or call.get("method") not in manifest["capabilities"]
                    or not isinstance(call.get("input", {}), dict) or ("expect" in call) == ("failure" in call)):
                raise ValueError("动漫调用须声明能力、对象输入及唯一的 expect 或 failure")
            if "expect" in call:
                _check_anime_result(call, manifest)
        requests = scenario.get("requests", [])
        if not isinstance(requests, list) or len(requests) > 4096:
            raise ValueError("动漫 requests 须为最多 4096 项的数组")
        for request in requests:
            if (not isinstance(request, dict) or request.get("method") not in ("GET", "POST")
                    or not _anime_url_allowed(request.get("url"), manifest["network"], request["method"], 8192)
                    or not isinstance(request.get("response"), dict)
                    or not valid_number(request["response"].get("status"), 100, 599)):
                raise ValueError("动漫请求或响应样本无效")


def check_repository(root: Path | str = ROOT) -> list[str]:
    root = Path(root)
    errors: list[str] = []
    try:
        registry, _ = load_portal(root)
        module = next(item for item in registry["modules"] if item["id"] == "anime")
        config = root / "anime/catalog_config.json"
        try:
            validate_anime_config(read_json(config), module)
        except (OSError, ValueError) as exc:
            errors.append(_error(config, str(exc)))
    except (ValueError, OSError) as exc:
        errors.append(f"插件中心输入检查失败，{exc}")
    except RecursionError:
        errors.append("插件中心注册表或快照嵌套过深")
    source_ids: set[str] = set()
    pairs: set[tuple[str, str]] = set()
    for family in ("sources", "examples", "anime/sources", "anime/examples"):
        anime = family.startswith("anime/")
        parent = root / family
        if parent.parent.is_symlink() or parent.is_symlink():
            errors.append(_error(parent, "禁止符号链接"))
            continue
        if family == "anime/sources" and not parent.exists():
            continue  # 首次收录前，仓库中只有合成示例。
        if not parent.is_dir():
            errors.append(_error(parent, "目录不存在或为符号链接"))
            continue
        if family == "anime/examples" and not (parent / "synth-anime-demo").is_dir():
            errors.append(_error(parent, "快照引用的合成示例不存在"))
        anime_ids = set()
        for package in sorted(parent.iterdir()):
            if package.is_symlink() or not package.is_dir() or package.name.startswith("."):
                errors.append(_error(package, "扩展目录须为可见普通目录"))
                continue
            texts = _read_package(package, errors, anime=anime)
            try:
                read_source_icon(package, required=family == "sources")
            except (ValueError, OSError) as exc:
                errors.append(_error(package, str(exc)))
            if "changelog.md" in texts:
                try:
                    changelog = texts["changelog.md"]
                    summary, updates = parse_changelog(changelog)
                    if anime:
                        if (changelog.strip().split("\n", 1)[0].strip() != "> Info"
                                or any(line.lstrip().startswith(">") for line in (summary + "\n" + updates).splitlines())):
                            raise ValueError("动漫更新说明只能包含 > Info 与 > Update 两节")
                        validate_anime_metadata({"summary": summary, "changelog": updates})
                except ValueError as exc:
                    errors.append(_error(package / "changelog.md", str(exc)))
            manifest = None
            for name in ("manifest.json", "samples/suite.json"):
                if name not in texts:
                    continue
                path = package / name
                try:
                    data = loads_json(texts[name])
                except (ValueError, RecursionError):
                    errors.append(_error(path, "JSON 无效或对象键重复"))
                    continue
                if name == "manifest.json" and anime:
                    try:
                        validate_anime_manifest(data, example=family == "anime/examples")
                        if data["id"] in anime_ids:
                            raise ValueError("动漫扩展 id 重复")
                        anime_ids.add(data["id"])
                        manifest = data
                    except (ValueError, RecursionError) as exc:
                        errors.append(_error(path, str(exc)))
                elif name == "manifest.json":
                    _check_manifest(data, path, source_ids if family == "sources" else set(), pairs, errors)
                elif (not isinstance(data, dict) or data.get("format") != 1
                      or not isinstance(data.get("scenarios"), list) or not data["scenarios"]):
                    errors.append(_error(path, "回放套件需要 format 1 和非空 scenarios 数组"))
                elif anime and manifest is not None:
                    try:
                        _check_anime_suite(data, manifest)
                    except (ValueError, RecursionError) as exc:
                        errors.append(_error(path, str(exc)))
    return errors


def main() -> int:
    errors = check_repository(ROOT)
    if errors:
        print(f"结构检查失败，共 {len(errors)} 项：", file=sys.stderr)
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1
    print("结构检查通过，漫画与动漫扩展、示例、插件中心注册表和快照均有效。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

#!/usr/bin/env python3
"""检查 SuperXD 图源和离线示例的结构、安全边界与清单契约。"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = ("manifest.json", "index.js", "LICENSE", "changelog.md", "samples/suite.json")
SEMVER = re.compile(
    r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)"
    r"(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
    r"(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?"
)
ID_RE = re.compile(r"^(?!superxd\.builtin\.)(?:[a-z][a-z0-9_-]*\.)+[a-z][a-z0-9_-]*$")
STABLE_RE = re.compile(r"^[a-z][a-z0-9_-]*$")
HEADER_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,47}$")
SECRET_RE = re.compile(
    r"""(?ix)
        -----BEGIN[ ](?:[A-Z0-9]+[ ])*PRIVATE[ ]KEY-----
        | \b(?:AKIA[A-Z0-9]{16}|gh[pousr]_[a-zA-Z0-9]{30,}|github_pat_[a-zA-Z0-9_]{30,})\b
        | \bbearer[ \t]+[a-z0-9._~+/-]{8,}
        | \b(?:api[_-]?key|(?:access[_-]?|auth[_-]?|refresh[_-]?)?token|(?:client[_-]?)?secret(?:[_-]?key)?
          |private[_-]?key|authorization|password|passwd|cookie)\b
          ['"]?\s*[:=]\s*['"\x60][^'"\x60\r\n]+['"\x60]
    """
)
DOMAIN_LABEL = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?")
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


def _no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("JSON 存在重复字段")
        result[key] = value
    return result


def _invalid_constant(value: str):
    raise ValueError("JSON 数字无效")


def _https_origin(value: Any) -> bool:
    if not isinstance(value, str) or re.search(r"[\x00-\x20\x7f?#\\]", value) or value.endswith(":"):
        return False
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        return False
    host = parsed.hostname or ""
    if parsed.scheme != "https" or parsed.username is not None or parsed.path not in ("", "/"):
        return False
    if port == 0:
        return False
    labels = host.split(".")
    if len(host) > 253 or len(labels) < 2 or labels[-1].isdigit() or labels[-1] in {"localhost", "local", "internal"}:
        return False
    return all(DOMAIN_LABEL.fullmatch(label) for label in labels)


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
            if not isinstance(rule, dict) or not _https_origin(rule.get("origin")):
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


def check_repository(root: Path | str = ROOT) -> list[str]:
    errors: list[str] = []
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
                    data = json.loads(texts[name], object_pairs_hook=_no_duplicate_keys,
                                      parse_constant=_invalid_constant)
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
    print("结构检查通过：sources/ 与 examples/ 的文件、清单、权限和更新日志均有效。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

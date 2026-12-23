"""插件中心的离线输入校验，供结构检查、同步和单文件构建共用。"""

from __future__ import annotations

import json
import math
import re
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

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


def _no_duplicate_keys(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("JSON 存在重复字段")
        result[key] = value
    return result


def _invalid_constant(value: str):
    raise ValueError("JSON 数字无效")


def _finite_float(value: str):
    parsed = float(value)
    if not math.isfinite(parsed):
        _invalid_constant(value)
    return parsed


def valid_https(value: Any, *, origin_only=False) -> bool:
    if not isinstance(value, str) or re.search(r'[\s\x00-\x1f\x7f?#\\"<>]', value):
        return False
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        return False
    host = parsed.hostname or ""
    if parsed.scheme != "https" or parsed.username is not None or parsed.netloc.endswith(":"):
        return False
    if origin_only and parsed.path not in ("", "/"):
        return False
    if port == 0:
        return False
    labels = host.split(".")
    if (len(host) > 253 or len(labels) < 2 or labels[-1] in {"localhost", "local", "internal"}
            or re.fullmatch(r"\d+|0x[a-f0-9]+", labels[-1])):
        return False
    return all(DOMAIN_LABEL.fullmatch(label) for label in labels)


def https(url: str) -> str:
    if not valid_https(url):
        raise ValueError("链接须为无凭据、查询参数或片段的公网 HTTPS 地址")
    return url


def loads_json(text: str | bytes) -> Any:
    if isinstance(text, bytes):
        text = text.decode("utf-8")
    return json.loads(text, object_pairs_hook=_no_duplicate_keys, parse_constant=_invalid_constant,
                      parse_float=_finite_float)


def read_json(path: Path) -> Any:
    path = path.absolute()
    if path.is_symlink() or any(parent.is_symlink() for parent in path.parents):
        raise ValueError(f"{path.name} 或其父目录不能是符号链接")
    if not path.is_file():
        raise ValueError(f"{path.name} 不存在或不是普通文件")
    try:
        return loads_json(path.read_bytes())
    except (ValueError, RecursionError) as exc:
        raise ValueError(f"{path.name} 的 JSON 无效或对象键重复") from exc


SENSITIVE_FIELD = re.compile(
    r"(?i)(?:api[_-]?key|(?:access|auth|refresh|id)?[_-]?token|(?:client[_-]?)?secret(?:[_-]?key)?"
    r"|private[_-]?key(?:[_-]?path)?|authorization|password|passwd|(?:set[_-]?)?cookies?|session(?:[_-]?id)?"
    r"|student(?:[_-]?(?:name|id|number|no))?|login[_-]?id|(?:real|user)[_-]?name|account|姓名|学号|密码)"
)
SENSITIVE_TEXT = re.compile(
    r"(?i)(?:\b(?:api[_-]?key|(?:access|auth|refresh)?[_-]?token|secret|authorization|password|passwd"
    r"|cookie|student[_-]?(?:name|id|number|no))\b|姓名|学号|密码)\s*[:=：]\s*\S+"
    r"|https?://[^/\s]+@|[/\\][^/\\\s]+\.(?:pem|key)\b"
)


def check_sensitive(data: Any) -> None:
    """按字段和值检查，避免把教务能力列表里的 password 当成口令。"""
    if isinstance(data, dict):
        for key, value in data.items():
            if SENSITIVE_FIELD.fullmatch(key) or key == "__proto__":
                raise ValueError("门户数据含敏感或保留字段")
            check_sensitive(key)
            check_sensitive(value)
    elif isinstance(data, list):
        for value in data:
            check_sensitive(value)
    elif isinstance(data, str) and (SECRET_RE.search(data) or SENSITIVE_TEXT.search(data)):
        raise ValueError("门户数据疑似包含凭据或个人信息")


def _require_text(record, *fields):
    if not isinstance(record, dict):
        raise ValueError("模块和快照条目须为对象")
    for field in fields:
        if not isinstance(record.get(field), str) or not record[field].strip():
            raise ValueError(f"{field} 须为非空文本")


def _unique_items(records, label):
    if not isinstance(records, list) or not records:
        raise ValueError(f"{label} 须为非空数组")
    seen = set()
    for record in records:
        _require_text(record, "id", "name")
        if record["id"] in seen:
            raise ValueError(f"{label} 的 id 重复")
        seen.add(record["id"])
        yield record


def validate_registry(registry):
    check_sensitive(registry)
    _require_text(registry, "siteName", "tagline")
    required = {
        "manga": (".sxdmanga", "third-party"),
        "anime": (".sxdanime", "third-party"),
        "edu": (".sxdedu", "official"),
    }
    ids, extensions, files = set(), set(), set()
    for module in _unique_items(registry.get("modules"), "modules"):
        ident = module["id"]
        if not re.fullmatch(r"[a-z][a-z0-9_-]*", ident) or ident in ("catalogue", "developer", "ai", "constructor"):
            raise ValueError("模块 id 不能与保留名称冲突，须可用作锚点")
        ids.add(ident)
        if module.get("accent") not in ("indigo", "teal", "violet"):
            raise ValueError("模块 accent 无效")
        if module.get("default", False) is not (ident == "manga"):
            raise ValueError("漫画扩展须为唯一默认模块")
        if ident == "ecosystem":
            if module.get("status") != "overview" or "snapshot" in module:
                raise ValueError("插件生态须为 overview，不能挂载快照")
            future = module.get("futureModules", [])
            if not isinstance(future, list):
                raise ValueError("futureModules 须为数组")
            for card in future:
                _require_text(card, "name", "description")
            continue
        _require_text(module, "packageExt", "trustModel", "repoUrl", "docsUrl")
        for field in ("installation", "network", "replay", "privacy"):
            if field in module:
                _require_text(module, field)
        if module.get("status") != "active" or module["trustModel"] not in ("third-party", "official"):
            raise ValueError("模块状态或信任模式无效")
        ext = module["packageExt"]
        if not re.fullmatch(r"\.sxd[a-z0-9]+", ext) or ext in extensions:
            raise ValueError("包扩展名无效或重复")
        extensions.add(ext)
        if ident in required and required[ident] != (ext, module["trustModel"]):
            raise ValueError("模块的包格式与信任模式不匹配")
        https(module["repoUrl"])
        https(module["docsUrl"])
        if ident == "manga":
            if "snapshot" in module or "catalogUrl" in module:
                raise ValueError("漫画数据须来自已签发目录和构建配置")
            continue
        https(module.get("catalogUrl"))
        _require_text(module, "snapshot")
        file = module["snapshot"]
        if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]*\.json", file) or file in files:
            raise ValueError("快照须为仓库根目录内独立的 JSON 文件")
        if ident in ("edu", "anime") and file != f"{ident}_snapshot.json":
            raise ValueError(f"{ident} 模块须使用 {ident}_snapshot.json")
        if ident == "anime":
            _require_text(module, "installation", "network", "replay", "privacy")
            if not urlsplit(module["catalogUrl"]).path.endswith("/anime/catalog.json"):
                raise ValueError("动漫模块须使用独立的 anime/catalog.json")
            if module["docsUrl"] != module["repoUrl"] + "/blob/main/skills/superxd-anime-source/SKILL.md":
                raise ValueError("动漫开发指南须指向仓库内对应技能文件")
        files.add(file)
    if not required.keys() <= ids or "ecosystem" not in ids:
        raise ValueError("缺少漫画、动漫、教务或插件生态模块")


def validate_generic(snapshot, *, module=None):
    check_sensitive(snapshot)
    if not isinstance(snapshot, dict):
        raise ValueError("模块快照须为对象")
    # 离线示例不属于发布条目。下载信息与指纹只能来自签名目录。
    ident = module["id"] if module is not None else snapshot.get("moduleId")
    if ident == "anime":
        if (set(snapshot) != {"moduleId", "description", "example", "plugins"}
                or snapshot["moduleId"] != ident or snapshot["plugins"] != []):
            raise ValueError("动漫离线快照不得声明发布信息")
        _require_text(snapshot, "description")
        example = snapshot["example"]
        _require_text(example, "name", "description", "sourceUrl")
        if set(example) != {"name", "description", "sourceUrl"}:
            raise ValueError("动漫示例只能提供名称、说明和源码地址")
        source = https(example["sourceUrl"])
        if module and source != module["repoUrl"] + "/tree/main/anime/examples/synth-anime-demo":
            raise ValueError("动漫示例地址须与仓库一致")
        return
    for plugin in _unique_items(snapshot.get("plugins"), "plugins"):
        _require_text(plugin, "description", "version", "sha256")
        if not re.fullmatch(r"[0-9a-f]{64}", plugin["sha256"]):
            raise ValueError("插件 SHA-256 无效")
        if type(plugin.get("size")) is not int or plugin["size"] <= 0:
            raise ValueError("插件大小须为正整数")
        https(plugin.get("sourceUrl"))
        https(plugin.get("downloadUrl"))

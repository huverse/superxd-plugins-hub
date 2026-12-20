#!/usr/bin/env python3
"""将已验签的漫画目录与注册表中的本地快照离线渲染为单文件插件中心。"""

import argparse
import base64
import hashlib
import html
import json
import os
from pathlib import Path
import re
from urllib.parse import quote, urlsplit
from zipfile import BadZipFile, ZipFile

if __package__:
    from .check_structure import load_portal, parse_changelog
    from .portal_data import loads_json, read_json
else:
    from check_structure import load_portal, parse_changelog
    from portal_data import loads_json, read_json

ROOT = Path(__file__).resolve().parents[1]
TEMPLATES = ROOT / "scripts/portal"


def inline_json(value):
    data = json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return data.translate(str.maketrans({"<": r"\u003c", ">": r"\u003e", "&": r"\u0026",
                                         "\u2028": r"\u2028", "\u2029": r"\u2029"}))


def decode(value):
    return base64.b64decode(value + "=" * (-len(value) % 4), altchars=b"-_", validate=True)


def read_catalog(path):
    # 验签由 content_signing.dart 负责。只展示实际参与签名的单个第三方公钥。
    envelope = read_json(path)
    ids = {sig["keyId"] for sig in envelope["signatures"]}
    signers = [key for key in envelope["signers"] if key["keyId"] in ids]
    if len(signers) != 1:
        raise ValueError("目录须有唯一的第三方签名公钥")
    key = decode(signers[0]["publicKey"])
    if len(key) != 32:
        raise ValueError("Ed25519 公钥长度无效")
    return loads_json(decode(envelope["signed"])), hashlib.sha256(key).hexdigest().upper()


def metadata(source):
    path = source / "changelog.md"
    if source.is_symlink() or path.is_symlink():
        raise ValueError("图源或更新说明不能是符号链接")
    info, update = parse_changelog(path.read_text(encoding="utf-8"))
    return {"summary": info, "changelog": update}


def published_manifest(plugin, dist):
    # 预览时源码可能领先于目录。权限以下载包为准，绝不执行包内代码。
    sha = plugin["sha256"]
    if not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("目录含无效 SHA-256")
    path = dist / "plugins" / (sha + ".sxdmanga")
    if path.is_symlink() or path.stat().st_size != plugin["size"] or plugin["size"] > 1024 * 1024:
        raise ValueError(f"{path.name} 文件或大小不符")
    if hashlib.sha256(path.read_bytes()).hexdigest() != sha:
        raise ValueError(f"{path.name} 摘要不符")
    with ZipFile(path) as pkg:
        if pkg.namelist() != ["manifest.json", "index.js", "LICENSE"] or pkg.getinfo("manifest.json").file_size > 65536:
            raise ValueError(f"{path.name} 包结构不符")
        manifest = loads_json(pkg.read("manifest.json"))
    if any(manifest[k] != plugin[k] for k in ("id", "version")):
        raise ValueError(f"{path.name} 标识或版本与目录不一致")
    return manifest


def https(url):
    parsed = urlsplit(url)
    if (parsed.scheme != "https" or not parsed.hostname or parsed.username is not None or parsed.port == 0
            or any(c in url for c in "\\?#") or re.search(r"[\x00-\x20\x7f]", url)):
        raise ValueError("目录和包地址须为无凭据、查询参数或片段的 HTTPS 地址")
    return url


def entries(catalog, dist):
    sources = {}
    for source in sorted((ROOT / "sources").iterdir()):
        if source.is_symlink() or (source / "manifest.json").is_symlink():
            raise ValueError("图源或清单不能是符号链接")
        if source.is_dir():
            manifest = read_json(source / "manifest.json")
            sources[manifest["id"]] = (manifest["version"], metadata(source))

    result = []
    for plugin in catalog["plugins"]:
        if plugin.get("withdrawn"):
            continue
        manifest = published_manifest(plugin, dist)
        version, notes = sources.get(plugin["id"], (None, {}))
        package = {k: plugin[k] for k in ("id", "name", "version", "size", "sha256")}
        package.update(
            url=https(plugin["url"]),
            languages=plugin.get("languages") or sorted({s["language"].lower() for s in manifest["sources"]}),
            ratings=sorted({s["rating"] for s in manifest["sources"]}),
            network=manifest["network"],
            summary=plugin.get("summary") or notes.get("summary", ""),
            changelog=plugin.get("changelog") or notes.get("changelog", ""),
            notesVersion=plugin["version"] if plugin.get("changelog") else version,
        )
        result.append(package)
    return result


def build_portal(base_url=None):
    config = read_json(ROOT / "catalog_config.json")
    registry, snapshots = load_portal(ROOT)
    dist = ROOT / "dist"
    if any((dist / name).is_symlink() for name in ("catalog.json", "index.html", "plugins")):
        raise ValueError("发布产物不能是符号链接")
    catalog, fingerprint = read_catalog(dist / "catalog.json")
    url = https((base_url or config["baseUrl"]).rstrip("/") + "/catalog.json")
    link = "superxd-manga://add-repo?url=" + quote(url, safe="") + "&fingerprint=" + fingerprint
    if len(link) > 4096:
        raise ValueError("添加链接超过 4096 字符")
    # 目录与更新说明均为外部文本。HTML 属性转义，内联数据禁止闭合 script。
    edu = next(module for module in registry["modules"] if module["id"] == "edu")
    values = {
        "title": html.escape(registry["siteName"]),
        "tagline": html.escape(registry["tagline"]),
        "registry": inline_json(registry),
        "snapshots": inline_json(snapshots),
        "edu-prompts": inline_json(read_json(TEMPLATES / "edu-prompts.json")),
        "edu-repo": html.escape(edu["repoUrl"]),
        "edu-catalog": html.escape(edu["catalogUrl"]),
        "edu-docs": html.escape(edu["docsUrl"]),
        "catalog": html.escape(url),
        "link": html.escape(link),
        "fingerprint": " ".join(re.findall(r".{8}", fingerprint)),
        "version": str(int(catalog["version"])),
        "packages": inline_json(entries(catalog, dist)),
    }
    for file in ("site.css", "site.js", "hero.svg", "icons.svg", "hero-edu.svg",
                 "hero-ecosystem.svg", "edu-guide.html"):
        path = TEMPLATES / file
        if path.is_symlink():
            raise ValueError("门户模板不能是符号链接")
        values[file] = path.read_text(encoding="utf-8").strip()
    template = (TEMPLATES / "index.html").read_text(encoding="utf-8")
    page = re.sub(r"\{\{([a-z.-]+)\}\}", lambda m: values[m[1]], template)
    (dist / "index.html").write_text(page, encoding="utf-8")
    print(f"已生成 dist/index.html（目录 v{catalog['version']}）")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default=os.getenv("MANGA_BASE_URL"))
    parser.add_argument("--metadata", metavar="目录名", help="仅为指定图源生成同名 .meta.json")
    args = parser.parse_args()
    if (ROOT / "sources").is_symlink() or (ROOT / "dist").is_symlink():
        raise ValueError("图源与发布目录不能是符号链接")
    if args.metadata is not None:
        source = ROOT / "sources" / args.metadata
        if source.name.startswith(".") or source.name != args.metadata or source.is_symlink() or not source.is_dir():
            raise ValueError("无效的图源目录名")
        target = ROOT / "build/packages" / (source.name + ".meta.json")
        if (ROOT / "build").is_symlink() or target.parent.is_symlink() or target.is_symlink():
            raise ValueError("构建路径不能是符号链接")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(json.dumps(metadata(source), ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"已生成 {target.name}")
    else:
        build_portal(args.base_url)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, BadZipFile) as error:
        raise SystemExit(f"门户构建失败，{error}") from error

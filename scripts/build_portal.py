#!/usr/bin/env python3
"""将已验签的漫画目录与注册表中的本地快照离线渲染为单文件插件中心。"""

import argparse
import base64
import hashlib
import html
import io
import json
import os
from pathlib import Path
import re
from urllib.parse import quote, urljoin
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

if __package__:
    from .check_structure import ICON_LIMIT, ICON_NAMES, load_portal, parse_changelog, read_source_icon, validate_icon
    from .portal_data import https, loads_json, read_json
else:
    from check_structure import ICON_LIMIT, ICON_NAMES, load_portal, parse_changelog, read_source_icon, validate_icon
    from portal_data import https, loads_json, read_json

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


def packed_icon(pkg):
    names = pkg.namelist()
    if (names[:3] != ["manifest.json", "index.js", "LICENSE"]
            or (len(names) > 3 and (len(names) != 4 or names[3] not in ICON_NAMES))
            or pkg.getinfo("manifest.json").file_size > 65536):
        raise ValueError("扩展包结构不符")
    if len(names) == 3:
        return None
    info = pkg.getinfo(names[3])
    if info.file_size > ICON_LIMIT or info.compress_type not in (ZIP_STORED, ZIP_DEFLATED):
        raise ValueError("包内图标大小或压缩方式无效")
    data = pkg.read(info)
    validate_icon(info.filename, data)
    return info.filename, data


def package_bytes(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError("扩展包须为普通文件")
    with path.open("rb") as package:
        data = package.read(1024 * 1024 + 1)
    if len(data) > 1024 * 1024:
        raise ValueError("扩展包超过 1 MiB")
    return data


def check_packed_icon(source, path):
    # 签发前挡住仍会忽略图标的旧版 SDK，并绑定本次实际检查的包摘要。
    data = package_bytes(path)
    with ZipFile(io.BytesIO(data)) as pkg:
        if packed_icon(pkg) != read_source_icon(source, required=True):
            raise ValueError("扩展包与源码图标不符，请核对打包工具")
    return hashlib.sha256(data).hexdigest()


def published_plugin(plugin, dist):
    # 预览时源码可能领先于目录。权限以下载包为准，绝不执行包内代码。
    sha = plugin["sha256"]
    if not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("目录含无效 SHA-256")
    path = dist / "plugins" / (sha + ".sxdmanga")
    data = package_bytes(path)
    if len(data) != plugin["size"]:
        raise ValueError(f"{path.name} 文件或大小不符")
    if hashlib.sha256(data).hexdigest() != sha:
        raise ValueError(f"{path.name} 摘要不符")
    with ZipFile(io.BytesIO(data)) as pkg:
        icon = packed_icon(pkg)
        manifest = loads_json(pkg.read("manifest.json"))
    if any(manifest[k] != plugin[k] for k in ("id", "version")):
        raise ValueError(f"{path.name} 标识或版本与目录不一致")
    return manifest, icon


def portal_icon(plugin, dist, icon, source, require_icons):
    if icon is None:
        if require_icons or "iconUrl" in plugin or "iconSha256" in plugin:
            raise ValueError("扩展包缺少图标")
        # 旧目录预览只用同标识的本机资源，绝不伪造签名字段或联网取图。
        icon = read_source_icon(source, required=False) if source else None
        if icon is None:
            return None
    else:
        name, data = icon
        digest = hashlib.sha256(data).hexdigest()
        filename = digest + Path(name).suffix
        expected_url = urljoin(https(plugin["url"]), "../icons/" + filename)
        if plugin.get("iconSha256") != digest or plugin.get("iconUrl") != expected_url:
            raise ValueError("图标地址或摘要与目录不符")
        path = dist / "icons" / filename
        if (path.parent.is_symlink() or path.is_symlink() or not path.is_file()
                or path.stat().st_size != len(data) or path.read_bytes() != data):
            raise ValueError("发布图标与扩展包不符")
    name, data = icon
    return f"data:image/{name.split('.')[1]};base64," + base64.b64encode(data).decode("ascii")


def entries(catalog, dist, *, require_icons=False):
    sources = {}
    for source in sorted((ROOT / "sources").iterdir()):
        if source.is_symlink() or (source / "manifest.json").is_symlink():
            raise ValueError("图源或清单不能是符号链接")
        if source.is_dir():
            manifest = read_json(source / "manifest.json")
            sources[manifest["id"]] = (manifest["version"], metadata(source), source)

    result = []
    for plugin in catalog["plugins"]:
        if plugin.get("withdrawn"):
            continue
        manifest, icon = published_plugin(plugin, dist)
        version, notes, source = sources.get(plugin["id"], (None, {}, None))
        package = {k: plugin[k] for k in ("id", "name", "version", "size", "sha256")}
        package.update(
            url=https(plugin["url"]),
            iconData=portal_icon(plugin, dist, icon, source, require_icons),
            languages=plugin.get("languages") or sorted({s["language"].lower() for s in manifest["sources"]}),
            ratings=sorted({s["rating"] for s in manifest["sources"]}),
            network=manifest["network"],
            summary=plugin.get("summary") or notes.get("summary", ""),
            changelog=plugin.get("changelog") or notes.get("changelog", ""),
            notesVersion=plugin["version"] if plugin.get("changelog") else version,
        )
        result.append(package)
    return result


def build_portal(base_url=None, *, require_icons=False):
    config = read_json(ROOT / "catalog_config.json")
    registry, snapshots = load_portal(ROOT)
    dist = ROOT / "dist"
    if any((dist / name).is_symlink() for name in ("catalog.json", "index.html", "plugins", "icons")):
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
        "packages": inline_json(entries(catalog, dist, require_icons=require_icons)),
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
    parser.add_argument("--require-icons", action="store_true", help="正式签发要求包和发布目录均包含图标")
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
        fields = metadata(source)
        if args.require_icons:
            fields["sha256"] = check_packed_icon(source, target.parent / (source.name + ".sxdmanga"))
        target.write_text(json.dumps(fields, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(f"已生成 {target.name}")
    else:
        build_portal(args.base_url, require_icons=args.require_icons)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, BadZipFile) as error:
        raise SystemExit(f"门户构建失败，{error}") from error

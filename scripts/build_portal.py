#!/usr/bin/env python3
"""将漫画目录、可选的动漫签名目录与本地快照离线渲染为单文件插件中心。"""

import argparse
import base64
from datetime import datetime, timedelta, timezone
import hashlib
import html
import io
import json
import os
from pathlib import Path
import re
from stat import S_ISLNK
import subprocess
from tempfile import TemporaryDirectory
from urllib.parse import quote, urljoin
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile

if __package__:
    from .check_structure import ICON_LIMIT, ICON_NAMES, load_portal, parse_changelog, read_source_icon, validate_icon
    from .check_structure import (valid_anime_id, valid_number, validate_anime_config,
                                  validate_anime_manifest, validate_anime_metadata)
    from .portal_data import check_sensitive, https, loads_json, read_json
else:
    from check_structure import ICON_LIMIT, ICON_NAMES, load_portal, parse_changelog, read_source_icon, validate_icon
    from check_structure import (valid_anime_id, valid_number, validate_anime_config,
                                 validate_anime_manifest, validate_anime_metadata)
    from portal_data import check_sensitive, https, loads_json, read_json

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


def read_anime_catalog(path):
    # 离线核验单一签名和域。公钥来自第三方信封，身份仍需用户通过独立渠道确认。
    if not path.is_file() or path.stat().st_size > 2 << 20:
        raise ValueError("动漫目录须为不超过 2 MiB 的普通文件")
    envelope = read_json(path)

    def field(value):
        data = decode(value)
        if base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii") != value:
            raise ValueError("动漫签名信封编码无效")
        return data

    try:
        signer, = envelope["signers"]
        signature, = envelope["signatures"]
        if (set(envelope) != {"signed", "signatures", "signers"}
                or set(signer) != {"keyId", "publicKey"} or set(signature) != {"keyId", "sig"}):
            raise ValueError
        key_id = signer["keyId"]
        key = field(signer["publicKey"])
        sig = field(signature["sig"])
        payload = field(envelope["signed"])
        if (not re.fullmatch(r"[a-z0-9][a-z0-9._-]{0,31}", key_id) or key_id != signature["keyId"]
                or len(key) != 32 or len(sig) != 64 or not 0 < len(payload) <= 1 << 20):
            raise ValueError
    except (TypeError, ValueError, KeyError) as exc:
        raise ValueError("动漫目录须有唯一有效的第三方签名与公钥") from exc

    with TemporaryDirectory() as temp:
        folder = Path(temp)
        # DER SubjectPublicKeyInfo 的 Ed25519 固定前缀，后接原始 32 字节公钥。
        (folder / "public.der").write_bytes(bytes.fromhex("302a300506032b6570032100") + key)
        (folder / "signature").write_bytes(sig)
        (folder / "message").write_bytes(b"SXD1-animeplugin\n" + payload)
        try:
            subprocess.run(
                ["openssl", "pkeyutl", "-verify", "-rawin", "-pubin", "-keyform", "DER",
                 "-inkey", "public.der", "-sigfile", "signature", "-in", "message"],
                cwd=folder, check=True, timeout=10, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
        except (OSError, subprocess.SubprocessError) as exc:
            raise ValueError("动漫目录验签失败，请核对签名、签名域和 OpenSSL 版本") from exc
    catalog = loads_json(payload)
    check_sensitive(catalog)
    return catalog, signer, hashlib.sha256(key).hexdigest().upper()


def metadata(source):
    path = source / "changelog.md"
    if source.is_symlink() or path.is_symlink():
        raise ValueError("图源或更新说明不能是符号链接")
    info, update = parse_changelog(path.read_text(encoding="utf-8"))
    return {"summary": info, "changelog": update}


def packed_icon(pkg, *, anime=False):
    names = pkg.namelist()
    expected = ["manifest.json", "LICENSE", "index.js"] if anime else ["manifest.json", "index.js", "LICENSE"]
    if (names[:3] != expected
            or (len(names) > 3 and (len(names) != 4 or names[3] not in ICON_NAMES))
            or pkg.getinfo("manifest.json").file_size > 65536):
        raise ValueError("扩展包结构不符")
    if anime and any(S_ISLNK(item.external_attr >> 16) or item.compress_type != ZIP_STORED
                     or item.flag_bits & 1 or not 0 < item.file_size <= 1 << 20 for item in pkg.infolist()):
        raise ValueError("动漫包须以不压缩方式存放非空普通文件")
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


def published_plugin(plugin, dist, *, anime=False):
    # 预览时源码可能领先于目录。权限以下载包为准，绝不执行包内代码。
    sha = plugin["sha256"]
    if not re.fullmatch("[0-9a-f]{64}", sha):
        raise ValueError("目录含无效 SHA-256")
    path = dist / "plugins" / (sha + (".sxdanime" if anime else ".sxdmanga"))
    data = package_bytes(path)
    if len(data) != plugin["size"]:
        raise ValueError(f"{path.name} 文件或大小不符")
    if hashlib.sha256(data).hexdigest() != sha:
        raise ValueError(f"{path.name} 摘要不符")
    with ZipFile(io.BytesIO(data)) as pkg:
        icon = packed_icon(pkg, anime=anime)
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
    return inline_icon(icon)


def inline_icon(icon):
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


def anime_entries(plugins, dist, catalog_url):
    # 同一标识至多一个在架版本。吊销记录会跨目录保留，不能被同版或更旧条目覆盖。
    current, withdrawn, seen = {}, {}, set()
    if not isinstance(plugins, list) or len(plugins) > 200:
        raise ValueError("动漫目录条目数量无效")
    for plugin in plugins:
        ident, version = plugin["id"], plugin["version"]
        if (not valid_anime_id(ident) or not valid_number(version)
                or (ident, version) in seen or type(plugin.get("withdrawn", False)) is not bool):
            raise ValueError("动漫扩展标识、版本或下架状态无效")
        seen.add((ident, version))
        if plugin.get("withdrawn"):
            withdrawn[ident] = max(withdrawn.get(ident, 0), version)
        elif ident in current:
            raise ValueError("动漫目录存在重复在架扩展")
        else:
            current[ident] = plugin

    result = []
    for ident, plugin in current.items():
        if plugin["version"] <= withdrawn.get(ident, 0):
            raise ValueError("动漫在架扩展版本不得低于撤回版本")
        expected_url = urljoin(catalog_url, "plugins/" + plugin["sha256"] + ".sxdanime")
        if https(plugin["url"]) != expected_url or type(plugin["size"]) is not int:
            raise ValueError("动漫包大小或下载地址与仓库不符")
        manifest, icon = published_plugin(plugin, dist, anime=True)
        validate_anime_manifest(manifest)
        fields = ("name", "minAppBuild", "lang", "maxContentRating")
        if type(plugin["minAppBuild"]) is not int or any(plugin[key] != manifest[key] for key in fields):
            raise ValueError("动漫清单与目录声明不符")
        validate_anime_metadata({key: plugin[key] for key in ("summary", "changelog", "semver") if key in plugin})
        result.append({
            **{field: plugin[field] for field in ("id", "version", "size", "sha256", *fields)},
            "downloadUrl": expected_url,
            "iconData": portal_icon(plugin, dist, icon, None, False),
            "network": manifest["network"],
            "capabilities": manifest["capabilities"],
            "semver": plugin.get("semver", ""),
            "description": plugin.get("summary", ""),
            "changelog": plugin.get("changelog", ""),
        })
    return result


def anime_snapshot(module, snapshot, dist):
    path = dist / "catalog.json"
    if dist.is_symlink() or any((dist / item).is_symlink() for item in ("catalog.json", "plugins", "icons")):
        raise ValueError("动漫发布目录与产物不能是符号链接")
    if dist.exists() and not dist.is_dir():
        raise ValueError("动漫发布目录路径被普通文件占用")
    if not path.exists():
        return snapshot
    config = read_json(ROOT / "anime/catalog_config.json")
    validate_anime_config(config, module)
    catalog, signer, fingerprint = read_anime_catalog(path)
    try:
        if (not isinstance(catalog, dict) or type(catalog.get("format")) is not int
                or catalog["format"] != 1 or catalog["repoId"] != config["repoId"]):
            raise ValueError("动漫目录格式或仓库标识不符")
        # 预览时配置版本可能领先于线上目录，使用已签名载荷中的版本和时间。
        fields = ("repoId", "version", "publishedAt", "expiresAt", "name", "website")
        release = {key: catalog[key] for key in fields if key in catalog}
        times = validate_anime_config({**release, "baseUrl": config["baseUrl"]}, module)
        now = datetime.now(timezone.utc)
        if times[0] > now + timedelta(minutes=5) or len(times) == 2 and times[1] <= now:
            raise ValueError("动漫目录尚未生效或已过期")
        url = module["catalogUrl"]
        plugins = anime_entries(catalog["plugins"], dist, url)
    except (KeyError, TypeError, AttributeError, BadZipFile) as exc:
        raise ValueError("动漫签名目录或包结构无效") from exc
    link = "superxd-plugins://add-repo?module=anime&url=" + quote(url, safe="") + "&fingerprint=" + fingerprint
    if len(link) > 4096:
        raise ValueError("动漫添加链接超过 4096 字符")
    return {
        **snapshot, "catalogVersion": catalog["version"], "publishedAt": catalog["publishedAt"],
        "repoId": catalog["repoId"], "name": catalog.get("name", catalog["repoId"]),
        "keyId": signer["keyId"], "publicKey": signer["publicKey"],
        "fingerprint": fingerprint, "addLink": link, "plugins": plugins,
    }


def build_portal(base_url=None, *, require_icons=False):
    config = read_json(ROOT / "catalog_config.json")
    registry, snapshots = load_portal(ROOT)
    dist = ROOT / "dist"
    if dist.is_symlink() or any((dist / name).is_symlink() for name in ("catalog.json", "index.html", "plugins", "icons")):
        raise ValueError("发布产物不能是符号链接")
    catalog, fingerprint = read_catalog(dist / "catalog.json")
    url = https((base_url or config["baseUrl"]).rstrip("/") + "/catalog.json")
    link = "superxd-manga://add-repo?url=" + quote(url, safe="") + "&fingerprint=" + fingerprint
    if len(link) > 4096:
        raise ValueError("添加链接超过 4096 字符")
    # 目录与更新说明均为外部文本。HTML 属性转义，内联数据禁止闭合 script。
    edu = next(module for module in registry["modules"] if module["id"] == "edu")
    anime = next(module for module in registry["modules"] if module["id"] == "anime")
    snapshots["anime"] = anime_snapshot(anime, snapshots["anime"], dist / "anime")
    values = {
        "title": html.escape(registry["siteName"]),
        "avatar": inline_icon(read_source_icon(TEMPLATES, required=True)),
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
    for file in ("site.css", "site.js", "hero.svg", "icons.svg", "hero-edu.svg", "hero-anime.svg",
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

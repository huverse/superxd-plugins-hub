#!/usr/bin/env python3
"""只读同步教务清单，在线时另核对官方目录签名、包摘要及实际发布的清单。"""

import argparse
import base64
from datetime import datetime
import hashlib
from io import BytesIO
import json
from pathlib import Path
import re
from stat import S_ISLNK
from tempfile import NamedTemporaryFile
from urllib.parse import urljoin
from urllib.request import HTTPRedirectHandler, build_opener
from zipfile import BadZipFile, ZipFile

if __package__:
    from .portal_data import check_sensitive, https, loads_json, read_json
else:
    from portal_data import check_sensitive, https, loads_json, read_json

ROOT = Path(__file__).resolve().parents[1]
REPO_URL = "https://github.com/huverse/superxd-edu-plugins"
CATALOG_URL = "https://huverse.github.io/superxd-edu-plugins/edu/catalog.json"
# 与 SuperXD lib/device/signed_content.dart 的教务签名域及专用公钥一致。
EDU_KEYS = {"eduplugin-2026-12": "qR6Smg7_bq8cVuDt39L0izPDaWLI85SqozVkxP3tk0g"}
MANIFEST_LIMIT = 64 * 1024
PACKAGE_LIMIT = 1024 * 1024
CATALOG_LIMIT = (1024 * 1024 * 4 + 2) // 3 + 4096
RELEASE_FIELDS = ("sha256", "file", "size", "downloadUrl")


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise ValueError("教务同步不接受重定向")


def fetch(url, limit):
    with build_opener(NoRedirect).open(https(url), timeout=15) as response:
        data = response.read(limit + 1)
        if response.status != 200 or not data or len(data) > limit:
            raise ValueError("教务响应状态或大小无效")
        return data


def decode(value):
    if not re.fullmatch("[a-zA-Z0-9_-]+", value):
        raise ValueError("教务签名信封编码无效")
    return base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))


def official_catalog(url):
    # 构建、结构检查、离线同步都不需要安装此依赖。
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey
    except ImportError as error:
        raise ValueError("在线同步须安装 Python cryptography 以核验教务目录") from error
    envelope = loads_json(fetch(url, CATALOG_LIMIT))
    payload = decode(envelope["signed"])
    if not isinstance(envelope["signatures"], list) or not 1 <= len(envelope["signatures"]) <= 4:
        raise ValueError("教务签名列表无效")
    for signature in envelope["signatures"]:
        key_id = signature["keyId"]
        if key_id not in EDU_KEYS:
            continue
        key = Ed25519PublicKey.from_public_bytes(decode(EDU_KEYS[key_id]))
        try:
            key.verify(decode(signature["sig"]), b"SXD1-eduplugin\n" + payload)
        except InvalidSignature:
            continue
        catalog = loads_json(payload)
        if catalog["format"] != 1:
            raise ValueError("教务目录格式不支持")
        return catalog, key_id
    raise ValueError("官方教务目录 Ed25519 验签失败")


def verify_package(release, manifest):
    data = fetch(release["downloadUrl"], release["size"])
    if len(data) != release["size"] or hashlib.sha256(data).hexdigest() != release["sha256"]:
        raise ValueError("教务包大小或 SHA-256 与目录不符")
    with ZipFile(BytesIO(data)) as package:
        if (any(S_ISLNK(item.external_attr >> 16) for item in package.infolist())
                or package.namelist().count("manifest.json") != 1
                or package.getinfo("manifest.json").file_size > MANIFEST_LIMIT
                or loads_json(package.read("manifest.json")) != manifest):
            raise ValueError("已发布教务包清单与本地不符，请核对版本与权限")


def index_by_id(items):
    if not isinstance(items, list):
        raise ValueError("教务插件或学校列表无效")
    result = {item["id"]: item for item in items}
    if len(result) != len(items):
        raise ValueError("教务插件或学校 id 重复")
    return result


def require_text(*fields):
    if not all(isinstance(value, str) and value.strip() for value in fields):
        raise ValueError("教务文本字段无效")


def validate_release(plugin):
    digest = plugin["sha256"]
    if not isinstance(digest, str) or not re.fullmatch("[0-9a-f]{64}", digest):
        raise ValueError("教务 SHA-256 无效")
    if (plugin["file"] != digest + ".sxdedu" or type(plugin["size"]) is not int
            or not 0 < plugin["size"] <= PACKAGE_LIMIT
            or https(plugin["downloadUrl"]) != urljoin(CATALOG_URL, "plugins/" + plugin["file"])):
        raise ValueError("教务文件名、体积或下载地址无效")


def validate_plugin(plugin):
    require_text(*(plugin[field] for field in ("id", "name", "description", "version", "system", "systemName", "license")))
    if (not re.fullmatch(r"(?!builtin\.)[a-z][a-z0-9]*(?:\.[a-z][a-z0-9-]*){1,4}", plugin["id"])
            or not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", plugin["version"])
            or not re.fullmatch("[a-z0-9_]{2,32}", plugin["system"])
            or type(plugin["minAppBuild"]) is not int or plugin["minAppBuild"] < 0
            or type(plugin["customAddress"]) is not bool or plugin["kind"] != "script"
            or type(plugin["apiVersion"]) is not int or plugin["apiVersion"] != 1):
        raise ValueError("教务插件 id、系统、最低构建号、类型或版本无效")
    https(plugin["repository"])
    https(plugin["addressExample"])
    if https(plugin["sourceUrl"]) != f"{REPO_URL}/tree/main/plugins/{plugin['id']}":
        raise ValueError("教务源码地址与插件不一致")
    if not isinstance(plugin["maintainers"], list) or not plugin["maintainers"]:
        raise ValueError("缺少教务插件维护者")
    for maintainer in plugin["maintainers"]:
        require_text(maintainer["name"])
    capabilities = plugin["capabilities"]
    if (not isinstance(capabilities, list) or not {"password", "profile", "terms"} <= set(capabilities)
            or not set(capabilities) <= {"password", "captcha", "profile", "terms", "schedule", "bells", "grades"}):
        raise ValueError("教务能力列表无效")
    for school in index_by_id(plugin["schools"]).values():
        require_text(school["name"], school["origin"])
        if not re.fullmatch("[a-z0-9-]{1,40}", school["id"]) or not isinstance(school["aliases"], list):
            raise ValueError("高校 id 或别名无效")
        if not isinstance(school["options"], dict) or not all(isinstance(s, str) for s in school["options"].values()):
            raise ValueError("高校配置无效")
        require_text(*school["aliases"])
        if school["initials"] is not None and not re.fullmatch("[a-z]{1,40}", school["initials"]):
            raise ValueError("高校首字母无效")
        # 仅学校地址可兼容 HTTP，沿用同一套主机、路径、凭据检查，原值留作纯文本。
        https(re.sub("^http://", "https://", school["origin"]))
    if not isinstance(plugin["network"], list) or not plugin["network"]:
        raise ValueError("缺少教务网络权限")
    for rule in plugin["network"]:
        if rule["origin"] != "$school":
            https(rule["origin"])
        prefix = rule["pathPrefix"]
        if (not prefix.startswith("/") or re.search(r"[\\?#\x00-\x20\x7f]", prefix) or ".." in prefix.split("/")
                or not isinstance(rule["methods"], list) or not rule["methods"] or not set(rule["methods"]) <= {"GET", "POST"}
                or not isinstance(rule["purposes"], list) or not rule["purposes"] or not set(rule["purposes"]) <= {"auth", "query"}):
            raise ValueError("教务路径、方法或用途无效")


def validate_snapshot(snapshot):
    check_sensitive(snapshot)
    try:
        if https(snapshot["catalogUrl"]) != CATALOG_URL or https(snapshot["repoUrl"]) != REPO_URL:
            raise ValueError("教务仓库地址不符")
        if not isinstance(snapshot["builtinSystems"], list) or not snapshot["builtinSystems"]:
            raise ValueError("缺少内置教务系统说明")
        require_text(*snapshot["builtinSystems"])
        version = snapshot["catalogVersion"]
        if version is None:
            if snapshot["publishedAt"] is not None or snapshot["keyId"] is not None:
                raise ValueError("离线快照不能声明发布时间或签名")
        else:
            published = snapshot["publishedAt"]
            if (type(version) is not int or version < 1 or snapshot["keyId"] not in EDU_KEYS
                    or not re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z", published)):
                raise ValueError("教务目录版本、签名或发布时间无效")
            datetime.fromisoformat(published[:-1] + "+00:00")
        plugins = index_by_id(snapshot["plugins"])
        if not plugins:
            raise ValueError("教务插件列表为空")
        for plugin in plugins.values():
            validate_plugin(plugin)
            if version is not None:
                validate_release(plugin)
            elif any(plugin[field] is not None for field in RELEASE_FIELDS):
                raise ValueError("离线快照不能声明已发布包")
    except (KeyError, TypeError, AttributeError) as error:
        raise ValueError("教务快照字段缺失或类型错误") from error


def read_manifests(edu_repo):
    directory = edu_repo.absolute() / "plugins"
    if directory.is_symlink() or any(parent.is_symlink() for parent in directory.parents):
        raise ValueError("教务仓库与插件目录不能是符号链接")
    manifests = []
    for path in sorted(directory.iterdir()):
        if path.is_symlink() or (path / "manifest.json").is_symlink():
            raise ValueError("教务插件或清单不能是符号链接")
        if path.is_dir():
            file = path / "manifest.json"
            if file.stat().st_size > MANIFEST_LIMIT:
                raise ValueError("教务清单超过 64 KiB")
            manifest = read_json(file)
            if manifest["id"] != path.name:
                raise ValueError("教务插件目录名与清单 id 不符")
            manifests.append(manifest)
    return manifests


def build_snapshot(edu_repo, catalog_url=CATALOG_URL, offline=False):
    https(catalog_url)
    manifests = read_manifests(edu_repo)
    catalog, key_id = ({}, None) if offline else official_catalog(catalog_url)
    releases = index_by_id([entry for entry in catalog.get("plugins", []) if not entry.get("withdrawn")])
    schools = index_by_id([entry for entry in catalog.get("schools", []) if entry["adapterId"] != "builtin.kingo"])
    plugins = []
    for manifest in manifests:
        plugin_id = manifest["id"]
        release = dict.fromkeys(RELEASE_FIELDS)
        if not offline:
            entry = releases.pop(plugin_id, None)
            fields = ("version", "name", "description", "systemName", "minAppBuild", "apiVersion")
            if not entry or any(entry[field] != manifest[field] for field in fields):
                raise ValueError("本地插件与已发布教务目录不一致")
            release = {field: entry[field] for field in ("file", "size", "sha256")}
            release["downloadUrl"] = urljoin(CATALOG_URL, "plugins/" + entry["file"])
            validate_release(release)
            verify_package(release, manifest)
        plugin = {**manifest, **release, "sourceUrl": f"{REPO_URL}/tree/main/plugins/{plugin_id}"}
        for school in plugin["schools"]:
            school["initials"] = None
            if not offline:
                published = schools.pop(f"{plugin_id}:{school['id']}", None)
                if (not published or published["adapterId"] != plugin_id
                        or any(published[field] != school[field] for field in ("origin", "name", "options"))):
                    raise ValueError("本地高校与已发布教务目录不一致")
                school["initials"] = published.get("initials")
                school["aliases"] = list(dict.fromkeys(school["aliases"] + published["aliases"]))
        plugins.append(plugin)
    if releases or schools:
        raise ValueError("已发布教务目录有未同步的插件或高校")
    plugins.sort(key=lambda item: (-len(item["schools"]), not item["customAddress"], item["systemName"]))
    snapshot = {
        "repoUrl": REPO_URL,
        "catalogUrl": CATALOG_URL,
        "catalogVersion": catalog.get("version"),
        "publishedAt": catalog.get("publishedAt"),
        "keyId": key_id,
        "builtinSystems": ["内置青果 Kingo 教务适配"],
        "plugins": plugins,
    }
    validate_snapshot(snapshot)
    return snapshot


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--edu-repo", type=Path, default=ROOT.parent / "superxd-edu-plugins")
    parser.add_argument("--catalog-url", default=CATALOG_URL, help="目录获取地址，快照及包下载仍使用官方地址")
    parser.add_argument("--offline", action="store_true", help="仅读本地清单，发布信息置空")
    args = parser.parse_args()
    output = ROOT / "edu_snapshot.json"
    if output.is_symlink():
        raise ValueError("教务快照不能是符号链接")
    snapshot = build_snapshot(args.edu_repo, args.catalog_url, args.offline)
    stream = NamedTemporaryFile(mode="w", encoding="utf-8", dir=ROOT, delete=False)
    temporary = Path(stream.name)
    try:
        with stream:
            json.dump(snapshot, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
        temporary.chmod(0o644)
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    plugins = snapshot["plugins"]
    print(f"已生成 edu_snapshot.json（{len(plugins)} 套插件，{sum(len(p['schools']) for p in plugins)} 所高校）")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError, BadZipFile) as error:
        raise SystemExit(f"教务同步失败，{error}") from error

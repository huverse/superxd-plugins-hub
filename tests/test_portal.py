"""只使用当前仓库的公开目录与临时副本，覆盖元数据和预览边界。"""

import base64
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

from scripts import build_portal as portal


class PortalTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.dist = self.root / "dist"
        # 动漫目录只在下方的临时副本中按场景签发。
        shutil.copytree(portal.ROOT / "dist", self.dist, ignore=shutil.ignore_patterns("anime"))
        self.demo = portal.ROOT / "anime/examples/synth-anime-demo"
        (self.root / "anime").mkdir()
        shutil.copyfile(portal.ROOT / "anime/catalog_config.json", self.root / "anime/catalog_config.json")
        shutil.copyfile(portal.ROOT / "catalog_config.json", self.root / "catalog_config.json")
        shutil.copyfile(portal.ROOT / "portal_modules.json", self.root / "portal_modules.json")
        registry = json.loads((portal.ROOT / "portal_modules.json").read_text(encoding="utf-8"))
        for module in registry["modules"]:
            if module.get("snapshot"):
                shutil.copyfile(portal.ROOT / module["snapshot"], self.root / module["snapshot"])
        for src in (portal.ROOT / "sources").iterdir():
            target = self.root / "sources" / src.name
            target.mkdir(parents=True)
            for name in ("manifest.json", "changelog.md", *portal.ICON_NAMES):
                if not (src / name).exists():
                    continue
                shutil.copyfile(src / name, target / name)
        root = patch.object(portal, "ROOT", self.root)
        root.start()
        self.addCleanup(root.stop)

    def render_anime(self):
        with redirect_stdout(io.StringIO()):
            portal.build_portal()
        page = (self.dist / "index.html").read_text(encoding="utf-8")
        self.assertEqual(page.count("</script>"), 1)
        return json.loads(page.split("const snapshots = ", 1)[1].split(";\n", 1)[0])["anime"]

    def test_anime_snapshot_is_source_only(self):
        path = self.root / "anime_snapshot.json"
        snapshot = portal.read_json(path)
        self.assertEqual(self.render_anime(), snapshot)
        self.assertEqual(snapshot["plugins"], [])
        self.assertFalse({"fingerprint", "addLink", "catalogVersion"} & snapshot.keys())
        for changes in ({"downloadUrl": "https://example.invalid/demo.sxdanime"},
                        {"sourceUrl": "http://example.invalid/demo"}, {"sourceUrl": "https://example.invalid/other"},
                        {"studentId": 1}, {"sha256": "0" * 64}):
            with self.subTest(field=next(iter(changes))), self.assertRaises(ValueError):
                path.write_text(json.dumps({**snapshot, "example": {**snapshot["example"], **changes}}))
                portal.load_portal(self.root)
        path.write_text(json.dumps({**snapshot, "plugins": [snapshot["example"]]}))
        with self.assertRaises(ValueError):
            portal.load_portal(self.root)

    def sign_anime(self, plugins, domain=b"SXD1-animeplugin\n"):
        def encode(data):
            return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")

        config = portal.read_json(self.root / "anime/catalog_config.json")
        catalog = dict(format=1, repoId=config["repoId"], version=1, publishedAt="2026-01-01T00:00:00Z",
                       plugins=plugins)
        payload = json.dumps(catalog).encode()
        with tempfile.TemporaryDirectory(dir="/tmp") as temp:
            key = Path(temp) / "key.der"
            message = Path(temp) / "message"
            message.write_bytes(domain + payload)
            subprocess.run(["openssl", "genpkey", "-algorithm", "Ed25519", "-outform", "DER", "-out", key],
                           check=True, timeout=10)
            public = subprocess.check_output(["openssl", "pkey", "-in", key, "-inform", "DER",
                                              "-pubout", "-outform", "DER"], timeout=10)[-32:]
            signature = subprocess.check_output(["openssl", "pkeyutl", "-sign", "-rawin", "-keyform", "DER",
                                                 "-inkey", key, "-in", message], timeout=10)
        envelope = dict(signed=encode(payload), signatures=[dict(keyId="demo", sig=encode(signature))],
                        signers=[dict(keyId="demo", publicKey=encode(public))])
        path = self.dist / "anime/catalog.json"
        path.parent.mkdir(exist_ok=True)
        path.write_text(json.dumps(envelope), encoding="utf-8")
        return hashlib.sha256(public).hexdigest().upper()

    def test_anime_signature_rejects_manga_domain_and_tampering(self):
        self.sign_anime([], domain=b"SXD1-mangaplugin\n")
        with self.assertRaisesRegex(ValueError, "验签"):
            self.render_anime()
        fingerprint = self.sign_anime([])
        self.assertEqual(self.render_anime()["fingerprint"], fingerprint)
        path = self.dist / "anime/catalog.json"
        envelope = portal.read_json(path)
        for record in (envelope, envelope["signers"][0], envelope["signatures"][0]):
            record["privateKey"] = None
            path.write_text(json.dumps(envelope), encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "签名"):
                self.render_anime()
            del record["privateKey"]
        modified = portal.decode(envelope["signed"]) + b" "
        envelope["signed"] = base64.urlsafe_b64encode(modified).rstrip(b"=").decode("ascii")
        path.write_text(json.dumps(envelope), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "验签"):
            self.render_anime()

    def test_anime_signed_catalog_package_icon_and_withdrawal(self):
        dist = self.dist / "anime"
        config = portal.read_json(self.root / "anime/catalog_config.json")
        manifest = portal.read_json(self.demo / "manifest.json")
        fields = ("id", "name", "version", "lang", "maxContentRating", "minAppBuild")
        plugin = {field: manifest[field] for field in fields}
        archive = io.BytesIO()
        with ZipFile(archive, "w") as package:
            for name in ("manifest.json", "LICENSE", "index.js", "icon.png"):
                package.write(self.demo / name, name)
        data = archive.getvalue()
        icon = (self.demo / "icon.png").read_bytes()
        plugin.update(semver="1.0.0", size=len(data), sha256=hashlib.sha256(data).hexdigest(),
                      iconSha256=hashlib.sha256(icon).hexdigest(), **portal.metadata(self.demo))
        package_path = dist / "plugins" / (plugin["sha256"] + ".sxdanime")
        icon_path = dist / "icons" / (plugin["iconSha256"] + ".png")
        for path, content, field in ((package_path, data, "url"), (icon_path, icon, "iconUrl")):
            path.parent.mkdir(parents=True)
            path.write_bytes(content)
            plugin[field] = config["baseUrl"] + "/" + path.relative_to(dist).as_posix()
        fingerprint = self.sign_anime([plugin, dict(id="invalid.example.old", version=1, withdrawn=True)])
        snapshot = self.render_anime()
        self.assertEqual(snapshot["fingerprint"], fingerprint)
        self.assertEqual(snapshot["repoId"], config["repoId"])
        self.assertEqual(snapshot["publicKey"], portal.read_json(dist / "catalog.json")["signers"][0]["publicKey"])
        self.assertEqual(snapshot["keyId"], "demo")
        link = urlsplit(snapshot["addLink"])
        self.assertEqual((link.scheme, link.netloc), ("superxd-plugins", "add-repo"))
        self.assertEqual(parse_qs(link.query), {"module": ["anime"], "url": [config["baseUrl"] + "/catalog.json"],
                                                "fingerprint": [fingerprint]})
        item, = snapshot["plugins"]
        self.assertEqual(item["downloadUrl"], plugin["url"])
        self.assertEqual(item["network"], manifest["network"])
        self.assertEqual(item["description"], plugin["summary"])
        self.assertEqual(item["changelog"], plugin["changelog"])
        self.assertEqual(base64.b64decode(item["iconData"].split(",")[1]), icon)
        for path in (package_path, icon_path):
            original = path.read_bytes()
            path.write_bytes(bytes(len(original)))
            with self.subTest(file=path.name), self.assertRaises(ValueError):
                self.render_anime()
            path.write_bytes(original)
        for changes in ({"url": plugin["url"].replace("/anime/", "/")}, {"minAppBuild": False},
                        {"semver": "01.0.0"}, {"changelog": "更新 </script>"}):
            with self.subTest(field=next(iter(changes))):
                self.sign_anime([{**plugin, **changes}])
                with self.assertRaises(ValueError):
                    self.render_anime()

    def build_plugin(self, source, *, icon=True):
        archive = io.BytesIO()
        with ZipFile(archive, "w", ZIP_DEFLATED) as package:
            package.write(source / "manifest.json", "manifest.json")
            package.writestr("index.js", "// offline test")
            package.writestr("LICENSE", "MIT")
            if icon:
                package.write(source / "icon.png", "icon.png")
        data = archive.getvalue()
        sha = hashlib.sha256(data).hexdigest()
        filename = sha + ".sxdmanga"
        path = self.dist / "plugins" / filename
        path.write_bytes(data)
        manifest = portal.read_json(source / "manifest.json")
        plugin = {key: manifest[key] for key in ("id", "name", "version")}
        base = "https://repo.example.org/hub/"
        plugin.update(sha256=sha, size=len(data), url=base + "plugins/" + filename)
        if icon:
            digest = hashlib.sha256((source / "icon.png").read_bytes()).hexdigest()
            relative = "icons/" + digest + ".png"
            (self.dist / "icons").mkdir(exist_ok=True)
            shutil.copyfile(source / "icon.png", self.dist / relative)
            plugin.update(iconUrl=base + relative, iconSha256=digest)
        return plugin, path

    def test_embedded_icons_match_all_sources_and_public_files(self):
        sources = sorted((self.root / "sources").iterdir())
        plugins = [self.build_plugin(source)[0] for source in sources]
        catalog = {"version": 1, "plugins": plugins}
        with patch.object(portal, "read_catalog", return_value=(catalog, "A" * 64)), redirect_stdout(io.StringIO()):
            portal.build_portal(require_icons=True)
        page = (self.dist / "index.html").read_text(encoding="utf-8")
        packages = json.loads(page.split("const packages = ", 1)[1].split(";\n", 1)[0])
        self.assertEqual(len(packages), len(sources))
        self.assertNotRegex(page, r'<symbol id="(?:bun|cat|hipmh?|frog)"')
        self.assertIn('<img class="logo"', page)
        for package, source in zip(packages, sources):
            prefix, data = package["iconData"].split(",")
            self.assertEqual(prefix, "data:image/png;base64")
            self.assertEqual(base64.b64decode(data, validate=True), (source / "icon.png").read_bytes())

    def test_icon_mismatch_and_legacy_preview(self):
        source = self.root / "sources" / "copymanga"
        plugin, path = self.build_plugin(source, icon=False)
        catalog = {"plugins": [plugin]}
        self.assertTrue(portal.entries(catalog, self.dist)[0]["iconData"].startswith("data:image/png;base64,"))
        with self.assertRaisesRegex(ValueError, "缺少图标"):
            portal.entries(catalog, self.dist, require_icons=True)
        with self.assertRaisesRegex(ValueError, "源码图标不符"):
            portal.check_packed_icon(source, path)
        plugin, path = self.build_plugin(source)
        self.assertEqual(portal.check_packed_icon(source, path), plugin["sha256"])
        for changes in ({"iconSha256": "0" * 64}, {"iconUrl": None}, {"iconUrl": plugin["iconUrl"] + "?query"},
                        {"iconUrl": plugin["iconUrl"].replace("repo.", "foreign.")}):
            with self.assertRaisesRegex(ValueError, "目录不符"):
                portal.entries({"plugins": [{**plugin, **changes}]}, self.dist)
        target = self.dist / "icons" / (plugin["iconSha256"] + ".png")
        target.write_bytes(b"\0" * target.stat().st_size)
        with self.assertRaisesRegex(ValueError, "发布图标"):
            portal.entries({"plugins": [plugin]}, self.dist)
        target.unlink()
        target.symlink_to(source / "icon.png")
        with self.assertRaisesRegex(ValueError, "发布图标"):
            portal.entries({"plugins": [plugin]}, self.dist)

    def test_metadata_without_signing(self):
        source = self.root / "sources" / "copymanga"
        with patch.object(sys, "argv", ["build_portal.py", "--metadata", source.name]), redirect_stdout(io.StringIO()):
            portal.main()
        meta = portal.read_json(self.root / "build/packages/copymanga.meta.json")
        info, update = portal.parse_changelog((source / "changelog.md").read_text(encoding="utf-8"))
        self.assertEqual(meta, {"summary": info, "changelog": update})

    def test_release_metadata_binds_checked_package(self):
        source = self.root / "sources" / "copymanga"
        plugin, path = self.build_plugin(source)
        packages = self.root / "build/packages"
        packages.mkdir(parents=True)
        shutil.copyfile(path, packages / "copymanga.sxdmanga")
        args = ["build_portal.py", "--metadata", source.name, "--require-icons"]
        with patch.object(sys, "argv", args), redirect_stdout(io.StringIO()):
            portal.main()
        meta = portal.read_json(packages / "copymanga.meta.json")
        self.assertEqual(meta, {**portal.metadata(source), "sha256": plugin["sha256"]})
        shutil.copyfile(self.root / "sources/hipmh/icon.png", source / "icon.png")
        with patch.object(sys, "argv", args), self.assertRaisesRegex(ValueError, "源码图标不符"):
            portal.main()

    def test_script_escape_and_url_override(self):
        catalog, fingerprint = portal.read_catalog(self.dist / "catalog.json")
        plugin = next(p for p in catalog["plugins"] if not p.get("withdrawn"))
        plugin["summary"] = "</script><script>alert(1)</script>"
        plugin["changelog"] = "签名目录中的更新说明"
        with patch.object(portal, "read_catalog", return_value=(catalog, fingerprint)), redirect_stdout(io.StringIO()):
            portal.build_portal("https://repo.example.com/release/")
        page = (self.dist / "index.html").read_text(encoding="utf-8")
        self.assertEqual(page.count("</script>"), 1)
        self.assertIn("https%3A%2F%2Frepo.example.com%2Frelease%2Fcatalog.json", page)
        packages = json.loads(page.split("const packages = ", 1)[1].split(";\n", 1)[0])
        self.assertEqual(packages[0]["summary"], plugin["summary"])
        self.assertEqual(packages[0]["changelog"], plugin["changelog"])
        self.assertEqual(packages[0]["notesVersion"], plugin["version"])

    def test_tampered_package(self):
        catalog, _ = portal.read_catalog(self.dist / "catalog.json")
        plugin = next(p for p in catalog["plugins"] if not p.get("withdrawn"))
        path = self.dist / "plugins" / (plugin["sha256"] + ".sxdmanga")
        data = path.read_bytes()
        path.write_bytes(bytes([data[0] ^ 1]) + data[1:])
        with self.assertRaisesRegex(ValueError, "摘要不符"):
            portal.build_portal()

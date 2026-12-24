"""在隔离的仓库副本中检查错误报告，避免改动真实图源。"""

import json
import shutil
import tempfile
import unittest
import zlib
from pathlib import Path

from scripts.check_structure import ICON_LIMIT, check_repository, load_portal, parse_changelog, validate_icon
from scripts.portal_data import read_json


class RepositoryFixture(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.repo = Path(__file__).resolve().parents[1]
        registry, _ = load_portal(cls.repo)
        cls.snapshots = [module["snapshot"] for module in registry["modules"] if "snapshot" in module]

    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=self.repo)
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        (self.root / "examples").mkdir()
        (self.root / "sources").mkdir()
        shutil.copytree(self.repo / "anime/examples", self.root / "anime/examples", symlinks=True)
        shutil.copyfile(self.repo / "anime/catalog_config.json", self.root / "anime/catalog_config.json")
        for name in ("portal_modules.json", *self.snapshots):
            shutil.copyfile(self.repo / name, self.root / name)


class StructureTests(RepositoryFixture):
    def setUp(self):
        super().setUp()
        self.package = self.root / "sources" / "demo"
        shutil.copytree(self.repo / "examples" / "rest-demo", self.package, symlinks=True)
        self.icon = self.package / "icon.png"
        shutil.copyfile(self.repo / "sources" / "copymanga" / "icon.png", self.icon)
        self.assertEqual(check_repository(self.root), [])
        self.manifest = self.package / "manifest.json"

    def test_source_icon(self):
        original = self.icon.read_bytes()
        self.icon.unlink()
        self.assertIn("icon.png", "\n".join(check_repository(self.root)))
        self.icon.symlink_to(self.manifest)
        self.assertIn("符号链接", "\n".join(check_repository(self.root)))
        self.icon.unlink()
        oversized = bytearray(original)
        oversized[16:20] = (1025).to_bytes(4, "big")
        oversized[29:33] = zlib.crc32(oversized[12:29]).to_bytes(4, "big")
        for data in (b"", b"!" + original[1:], original[:-1], original[:100] + b"0" + original[101:],
                     oversized, original.ljust(ICON_LIMIT + 1, b"\0")):
            with self.subTest(length=len(data)):
                self.icon.write_bytes(data)
                self.assertIn("图标", "\n".join(check_repository(self.root)))
        self.icon.write_bytes(original)
        (self.package / "icon.webp").write_bytes(original)
        self.assertIn("仅有一个", "\n".join(check_repository(self.root)))
        self.icon.unlink()
        self.assertIn("WebP", "\n".join(check_repository(self.root)))

    def test_webp_header_and_size(self):
        data = b"RIFF\x12\0\0\0WEBPVP8L\x05\0\0\0\x2f\0\0\0\0\0"
        validate_icon("icon.webp", data)
        for invalid in (data[:-1], data + b"\0", data.replace(b"VP8L", b"????"),
                        data[:21] + b"\0\x04" + data[23:]):
            with self.assertRaises(ValueError):
                validate_icon("icon.webp", invalid)

    def test_static_icons_only(self):
        png = self.icon.read_bytes()
        animation = b"acTL" + (2).to_bytes(4, "big") + bytes(4)
        chunk = (8).to_bytes(4, "big") + animation + zlib.crc32(animation).to_bytes(4, "big")
        with self.assertRaisesRegex(ValueError, "静态图片"):
            validate_icon("icon.png", png[:33] + chunk + png[33:])
        with self.assertRaisesRegex(ValueError, "静态图片"):
            validate_icon("icon.webp", b"RIFF" + (12).to_bytes(4, "little") + b"WEBPANIM" + bytes(4))

    def test_manifest(self):
        original = self.manifest.read_text(encoding="utf-8")
        for field, invalid in [
            ("id", "one"), ("id", "superxd.builtin.demo"), ("id", "org.9bad"),
            ("apiVersion", True), ("apiVersion", 1.0), ("version", "01.2.3"),
            ("version", "1.2.3-01"), ("version", "1.2.3+"),
            ("origin", "http://api.example.com"), ("origin", "https://user@api.example.com"),
            ("origin", "https://api.example.com/path"), ("origin", "https://127.0.0.1"),
            ("origin", "https://bad host.example.com"), ("origin", "https://bad..example.com"),
            ("origin", "https://[invalid"), ("origin", "https://*.example.com"), ("origin", "https://api.example.com:99999"),
            ("allowedHeaders", ["proxy-connection"]), ("allowedHeaders", ["x-forwarded-for"]),
            ("allowedHeaders", [{}]), ("allowedHeaders", ["cookie"]), ("allowedHeaders", ["user-agent", "user-agent"]),
            ("filters", {"unknown": "未知"}), ("preferences", {"extra": "多余"}),
        ]:
            with self.subTest(field=field, value=invalid):
                data = json.loads(original)
                if field in ("filters", "preferences"):
                    data["sources"][0][field][0]["optionLabels"] = invalid
                elif field in ("origin", "allowedHeaders"):
                    data["network"][0][field] = invalid
                else:
                    data[field] = invalid
                self.manifest.write_text(json.dumps(data), encoding="utf-8")
                self.assertTrue(check_repository(self.root))

        data = json.loads(original)
        data["version"] = "1.2.3-rc.1+ci.001"
        self.manifest.write_text(json.dumps(data), encoding="utf-8")
        self.assertEqual(check_repository(self.root), [])
        data["sources"].append(data["sources"][0])
        self.manifest.write_text(json.dumps(data), encoding="utf-8")
        self.assertTrue(check_repository(self.root))
        self.manifest.write_text('{"id":"com.example.a","id":"com.example.b",' + original.lstrip().split(",", 1)[1], encoding="utf-8")
        self.assertTrue(check_repository(self.root))

    def test_empty_extra_file_and_fixture_credentials(self):
        (self.package / "extra.txt").touch()
        suite = self.package / "samples/suite.json"
        data = json.loads(suite.read_text(encoding="utf-8"))
        marker = "synthetic" + "X" * 12
        data["scenarios"][0]["requests"][0]["headers"]["Authorization"] = marker
        suite.write_text(json.dumps(data), encoding="utf-8")
        errors = "\n".join(check_repository(self.root))
        self.assertIn("extra.txt", errors)
        self.assertIn("suite.json", errors)
        self.assertNotIn(marker, errors)

    def test_duplicate_package(self):
        shutil.copytree(self.package, self.package.with_name("duplicate"))
        self.assertTrue(check_repository(self.root))

    def test_files_and_redaction(self):
        marker = "offline" + "X" * 24
        nested = self.root / "outside"
        nested.mkdir()
        (nested / "unseen.key").touch()
        (self.package / "linked-dir").symlink_to(nested, target_is_directory=True)
        (self.package / "linked-file").symlink_to(self.manifest)
        (self.package / "samples" / "demo.PEM").write_text("dummy", encoding="utf-8")
        (self.package / "credentials.key").write_text("dummy", encoding="utf-8")
        (self.package / "index.js").write_text(f'const apiKey = "{marker}"', encoding="utf-8")
        (self.package / "LICENSE").write_text("  \n", encoding="utf-8")
        (self.root / "examples" / "incomplete").mkdir()
        report = "\n".join(check_repository(self.root))
        for name in ["linked-dir", "linked-file", "demo.PEM", "credentials.key",
                     "index.js", "LICENSE", "incomplete"]:
            self.assertIn(name, report)
        self.assertNotIn("unseen.key", report)
        self.assertNotIn(marker, report)


class AnimeStructureTests(RepositoryFixture):
    def setUp(self):
        super().setUp()
        self.anime = self.root / "anime"
        self.example = self.anime / "examples" / "synth-anime-demo"
        self.manifest = self.example / "manifest.json"
        self.config = self.anime / "catalog_config.json"
        self.assertEqual(check_repository(self.root), [])

    def assert_rejected(self, path, data):
        original = path.read_bytes()
        try:
            path.write_text(json.dumps(data), encoding="utf-8")
            self.assertIn(str(path), "\n".join(check_repository(self.root)))
        finally:
            path.write_bytes(original)

    def test_independent_catalog(self):
        config = read_json(self.config)
        for key, value in [
            ("version", True), ("version", 0), ("repoId", "../manga"),
            ("baseUrl", config["baseUrl"].removesuffix("/anime")),
            ("baseUrl", "http://example.invalid/anime"), ("publishedAt", "2026-02-30T00:00:00Z"),
            ("expiresAt", config["publishedAt"]), ("withdrawn", [{"id": "demo", "version": "1.0.0"}]),
            ("pluginMetadata", {"demo": {"semver": "01.0.0"}}),
            ("pluginMetadata", {"demo": {"summary": "多行\n摘要"}}),
            ("pluginMetadata", {"demo": {"changelog": "更" * 1201}}),
        ]:
            with self.subTest(key=key):
                self.assert_rejected(self.config, {**config, key: value})
        config["pluginMetadata"] = {"demo": {"semver": "1.0.1-rc.1", "summary": "", "changelog": ""}}
        self.config.write_text(json.dumps(config), encoding="utf-8")
        self.assertEqual(check_repository(self.root), [])

    def test_script_manifest_and_permissions(self):
        manifest = read_json(self.manifest)
        for key, value in [
            ("id", "invalid id"), ("version", "1.0.0"), ("version", True), ("apiVersion", 1),
            ("minAppBuild", -1), ("lang", "zh_"), ("mode", "declarative"),
            ("maxContentRating", "invalid"), ("capabilities", ["pages"]),
            ("capabilities", ["search", "search"]), ("pacing", {"requests": 21}), ("network", []),
        ]:
            with self.subTest(key=key):
                self.assert_rejected(self.manifest, {**manifest, key: value})
        for key, value in [
            ("origin", "http://anime.example.invalid"), ("origin", "https://user@anime.example.invalid"),
            ("origin", "https://127.0.0.1"), ("origin", "https://example.invalid/path"),
            ("methods", ["HEAD"]), ("methods", ["GET", "GET"]), ("includeSubdomains", 1),
            ("pathPrefix", "/search/.."), ("pathPrefix", "/search/%2F"),
            ("allowedHeaders", ["x-api-key"]), ("allowedHeaders", ["authorization"]),
            ("allowedHeaders", ["x-http-method-override"]), ("allowedHeaders", [["nested"]]),
        ]:
            with self.subTest(key=key):
                rule = {**manifest["network"][0], key: value}
                self.assert_rejected(self.manifest, {**manifest, "network": [rule]})

    def test_routes_and_scenarios(self):
        manifest = read_json(self.manifest)
        manifest["capabilities"].append("routes")
        manifest["routes"] = [{"id": "primary", "name": "主线路", "url": "https://anime.example.invalid/search"}]
        self.manifest.write_text(json.dumps(manifest), encoding="utf-8")
        self.assertEqual(check_repository(self.root), [])
        manifest["routes"][0]["url"] += "-other"
        self.assert_rejected(self.manifest, manifest)
        suite = self.example / "samples/suite.json"
        for call in ({"method": "search"}, {"method": "pages", "expect": []},
                     {"method": "search", "expect": [], "failure": "invalid"}):
            self.assert_rejected(suite, {"format": 1, "scenarios": [{"calls": [call]}]})

    def test_anime_playback_contract(self):
        suite = self.example / "samples/suite.json"
        search, episodes, resolve = read_json(suite)["scenarios"][0]["calls"]
        road = episodes["expect"][0]
        episode = road["episodes"][0]
        self.assertEqual(resolve["input"]["url"], episode["url"])
        self.assertEqual(resolve["input"]["sourceRef"], search["expect"][0]["sourceRef"])
        for call, expected in [
            (search, [{"name": "星港", "sourceRef": ""}]),
            (episodes, [{"name": "第 1 集", "episodeId": "ep1"}]),
            (episodes, [{**road, "episodes": [{**episode, "url": ""}]}]),
            (episodes, [{**road, "episodes": [{**episode, "kind": "main"}]}]),
            (episodes, [{**road, "episodes": [{**episode, "number": True}]}]),
            (episodes, [{**road, "episodes": [{**episode, "number": 1000000}]}]),
            (episodes, [road, {**road, "episodes": [episode] * 1999}]),
            (resolve, {"url": "https://anime.example.invalid/media/play.html"}),
            (resolve, {"url": "https://anime.example.invalid/outside/1.m3u8", "format": "hls"}),
            (resolve, {"url": "https://other.invalid/media/1.mp4", "format": "mp4"}),
            (resolve, {**resolve["expect"], "format": "m3u8"}),
        ]:
            with self.subTest(method=call["method"]):
                self.assert_rejected(suite, {"format": 1, "scenarios": [
                    {"calls": [{**call, "expect": expected}]}
                ]})
        for invalid in ({"sourceRef": "harbor", "episodeId": "ep1"},
                        {**resolve["input"], "roadIndex": -1},
                        {**resolve["input"], "episodeIndex": True}):
            self.assert_rejected(suite, {"format": 1, "scenarios": [
                {"calls": [{**resolve, "input": invalid}]}
            ]})

    def test_sources_and_files(self):
        source = self.anime / "sources" / "source"
        shutil.copytree(self.example, source)
        (source / "icon.png").unlink()
        self.assertEqual(check_repository(self.root), [])  # 动漫包的图标可选。
        shutil.copytree(source, source.with_name("duplicate"))
        (source / "index.js").write_text("async function entry() {}", encoding="utf-8")
        (source / "other").touch()
        (source / "icon.png").symlink_to(self.example / "icon.png")
        (source / "changelog.md").write_text("> Info\n摘要\n> Update\n更新\n> Other", encoding="utf-8")
        report = "\n".join(check_repository(self.root))
        for fragment in ("id 重复", "index.js", "other", "符号链接", "changelog.md"):
            self.assertIn(fragment, report)


class PortalStructureTests(RepositoryFixture):
    def setUp(self):
        super().setUp()
        self.registry = self.root / "portal_modules.json"
        self.snapshot = self.root / "edu_snapshot.json"
        self.assertEqual(check_repository(self.root), [])

    def test_invalid_json_and_links(self):
        for path in (self.registry, self.snapshot):
            original = path.read_text(encoding="utf-8")
            for prefix in ('{"k":0,"k":1,', '{"k":NaN,', '{"k":1e9999,', '['):
                with self.subTest(path=path.name, prefix=prefix):
                    path.write_text(prefix + original[1:], encoding="utf-8")
                    self.assertIn(path.name, "\n".join(check_repository(self.root)))
            target = path.with_suffix(".copy")
            target.write_text(original, encoding="utf-8")
            path.unlink()
            path.symlink_to(target)
            self.assertIn("符号链接", "\n".join(check_repository(self.root)))
            target.replace(path)

    def test_sensitive_values_do_not_leak_to_errors(self):
        marker = "synthetic" + "X" * 12
        for path in (self.registry, self.snapshot):
            data = read_json(path)
            for value in ({"access_token": marker}, {"studentId": 1}, f"Authorization: {marker}",
                          {"headers": {"Cookie": marker}}, {"privateKeyPath": marker}):
                with self.subTest(path=path.name):
                    path.write_text(json.dumps({**data, "extra": value}), encoding="utf-8")
                    report = "\n".join(check_repository(self.root))
                    self.assertIn("插件中心", report)
                    self.assertNotIn(marker, report)
            path.write_text(json.dumps(data), encoding="utf-8")

    def test_registry_trust_and_schema(self):
        registry = read_json(self.registry)
        modules = {module["id"]: module for module in registry["modules"]}
        for ident, field, invalid in [
            ("manga", "default", False), ("manga", "trustModel", "official"),
            ("anime", "default", True), ("anime", "trustModel", "official"),
            ("anime", "snapshot", "edu_snapshot.json"), ("anime", "status", "overview"),
            ("anime", "catalogUrl", "http://example.invalid/catalog.json"),
            ("anime", "packageExt", ".sxdmanga"),
            ("edu", "id", "manga"), ("edu", "trustModel", "third-party"),
            ("edu", "packageExt", ".sxdmanga"), ("edu", "default", True),
            ("edu", "catalogUrl", "https://example.com/catalog.json"),
            ("edu", "repoUrl", "http://example.com"), ("edu", "snapshot", "../other.json"),
            ("edu", "network", []), ("ecosystem", "status", "active"),
            ("ecosystem", "futureModules", [{"name": "学习工具"}]),
            ("manga", "docsUrl", "https://u@example.com"),
            ("manga", "docsUrl", "https://example.com\\@other.example"),
            ("manga", "docsUrl", "https://example.com:65536"),
            ("manga", "docsUrl", "https://example.com/#link"),
            ("manga", "docsUrl", "javascript:void(0)"),
        ]:
            with self.subTest(module=ident, field=field, value=invalid):
                mutated = {**modules[ident], field: invalid}
                data = {**registry, "modules": list({**modules, ident: mutated}.values())}
                self.registry.write_text(json.dumps(data), encoding="utf-8")
                self.assertTrue(check_repository(self.root))

    def test_snapshot_integrity(self):
        original = self.snapshot.read_text(encoding="utf-8")
        for field, invalid in [
            ("sha256", "A" * 64), ("sha256", "0" * 63), ("size", True),
            ("downloadUrl", "https://user@example.com/demo.sxdedu"),
            ("sourceUrl", "javascript:void(0)"), ("schools", {}),
        ]:
            with self.subTest(field=field):
                data = json.loads(original)
                data["plugins"][0][field] = invalid
                self.snapshot.write_text(json.dumps(data), encoding="utf-8")
                self.assertTrue(check_repository(self.root))

    def test_register_module_by_snapshot(self):
        data = read_json(self.registry)
        data["modules"].append({
            "id": "study", "name": "学习工具", "status": "active", "accent": "teal",
            "packageExt": ".sxdstudy", "trustModel": "third-party",
            "repoUrl": "https://example.com/study", "docsUrl": "https://example.com/docs",
            "catalogUrl": "https://example.com/catalog.json", "snapshot": "study.json",
        })
        self.registry.write_text(json.dumps(data), encoding="utf-8")
        self.assertTrue(check_repository(self.root))
        plugin = {
            "id": "com.example.demo", "name": "示例", "description": "合成数据", "version": "1.0.0",
            "sourceUrl": "https://example.com/demo", "downloadUrl": "https://example.com/demo.sxdstudy",
            "sha256": "0" * 64, "size": 512,
        }
        snapshot = {"plugins": [plugin]}
        path = self.root / "study.json"
        path.write_text(json.dumps(snapshot), encoding="utf-8")
        self.assertEqual(load_portal(self.root)[1]["study"], snapshot)
        plugin["downloadUrl"] = "http://example.com/demo.sxdstudy"
        path.write_text(json.dumps(snapshot), encoding="utf-8")
        self.assertTrue(check_repository(self.root))


class ChangelogTests(unittest.TestCase):
    def test_sections_and_limits(self):
        summary, updates = "简" * 160, "更" * 1200
        self.assertEqual(parse_changelog(f"> Info\n{summary}\n> Update\n{updates}"), (summary, updates))
        self.assertEqual(parse_changelog("> Info\n 简介 \n\n> Update\n\n一\n二\n"), ("简介", "一\n二"))
        for text in [
            "> Info\n简介", "> Update\n更新\n> Info\n简介", "> Info\n\n> Update\n更新",
            "> Info\n简介\n> Update\n  ", "> Info\n简介\n> Update\n更新\n> Update\n重复",
            f"> Info\n{summary}长\n> Update\n更新", f"> Info\n简介\n> Update\n{updates}长",
        ]:
            with self.subTest(length=len(text)), self.assertRaises(ValueError):
                parse_changelog(text)

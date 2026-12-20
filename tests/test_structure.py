"""在隔离的仓库副本中检查错误报告，避免改动真实图源。"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from scripts.check_structure import check_repository, load_portal, parse_changelog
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
        for name in ("portal_modules.json", *self.snapshots):
            shutil.copyfile(self.repo / name, self.root / name)


class StructureTests(RepositoryFixture):
    def setUp(self):
        super().setUp()
        self.package = self.root / "sources" / "demo"
        shutil.copytree(self.repo / "examples" / "rest-demo", self.package, symlinks=True)
        self.assertEqual(check_repository(self.root), [])
        self.manifest = self.package / "manifest.json"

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

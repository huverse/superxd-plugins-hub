"""在隔离的仓库副本中检查错误报告，避免改动真实图源。"""

import json
import shutil
import tempfile
import unittest
from pathlib import Path

from scripts.check_structure import check_repository, parse_changelog


class StructureTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=Path(__file__).resolve().parents[1])
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        (self.root / "examples").mkdir()
        (self.root / "sources").mkdir()
        self.package = self.root / "sources" / "demo"
        shutil.copytree(self.root.parent / "examples" / "rest-demo", self.package, symlinks=True)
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

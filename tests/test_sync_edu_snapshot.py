"""教务同步回归使用随仓库分发的公开数据和内存包，不访问兄弟目录或学校。"""

import hashlib
from io import BytesIO
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
from zipfile import ZipFile

from scripts import sync_edu_snapshot as sync


class EduSnapshotTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory(dir=sync.ROOT)
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)
        snapshot = sync.read_json(sync.ROOT / "edu_snapshot.json")
        plugin = next(item for item in snapshot["plugins"] if item["system"] == "zf")
        self.manifest = {k: v for k, v in plugin.items() if k not in (*sync.RELEASE_FIELDS, "sourceUrl")}
        for school in self.manifest["schools"]:
            del school["initials"]
        self.path = self.root / "plugins" / self.manifest["id"] / "manifest.json"
        self.path.parent.mkdir(parents=True)
        self.path.write_text(json.dumps(self.manifest), encoding="utf-8")

    def test_offline_omits_release_metadata(self):
        with patch.object(sync, "fetch", side_effect=AssertionError("离线不得联网")):
            snapshot = sync.build_snapshot(self.root, offline=True)
        self.assertTrue(all(snapshot[key] is None for key in ("catalogVersion", "publishedAt", "keyId")))
        plugin, = snapshot["plugins"]
        self.assertTrue(all(plugin[key] is None for key in sync.RELEASE_FIELDS))
        self.assertEqual(plugin["network"], self.manifest["network"])
        self.assertTrue(all(school["initials"] is None for school in plugin["schools"]))

    def test_read_boundaries(self):
        with patch.object(sync, "fetch", side_effect=AssertionError("无效地址不得联网")):
            for url in ("http://example.org", "https://user@example.org/abc", "https://example.org/a?b"):
                with self.subTest(url=url), self.assertRaises(ValueError):
                    sync.build_snapshot(self.root, url)
        original = self.path.read_text(encoding="utf-8")
        self.path.write_text('{"id":"duplicate",' + original[1:], encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "重复"):
            sync.build_snapshot(self.root, offline=True)
        moved = self.path.rename(self.root / "other.json")
        self.path.symlink_to(moved)
        with self.assertRaisesRegex(ValueError, "符号链接"):
            sync.build_snapshot(self.root, offline=True)
        parent = self.root / "linked"
        parent.symlink_to(self.root, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, "符号链接"):
            sync.build_snapshot(parent, offline=True)

    def test_http_is_limited_to_school_addresses(self):
        snapshot = sync.build_snapshot(self.root, offline=True)
        plugin, = snapshot["plugins"]
        school = plugin["schools"][0]
        school["origin"] = "http://school.example.org:8099/edu"
        sync.validate_snapshot(snapshot)
        for invalid in ("javascript:void(0)", "http://user@school.example.org", "http://school.example.org/#a"):
            with self.subTest(invalid=invalid), self.assertRaises(ValueError):
                school["origin"] = invalid
                sync.validate_snapshot(snapshot)
        school["origin"] = "https://school.example.org"
        plugin["network"][0]["origin"] = "http://school.example.org"
        with self.assertRaises(ValueError):
            sync.validate_snapshot(snapshot)

    def test_untrusted_signature_never_imported(self):
        envelope = {"signed": "e30", "signatures": [{"keyId": "eduplugin-2026-12", "sig": "A" * 86}]}
        with patch.object(sync, "fetch", return_value=json.dumps(envelope).encode()):
            with self.assertRaisesRegex(ValueError, "验签失败|cryptography"):
                sync.official_catalog(sync.CATALOG_URL)

    def test_package_and_published_schools(self):
        buffer = BytesIO()
        with ZipFile(buffer, "w") as package:
            package.writestr("manifest.json", self.path.read_bytes())
        data = buffer.getvalue()
        digest = hashlib.sha256(data).hexdigest()
        entry = dict(self.manifest, size=len(data), file=digest + ".sxdedu", sha256=digest)
        schools = [
            dict(school, id=f"{entry['id']}:{school['id']}", adapterId=entry["id"],
                 aliases=["新增简称"], initials="example")
            for school in reversed(entry["schools"])
        ]
        catalog = dict(version=1, publishedAt="2026-12-06T13:32:27Z", plugins=[entry], schools=schools)
        mirror = "https://mirror.example.org/catalog.json"
        with patch.object(sync, "official_catalog", return_value=(catalog, "eduplugin-2026-12")) as load:
            with patch.object(sync, "fetch", return_value=data) as fetch:
                snapshot = sync.build_snapshot(self.root, mirror)
                load.assert_called_once_with(mirror)
                plugin, = snapshot["plugins"]
                fetch.assert_called_once_with(plugin["downloadUrl"], len(data))
                self.assertEqual(snapshot["catalogUrl"], sync.CATALOG_URL)
                self.assertTrue(plugin["downloadUrl"].endswith("/plugins/" + entry["file"]))
                for original, merged in zip(self.manifest["schools"], plugin["schools"]):
                    self.assertEqual(merged["aliases"], original["aliases"] + ["新增简称"])
                    self.assertEqual(merged["initials"], "example")
                entry["file"] = "../wrong.sxdedu"
                with self.assertRaisesRegex(ValueError, "文件名"):
                    sync.build_snapshot(self.root)
                entry["file"] = digest + ".sxdedu"
                self.manifest["network"][0]["pathPrefix"] = "/"
                self.path.write_text(json.dumps(self.manifest), encoding="utf-8")
                with self.assertRaisesRegex(ValueError, "清单与本地不符"):
                    sync.build_snapshot(self.root)
            with patch.object(sync, "fetch", return_value=data[:-1] + b"x"):
                with self.assertRaisesRegex(ValueError, "SHA-256"):
                    sync.build_snapshot(self.root)

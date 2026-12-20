"""只使用当前仓库的公开目录与临时副本，覆盖元数据和预览边界。"""

import io
import json
import shutil
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch

from scripts import build_portal as portal


class PortalTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(dir=portal.ROOT)
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.dist = self.root / "dist"
        shutil.copytree(portal.ROOT / "dist", self.dist)
        shutil.copyfile(portal.ROOT / "catalog_config.json", self.root / "catalog_config.json")
        shutil.copyfile(portal.ROOT / "portal_modules.json", self.root / "portal_modules.json")
        registry = json.loads((portal.ROOT / "portal_modules.json").read_text(encoding="utf-8"))
        for module in registry["modules"]:
            if module.get("snapshot"):
                shutil.copyfile(portal.ROOT / module["snapshot"], self.root / module["snapshot"])
        for src in (portal.ROOT / "sources").iterdir():
            target = self.root / "sources" / src.name
            target.mkdir(parents=True)
            for name in ("manifest.json", "changelog.md"):
                shutil.copyfile(src / name, target / name)
        root = patch.object(portal, "ROOT", self.root)
        root.start()
        self.addCleanup(root.stop)

    def test_metadata_without_signing(self):
        source = self.root / "sources" / "copymanga"
        with patch.object(sys, "argv", ["build_portal.py", "--metadata", source.name]), redirect_stdout(io.StringIO()):
            portal.main()
        meta = portal.read_json(self.root / "build/packages/copymanga.meta.json")
        info, update = portal.parse_changelog((source / "changelog.md").read_text(encoding="utf-8"))
        self.assertEqual(meta, {"summary": info, "changelog": update})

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

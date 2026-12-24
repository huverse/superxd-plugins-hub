"""在临时副本验证动漫构建的编排与路径隔离。替身只记录阶段名，不读取签名文件。"""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


DART = """#!/usr/bin/env python3
import os
from pathlib import Path
import sys

_, command, script, *args = sys.argv
assert command == 'run' and os.environ['PUB_HOSTED_URL'] == 'https://pub.dev'
assert 'ANIME_SIGNING_KEY' not in os.environ and '--live' not in args
root = Path.cwd().parent / 'hub'
target = root / 'dist/anime'
name = Path(script).stem
source = Path(args[0]) if name in ('anime_runner', 'anime_plugin_pack') else None
print('step', name + (' ' + source.name if source else ''))
if os.environ.get('FAIL') == name:
    sys.exit(19)

def option(flag):
    return Path(args[args.index(flag) + 1])

if source:
    assert source.parent.parent == root / 'anime'
    if name == 'anime_plugin_pack':
        Path(args[1]).write_text(source.parent.name)
elif name == 'anime_catalog':
    assert '--third-party' in args and '--signing-key' in args and '--key-id' in args
    assert str(option('--key-id')) == os.environ.get('ANIME_KEY_ID', 'superxd-community')
    assert option('--input') == root / 'anime/catalog_config.json'
    assert option('--output') == target
    previous = target / 'catalog.json'
    if previous.exists():
        assert option('--previous') == previous and '--first' not in args
    else:
        assert '--first' in args and '--previous' not in args
    packages = sorted(option('--packages').glob('*.sxdanime'))
    assert all(package.read_text() == 'sources' for package in packages)
    target.mkdir(exist_ok=True)
    previous.write_text(','.join(package.name for package in packages))
elif name == 'content_signing':
    assert args == ['check-anime', str(target / 'catalog.json'), '--third-party']
else:
    sys.exit(1)
"""


class AnimeBuildTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        temp = Path(scratch.name).resolve()
        self.root = temp / "hub"
        self.engine = temp / "engine"
        self.engine.mkdir()
        scripts = self.root / "scripts"
        scripts.mkdir(parents=True)
        shutil.copyfile(Path(__file__).resolve().parents[1] / "scripts/build_anime.sh", scripts / "build_anime.sh")
        (scripts / "check_structure.py").write_text("print('step structure')\n")
        (scripts / "build_portal.py").write_text(
            "import sys\nassert sys.argv[1:] == ['--base-url', '']\nprint('step portal')\n"
        )
        (self.root / "anime/examples/demo").mkdir(parents=True)
        self.manga = [self.root / "dist" / path for path in ("catalog.json", "icons/demo.png", "plugins/demo.sxdmanga")]
        for path in self.manga:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text("manga")
        self.catalog = self.root / "dist/anime/catalog.json"
        dart = temp / "dart"
        dart.write_text(DART)
        dart.chmod(0o700)
        placeholder = temp / "placeholder"
        placeholder.touch()
        self.env = {"PATH": f"{temp}{os.pathsep}{os.environ['PATH']}", "SUPERXD_DIR": str(self.engine),
                    "ANIME_SIGNING_KEY": str(placeholder), "MANGA_BASE_URL": "https://example.invalid/override"}

    def build(self, *, success=True, **env):
        result = subprocess.run(["bash", "scripts/build_anime.sh"], cwd=self.root, env={**self.env, **env},
                                capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode == 0, success, result.stderr)
        for path in self.manga:
            self.assertEqual(path.read_text(), "manga")
        self.assertEqual(list((self.root / "build").glob("anime.*")), [])
        return [line[5:] for line in result.stdout.splitlines() if line.startswith("step ")]

    def test_examples_only_then_renew_with_source(self):
        example = ["anime_runner demo", "anime_plugin_pack demo"]
        source = ["anime_runner release", "anime_plugin_pack release"]
        publish = ["anime_catalog", "content_signing", "portal"]
        self.assertEqual(self.build(), ["structure", *example, *publish])
        self.assertEqual(self.catalog.read_text(), "")
        (self.root / "anime/sources/release").mkdir(parents=True)
        self.assertEqual(self.build(), ["structure", *example, *source, *publish])
        self.assertEqual(self.catalog.read_text(), "release.sxdanime")
        self.assertEqual(self.build(success=False, ANIME_FIRST="1"), ["structure"])

    def test_failures_stop_the_pipeline(self):
        steps = ["structure", "anime_runner demo", "anime_plugin_pack demo", "anime_catalog", "content_signing"]
        for index, stage in enumerate(steps[1:], 1):
            with self.subTest(stage=stage):
                self.assertEqual(self.build(success=False, FAIL=stage.split()[0]), steps[:index + 1])

    def test_reject_local_signing_files_and_redirected_output(self):
        self.assertEqual(self.build(success=False, ANIME_SIGNING_KEY=""), ["structure"])
        for directory in (self.root, self.engine):
            placeholder = directory / "placeholder"
            placeholder.touch()
            self.assertEqual(self.build(success=False, ANIME_SIGNING_KEY=str(placeholder)), ["structure"])
        self.catalog.parent.symlink_to(self.root / "dist", target_is_directory=True)
        self.assertEqual(self.build(success=False), ["structure"])

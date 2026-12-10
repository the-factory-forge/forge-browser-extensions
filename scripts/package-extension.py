"""Build a Chrome Web Store ZIP from a committed extension directory."""

import argparse
import json
import re
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]


def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("extension", help="Top-level extension directory, e.g. time-tracking")
parser.add_argument("ref", nargs="?", default="HEAD", help="Git tag or commit (default: HEAD)")
args = parser.parse_args()
if not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_-]*", args.extension):
    parser.error("Use the name of a top-level extension directory.")

commit = git("rev-parse", "--verify", "--end-of-options", f"{args.ref}^{{commit}}").decode().strip()
tree = f"{commit}:{args.extension}"
files = git("ls-tree", "-r", "--name-only", "-z", tree).decode().split("\0")
if "manifest.json" not in files:
    parser.error(f"{args.extension} has no manifest.json at {args.ref}.")

dist = ROOT / "dist"
dist.mkdir(exist_ok=True)
destination = dist / f"{args.extension}.zip"
with tempfile.TemporaryDirectory(dir=dist) as staging:
    candidate = Path(staging) / destination.name
    with ZipFile(candidate, "w") as archive:
        for name in filter(None, files):
            data = git("show", f"{tree}/{name}")
            if name == "manifest.json":
                manifest = json.loads(data)
                manifest.pop("key", None)  # Chrome assigns the store item's ID.
                data = (json.dumps(manifest, indent=2, ensure_ascii=False) + "\n").encode()
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
        if "LICENSE" not in files:
            archive.writestr(ZipInfo("LICENSE"), git("show", f"{commit}:LICENSE"), compress_type=ZIP_DEFLATED)
    candidate.replace(destination)
print(destination)

"""Stage the built web app and the FastAPI runtime, with no local databases or secrets."""
from pathlib import Path
from shutil import copy2
import hashlib
import json
import subprocess

root = Path(__file__).resolve().parents[2]
template = Path(__file__).parent
state = root / ".vercel-stage"
stage = state / "upload"
front = root / "frontend"
release = front / "dist-release"


def copy(source, destination):
    if source.is_symlink() or not source.is_file():
        raise ValueError(f"Expected a regular deployment file: {source.name}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    copy2(source, destination)


def tracked(folder):
    paths = subprocess.check_output(["git", "-C", str(root), "ls-files", "-z", "--", folder])
    return [Path(p.decode("utf8")) for p in paths.split(b"\0") if p]


public_files = [Path("index.html")]
public_files.extend(p.relative_to("frontend/public") for p in tracked("frontend/public"))
public_files.extend(p.relative_to(release) for p in (release / "assets").glob("*") if p.suffix in {".js", ".css", ".jpg", ".png"})
manifest = json.loads((front / "src/features/search/browser-model-assets.json").read_text(encoding="utf8"))
for name, entry in manifest.items():
    path = Path("local-models/data002-c-v1") / name
    if hashlib.sha256((release / path).read_bytes()).hexdigest() != entry["sha256"]:
        raise ValueError(f"Unexpected model or runtime file: {name}")
    public_files.append(path)

expected = {Path("public") / path: release / path for path in public_files}
for path in template.joinpath("licenses").glob("*.txt"):
    expected[Path("public/licenses") / path.name] = path
for path in tracked("backend/app") + tracked("backend/prompts"):
    if path.as_posix() in {"backend/app/analytics.py", "backend/app/owner_report.py"}:
        continue
    if path.suffix in {".py", ".json", ".txt"}:
        expected[path] = root / path
expected.update({
    Path("backend/app/traffic.py"): root / "backend/app/traffic.py",
    Path("backend/app/bug_reports.py"): root / "backend/app/bug_reports.py",
    Path("api/index.py"): template / "index.py",
    Path("requirements.txt"): template / "requirements.txt",
    Path("vercel.json"): template / "vercel.json",
    Path(".vercelignore"): template / ".vercelignore",
    Path(".python-version"): template / ".python-version",
})

# Retire only files previously created by this script, never the CLI project link.
record = state / ".upload-files.json"
previous = json.loads(record.read_text(encoding="utf8")) if record.exists() else []
for name in previous:
    target = (stage / name).resolve()
    if not target.is_relative_to(stage.resolve()) or target.relative_to(stage.resolve()).parts[0] not in {"public", "backend", "api"}:
        continue
    if Path(name) not in expected:
        target.unlink(missing_ok=True)
for destination, source in expected.items():
    copy(source, stage / destination)
link = state / ".vercel/project.json"
if link.is_file():
    copy(link, stage / ".vercel/project.json")
for file in stage.rglob("*"):
    relative = file.relative_to(stage)
    if file.is_symlink() or (file.is_file() and relative not in expected
                             and relative != Path(".vercel/project.json")):
        raise ValueError(f"Unexpected file in upload directory: {relative}")
record.write_text(json.dumps(sorted(p.as_posix() for p in expected)), encoding="utf8")
print(f"Staged {len(expected)} files for Vercel.")

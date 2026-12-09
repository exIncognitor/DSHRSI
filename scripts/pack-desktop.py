"""Pack compiled runtime files for the DSH 0.2.2-rc.5 desktop installer."""
import io
import json
import argparse
import re
from pathlib import Path
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    package = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))
    args = argparse.ArgumentParser()
    args.add_argument("--version", default=package["version"])
    version = args.parse_args().version
    if not re.fullmatch(r"\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?", version):
        raise ValueError("Invalid desktop package version")
    dest = ROOT / "release" / f"dsh-rsi-desktop-{version}.tgz"
    # Compile in memory-independent staging so packaging never overwrites a developer build.
    import tempfile
    with tempfile.TemporaryDirectory() as temp:
        lib = Path(temp) / "lib"
        subprocess.run(["node", "node_modules/typescript/bin/tsc", "-p",
                        "tsconfig.build.json", "--outDir", str(lib)], cwd=ROOT, check=True)
        manifest = {k: package[k] for k in ("name", "version", "description", "type",
                    "license", "main", "types", "exports", "engines", "dsh")}
        manifest["version"] = version
        # Only these three DSH SDK packages are imported at runtime. Use the desktop SDK.
        manifest["dependencies"] = {**package["dependencies"], **{
            "@deepseek-ai/dsh-" + name: "0.2.2-rc.5" for name in ("llm", "tools", "brand")}}
        files = {f"lib/{p.relative_to(lib).as_posix()}": p for p in lib.rglob("*") if p.is_file()}
        files.update({p.relative_to(ROOT).as_posix(): p for p in (ROOT / "locale").glob("*.json")})
        files.update({n: ROOT / n for n in ("LICENSE", "NOTICE", "cordis.patch.yml", "icon.svg")})
        dest.parent.mkdir(exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=dest.parent, suffix=".tmp", delete=False) as output:
            staged = Path(output.name)
        try:
            with tarfile.open(staged, "w:gz") as archive:
                data = json.dumps(manifest, indent=2).encode()
                header = tarfile.TarInfo("package/package.json")
                header.size = len(data)
                archive.addfile(header, io.BytesIO(data))
                for name, source in sorted(files.items()):
                    archive.add(source, "package/" + name, recursive=False)
            staged.replace(dest)
        finally:
            staged.unlink(missing_ok=True)
    print(dest)


if __name__ == "__main__":
    main()

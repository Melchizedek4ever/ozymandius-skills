#!/usr/bin/env python3
"""Creates a Clarity 7 project from the tested starter contracts.

    python3 new_project.py NEW_FOLDER [--contracts token,nft,vault,signer-manager]

Needs Clarinet 4.3 or newer. Runs `clarinet new`, then adds the chosen starters,
their tests, stricter linting and pinned package versions. It never writes into
an existing folder. Python 3.8+, no packages.
"""
import argparse
import json
import re
import shutil
import subprocess
import sys
from pathlib import Path

TEMPLATE = Path(__file__).resolve().parent.parent / "template"
NEEDS = {"token": "sip-010-trait-ft-standard", "nft": "nft-trait", "signer-manager": "sbtc-deposit"}
FUZZ = {"token": ["invariant"], "nft": ["invariant"], "vault": ["invariant", "test"], "signer-manager": ["test"]}


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("folder", type=Path)
    ap.add_argument("--contracts", default="token,nft,vault,signer-manager")
    args = ap.parse_args()
    chosen = list(dict.fromkeys(c.strip() for c in args.contracts.split(",") if c.strip()))
    unknown = [c for c in chosen if c not in FUZZ]
    if unknown or not chosen:
        sys.exit(f"Unknown starter: {', '.join(unknown) or '(none given)'}. Choose from {', '.join(FUZZ)}.")
    folder = args.folder.resolve()
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9_-]*", folder.name):
        sys.exit("The folder name must start with a letter and use only letters, numbers, - and _.")
    if folder.exists():
        sys.exit(f"{folder} already exists. Choose a new folder.")
    if not shutil.which("clarinet"):
        sys.exit("Clarinet is not installed. See https://docs.stacks.co/clarinet/overview")
    version = subprocess.run(["clarinet", "--version"], capture_output=True, text=True).stdout.strip()
    m = re.search(r"(\d+)\.(\d+)", version)
    if not m or (int(m[1]), int(m[2])) < (4, 3):
        sys.exit(f"Clarinet 4.3 or newer is needed for Clarity 7. Found: {version or 'unknown'}")

    folder.parent.mkdir(parents=True, exist_ok=True)
    made = subprocess.run(["clarinet", "new", folder.name, "--disable-telemetry"], cwd=folder.parent,
                          capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if made.returncode or not (folder / "Clarinet.toml").is_file():
        sys.exit(f"clarinet new failed:\n{made.stdout}{made.stderr}")

    for c in chosen:
        shutil.copy(TEMPLATE / f"contracts/{c}.clar.txt", folder / f"contracts/{c}.clar")
        shutil.copy(TEMPLATE / f"tests/{c}.test.ts", folder / "tests")
    shutil.copy(TEMPLATE / "tests/helpers.ts", folder / "tests")
    shutil.copy(TEMPLATE / "LICENSE-STARTERS.md", folder)

    # Keep only the manifest sections the chosen contracts need.
    drop = {f"[contracts.{c}]" for c in FUZZ if c not in chosen}
    unneeded = {need for c, need in NEEDS.items() if c not in chosen}
    parts = re.split(r"\n(?=\[)", (TEMPLATE / "Clarinet.toml").read_text(encoding="utf-8"))
    parts = [p for p in parts if p.split("\n")[0] not in drop and not any(f".{u}\"" in p for u in unneeded)]
    manifest = "\n".join(parts).replace('name = "clarity-project"', f'name = "{folder.name}"')
    (folder / "Clarinet.toml").write_text(manifest, encoding="utf-8")

    package = json.loads((TEMPLATE / "package.json").read_text(encoding="utf-8"))
    package["name"] = folder.name.lower()
    package["scripts"]["fuzz"] = " && ".join(f"rv . {c} {kind}" for c in chosen for kind in FUZZ[c])
    (folder / "package.json").write_text(json.dumps(package, indent=2) + "\n", encoding="utf-8")

    print(f"Created {folder} with: {', '.join(chosen)}\n\nNext:\n  cd {folder}\n  npm install\n"
          "  clarinet check\n  npm test\n  npm run fuzz")


if __name__ == "__main__":
    main()

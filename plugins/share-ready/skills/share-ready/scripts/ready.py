#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# dependencies = ["pymupdf==1.26.7", "lxml>=5"]
# ///
# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Get Word and PDF files ready to send. Runs locally; no network access. Originals are never changed.

  ready.py check PATH...                               what the files reveal
  ready.py clean PATH... --out NEW_FOLDER [--accept-changes]
  ready.py compare OLD NEW --out REPORT.html [--show-text]
  ready.py merge A.pdf B.pdf... --out FILE.pdf
  ready.py split FILE.pdf --out NEW_FOLDER (--pages 1-3,4- | --every N)
  ready.py number FILE.pdf... --out NEW_FOLDER [--bates PREFIX --start N --digits N] [--text "Page {n} of {total}"]

Exit codes: 0 done, 1 some files were not processed, 2 stopped.
"""
import argparse
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    import pages
    import tidy
    from common import Refused
    from compare import compare
except ImportError as error:
    sys.exit(f"Missing Python package: {error.name}. Install with: python3 -m pip install pymupdf==1.26.7 lxml")

TYPES = (".docx", ".pdf")
PLACES = [f"{a}-{b}" for a in ("bottom", "top") for b in ("left", "center", "right")]


def gather(paths):
    """[(path, relative name)] for Word and PDF files, plus the names of the rest."""
    files, other = [], []
    for given in map(Path, paths):
        if given.is_dir():
            found = [(p, p.relative_to(given)) for p in sorted(given.rglob("*"))
                     if p.is_file() and not p.is_symlink() and not p.name.startswith(("~$", "."))]
        elif given.is_file():
            found = [(given, Path(given.name))]
        else:
            raise Refused(f"not found: {given}")
        for p, name in found:
            (files if p.suffix.lower() in TYPES else other).append((p, name))
    if not files:
        raise Refused("no Word (.docx) or PDF files found")
    used, out = set(), []
    for p, name in files:
        target, n = name, 2
        while str(target).lower() in used:
            target = name.with_name(f"{name.stem}-{n}{name.suffix}")
            n += 1
        used.add(str(target).lower())
        out.append((p, target))
    return out, [str(n) for _, n in other]


def new_folder(path):
    path = Path(path)
    if path.exists() and (not path.is_dir() or any(path.iterdir())):
        raise Refused(f"{path} already exists and is not empty. Choose a new folder")
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    return path


def write(path, data):
    """Never overwrites, and only this user can read the result."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        raise Refused(f"{path} already exists") from None
    with os.fdopen(fd, "wb") as f:
        f.write(data)
    return str(path)


def attempt(work):
    """Run one file. An unexpected layout is reported, never passed off as fine."""
    try:
        return work(), None
    except Refused as e:
        return None, str(e)
    except Exception as e:
        return None, f"it could not be processed ({type(e).__name__})"


def entry(name, **values):
    return {"file": str(name), **{k: v for k, v in values.items() if v}}


def check(args):
    files, other = gather(args.paths)
    rows, bad = [], False
    for path, name in files:
        done, error = attempt(lambda: (tidy.check_word if path.suffix.lower() == ".docx" else tidy.check_pdf)(path.read_bytes()))
        if error:
            bad = True
            rows.append(entry(name, not_checked_because=error))
            continue
        remove, attention, notes = done
        rows.append(entry(name, clean_removes=remove, needs_a_person=attention, notes=notes, nothing_found=not (remove or attention)))
    return {"files": rows, **({"not_supported": other} if other else {})}, bad


def clean(args):
    files, other = gather(args.paths)
    out = new_folder(args.out)
    rows, bad = [], False
    for path, name in files:
        if path.suffix.lower() == ".docx":
            done, error = attempt(lambda: (*tidy.clean_word(path.read_bytes(), args.accept_changes), []))
        else:
            done, error = attempt(lambda: tidy.clean_pdf(path.read_bytes()))
        if error:
            bad = True
            rows.append(entry(name, not_cleaned_because=error))
            continue
        data, removed, attention, notes = done
        rows.append(entry(name, saved_as=write(out / name, data), removed=removed, still_needs_a_person=attention, notes=notes))
    return {"files": rows, **({"not_supported": other} if other else {})}, bad


def run_compare(args):
    if Path(args.out).suffix.lower() != ".html":
        raise Refused("the report name must end in .html")
    found, notes, page = compare(Path(args.old), Path(args.new))
    count = {k: sum(c["type"] == k for c in found) for k in ("changed", "added", "removed")}
    out = {"differences": len(found), **count, "report": write(args.out, page.encode()), "notes": notes}
    if args.show_text:
        out["list"] = found
    return out, False


def run_merge(args):
    if Path(args.out).suffix.lower() != ".pdf":
        raise Refused("the new file name must end in .pdf")
    data, count, notes = pages.merge([Path(p) for p in args.files])
    return {"saved_as": write(args.out, data), "files": len(args.files), "pages": count, "notes": notes}, False


def run_split(args):
    parts, missing, notes = pages.split(Path(args.file), args.pages, args.every)
    if len({n for n, _ in parts}) != len(parts):
        raise Refused("the same page range is listed twice")
    out = new_folder(args.out)
    return {"saved_as": [write(out / n, data) for n, data in parts], "pages_not_in_any_part": missing, "notes": notes}, False


def run_number(args):
    if args.bates is None and (args.digits is not None or args.start is not None):
        raise Refused("--start and --digits go with --bates")
    if args.bates is not None and args.text is not None:
        raise Refused("choose --bates or --text, not both")
    text = args.text or "Page {n} of {total}"
    if args.bates is None and "{n}" not in text:
        raise Refused('--text needs {n} where the page number goes')
    if not (args.bates or "").isascii() or not text.isascii():
        raise Refused("use plain letters, digits and signs in the number")
    if args.bates and any(c.isspace() for c in args.bates):
        raise Refused("a Bates prefix cannot hold spaces")
    following = 1 if args.start is None else args.start
    digits = 6 if args.digits is None else args.digits
    if following < 0 or not 1 <= digits <= 12:
        raise Refused("--start must be 0 or more and --digits from 1 to 12")
    position = args.position or ("bottom-right" if args.bates is not None else "bottom-center")
    files, results = [Path(f) for f in args.files], []
    if len({f.name.lower() for f in files}) != len(files):
        raise Refused("two files have the same name. Rename one")
    for path in files:                 # all or nothing, so a failure cannot leave a gap in the numbers
        first = following

        def label(n, total):
            if args.bates is not None:
                return f"{args.bates}{first + n - 1:0{digits}d}"
            return text.replace("{n}", str(n)).replace("{total}", str(total))
        data, labels, overlaps, notes = pages.number(path, label, position)
        following += len(labels)
        results.append((path.name, data, labels, overlaps, notes))
    if args.bates is not None and len(str(following - 1)) > digits:
        raise Refused(f"the numbers run past {digits} digits. Use a larger --digits")
    out = new_folder(args.out)
    rows = [entry(name, saved_as=write(out / name, data), first=labels[0], last=labels[-1], pages=len(labels),
                  overlaps_text_on_pages=overlaps, notes=notes) for name, data, labels, overlaps, notes in results]
    return {"files": rows, **({"next_number": following} if args.bates is not None else {})}, False


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    p = sub.add_parser("check")
    p.add_argument("paths", nargs="+")
    p.set_defaults(run=check)
    p = sub.add_parser("clean")
    p.add_argument("paths", nargs="+")
    p.add_argument("--out", required=True)
    p.add_argument("--accept-changes", action="store_true")
    p.set_defaults(run=clean)
    p = sub.add_parser("compare")
    p.add_argument("old")
    p.add_argument("new")
    p.add_argument("--out", required=True)
    p.add_argument("--show-text", action="store_true")
    p.set_defaults(run=run_compare)
    p = sub.add_parser("merge")
    p.add_argument("files", nargs="+")
    p.add_argument("--out", required=True)
    p.set_defaults(run=run_merge)
    p = sub.add_parser("split")
    p.add_argument("file")
    p.add_argument("--out", required=True)
    how = p.add_mutually_exclusive_group(required=True)
    how.add_argument("--pages")
    how.add_argument("--every", type=int)
    p.set_defaults(run=run_split)
    p = sub.add_parser("number")
    p.add_argument("files", nargs="+")
    p.add_argument("--out", required=True)
    p.add_argument("--bates", metavar="PREFIX")
    p.add_argument("--start", type=int)
    p.add_argument("--digits", type=int)
    p.add_argument("--text")
    p.add_argument("--position", choices=PLACES)
    p.set_defaults(run=run_number)
    args = parser.parse_args()
    try:
        out, bad = args.run(args)
    except (Refused, OSError) as e:
        print(f"Stopped: {e}", file=sys.stderr)
        return 2
    print(json.dumps(out, indent=1, ensure_ascii=False))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())

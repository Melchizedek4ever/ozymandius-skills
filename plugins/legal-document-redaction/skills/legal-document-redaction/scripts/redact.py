#!/usr/bin/env python3
# Copyright (C) 2026 Ezra Kewa
# SPDX-License-Identifier: AGPL-3.0-only
"""Find, remove and verify sensitive details in Word, PDF and text files. Runs locally; no network access.

  redact.py scan PATH...   --rules rules.json [--mode full|court] [--masked-text DIR]
  redact.py redact PATH... --rules rules.json --out DIR [--mode full|court] [--accept-changes]
  redact.py restore FILE   --key DIR/PRIVATE-name-key.json --out FILE

Exit codes: 0 done, 1 some files were not processed, 2 wrong settings.
"""
import argparse
import csv
import hashlib
import json
import os
import re
import sys
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
try:
    from common import Refused, TextFile
    from detect import CRITICAL, SPREAD, Engine, Rules, RulesError, digits, literal, mask, rx
    from pdf_file import PdfFile
    from word_file import WordFile
except ImportError as error:
    sys.exit(f"Missing Python package: {error.name}. Install with: python3 -m pip install pymupdf==1.26.7 lxml")

TYPES = {".docx": WordFile, ".pdf": PdfFile, ".txt": TextFile, ".md": TextFile}


def gather(paths):
    """[(path, name shown to the user)], plus files of other types."""
    files, other = [], []
    for given in map(Path, paths):
        if given.is_dir():
            for p in sorted(given.rglob("*")):
                if p.is_symlink() or not p.is_file() or p.name.startswith(("~$", ".")):
                    continue
                (files if p.suffix.lower() in TYPES else other).append((p, p.relative_to(given).as_posix()))
        elif given.is_file():
            (files if given.suffix.lower() in TYPES else other).append((given, given.name))
        else:
            raise RulesError(f"not found: {given}")
    names = Counter(n for _, n in files)
    files = [(p, n if names[n] == 1 else f"{hashlib.sha256(str(p.resolve()).encode()).hexdigest()[:6]}/{n}") for p, n in files]
    return files, other


def open_file(path):
    return TYPES[path.suffix.lower()](path.read_bytes())


def place(block, span):
    return f"line {block.text.count(chr(10), 0, span.start) + 1}" if block.where == "line" else block.where


class Finding:
    """One file's results. Values stay in memory; only masked hints leave the script."""

    def __init__(self, path, name):
        self.path, self.name = path, name
        self.found, self.left, self.review = [], [], []
        self.hidden, self.failed, self.notes, self.error = {}, [], [], None
        try:
            self.file = open_file(path)
            self.hidden, self.failed, self.notes = self.file.hidden(), self.file.failed(), self.file.notes()
            self.error = self.file.blocker()
            self.texts = list(self.file.blocks())
        except Refused as e:
            self.file, self.texts, self.error = None, [], str(e)
        except Exception as e:                       # an unexpected layout must never pass as "clean"
            self.file, self.texts, self.error = None, [], f"it could not be read ({type(e).__name__})"

    def search(self, engine):
        self.found, self.left, self.review = [], [], []
        for n, block in enumerate(self.texts):
            for kept, spans in zip((self.found, self.left, self.review), engine.find(block.text)):
                for s in spans:
                    key = f"{self.name}|{n}|{s.start}|{s.type}"
                    kept.append((hashlib.sha256(key.encode()).hexdigest()[:8], place(block, s), s))

    def risk(self):
        if self.error:
            return "Not checked"
        kinds = {s.type for _, _, s in self.found + self.left}
        if self.failed or kinds & set(CRITICAL):
            return "High"
        serious = [k for k in self.hidden if not k.startswith(("file properties", "custom data", "form fields"))]
        if kinds or serious or self.review:
            return "Medium"
        return "Low" if self.hidden else "None found"

    def score(self):
        kinds = Counter(s.type for _, _, s in self.found + self.left)
        return sum(n * (5 if k in CRITICAL else 1) for k, n in kinds.items()) + 10 * len(self.failed)


RANK = ["Not checked", "High", "Medium", "Low", "None found"]


def analyse(files, rules):
    """Search twice, so a value found once by its label is also removed where the label is missing."""
    results = [Finding(p, n) for p, n in files]
    engine = Engine(rules)
    for r in results:
        r.search(engine)
    ids = {}
    for r in results:
        for ident, _, s in r.found + r.left + r.review:
            ids[ident] = s
    unknown = [i for i in [*rules.redact_ids, *rules.keep_ids] if i not in ids]
    if unknown:
        raise RulesError("these item ids match nothing in the files given (rescan to get current ids): " + ", ".join(unknown))
    clean = {"POSSIBLE_CARD": "CREDIT_CARD", "POSSIBLE_TAX_ID": "TAX_ID", "NAME_PART": "NAME", "POSSIBLE_MINOR": "MINOR_DETAIL"}
    values = {}
    for i in rules.redact_ids:
        s = ids[i]
        kind = clean.get(s.type, s.type)
        values[(s.text, kind)] = s.owner or engine.replacement(kind, s.text)
    keep = [ids[i].text for i in rules.keep_ids]
    for r in results:
        for _, _, s in r.found:
            if s.type in SPREAD and len(digits(s.text)) >= 5:
                values.setdefault((s.text, s.type), engine.replacement(s.type, s.text))
    engine = Engine(rules, [(t, k, v) for (t, k), v in values.items()], keep)
    for r in results:
        r.search(engine)
    return results, engine


def places(items):
    seen = list(dict.fromkeys(items))
    return seen[:8] + ([f"and {len(seen) - 8} more"] if len(seen) > 8 else [])


def grouped(items):
    out = defaultdict(list)
    for _, where, s in items:
        out[s.type].append(where)
    return {k: {"count": len(v), "places": places(v)} for k, v in sorted(out.items())}


def review_list(items):
    """The same doubtful value in several places is one question."""
    groups = {}
    for ident, where, s in items:
        key = (s.type, " ".join(s.text.lower().split()))
        groups.setdefault(key, {"id": ident, "type": s.type, "hint": mask(s), "places": []})["places"].append(where)
    return [{**g, "places": places(g["places"])} for g in groups.values()]


def summary(r):
    out = {"file": r.name, "risk": r.risk()}
    for key, value in [("not_checked_because", r.error), ("failed_redactions", r.failed), ("found", grouped(r.found)),
                       ("left_in", grouped(r.left)), ("needs_decision", review_list(r.review)), ("hidden_data", r.hidden),
                       ("notes", r.notes)]:
        if value:
            out[key] = value
    return out


def private_write(path, text):
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)


def new_folder(path):
    path = Path(path)
    if path.exists() and (not path.is_dir() or any(path.iterdir())):
        raise RulesError(f"{path} already exists and is not empty. Choose a new folder")
    path.mkdir(parents=True, exist_ok=True, mode=0o700)
    return path


def safe_names(results, engine):
    """A client name in a file name is a leak too."""
    out, used = {}, set()
    for i, r in enumerate(results, 1):
        p = Path(r.name)
        parts = []
        for part in [*p.parts[:-1], p.stem]:
            plain = re.sub(r"[_.]+|(?<=[A-Za-z])-|-(?=[A-Za-z])", " ", part)
            found, _, review = engine.find(plain)
            also = engine.find(part)[0]
            leak = found or also or [s for s in review if s.type in ("NAME", "NAME_PART")]
            parts.append(None if leak else part)
        stem = parts[-1] or f"document-{i:03d}"
        folders = [x or f"folder-{i:03d}" for x in parts[:-1]]
        target = Path(*folders, stem + p.suffix.lower())
        n = 2
        while str(target).lower() in used:
            target = target.with_name(f"{stem}-{n}{p.suffix.lower()}")
            n += 1
        used.add(str(target).lower())
        out[r.name] = target
    return out


def check_output(data, suffix, engine, removed):
    """Open the finished file again and look for anything that should be gone. Returns problems, without values."""
    again = TYPES[suffix](data)
    problems = []
    left = Counter()
    for block in again.blocks():
        left.update(s.type for s in engine.find(block.text)[0])
    problems += [f"{n} x {k} still found" for k, n in left.items()]
    problems += [f["problem"] for f in again.failed() if "not removed" not in f["problem"]]
    allowed = ("white or tiny", "invisible or white")
    problems += [f"still has {k}" for k in again.hidden() if not k.startswith(allowed)]
    pattern = [rx(literal(v)) for v in {v for v in removed if len(re.sub(r"\W", "", v)) >= 3}]
    text = "\n\x00\n".join(again.everything())
    if any(p.search(text) for p in pattern):
        problems.append("a removed value is still stored inside the file")
    return problems, again


def scan(args, rules):
    files, other = gather(args.paths)
    results, engine = analyse(files, rules)
    results.sort(key=lambda r: (RANK.index(r.risk()), -r.score(), r.name))
    out = {"mode": rules.mode, "files_checked": sum(not r.error for r in results),
           "files": [summary(r) for r in results]}
    if other:
        out["not_supported"] = {"count": len(other), "types": dict(Counter(p.suffix.lower() or "(none)" for p, _ in other))}
    if args.masked_text:
        folder = new_folder(args.masked_text)
        show = Engine(Rules.load({**json.loads(args.raw_rules), "mode": "full", "redact_ids": [], "keep_ids": []}),
                      [(t, k, f"[REDACTED:{k}]") for r in results for _, _, s in r.found if s.type in SPREAD
                       for t, k in [(s.text, s.type)]])
        out["masked_text"] = {}
        for i, r in enumerate((r for r in results if not r.error), 1):
            parts = []
            for b in r.texts:
                text = b.text
                for s in reversed(show.find(text)[0]):
                    text = text[:s.start] + s.replacement + text[s.end:]
                if text.strip():
                    parts.append(f"[{b.where}] {text}" if b.where != "line" else text)
            target = folder / f"{i:03d}.txt"
            private_write(target, "\n".join(parts))
            out["masked_text"][str(target)] = r.name
    print(json.dumps(out, indent=1, ensure_ascii=False))
    return 1 if any(r.error for r in results) else 0


def cell(value):
    value = str(value)
    return "'" + value if value[:1] in "=+-@\t\r" else value


def redact(args, rules):
    files, other = gather(args.paths)
    if not files:
        raise RulesError("no Word, PDF or text files found")
    results, engine = analyse(files, rules)
    labels = [n["as"] for n in rules.names if n["restorable"]]
    for r in results:
        for b in r.texts:
            for label in labels:
                if re.search(literal(label), b.text):
                    raise RulesError(f'"{label}" already appears in a document. Set a different "as" for that name')
    out = new_folder(args.out)
    (out / "clean").mkdir()
    names = safe_names(results, engine)
    log, done, failed = [], [], []
    removed = {s.text for r in results for _, _, s in r.found}
    for r in results:
        target = names[r.name]
        try:
            if r.error:
                raise Refused(r.error)
            actions = r.file.clean(args.accept_changes)
            entries = Counter()
            for block in list(r.file.blocks()):
                spans = engine.find(block.text)[0]
                for s in spans:
                    entries[(s.type, place(block, s), s.replacement)] += 1
                block.write(spans)      # also when empty: PDF pages may still hold covered text to remove
            data = r.file.save()
            problems, again = check_output(data, r.path.suffix.lower(), engine, removed)
            if problems:
                raise Refused("the final check failed: " + "; ".join(problems))
        except Refused as e:
            failed.append((r, target, str(e)))
            continue
        except Exception as e:
            failed.append((r, target, f"it could not be processed ({type(e).__name__})"))
            continue
        destination = out / "clean" / target
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(data)
        blank = getattr(r.file, "unlabelled", 0)
        if blank:
            actions.append(f"{blank} item(s) show a black box because the label did not fit")
        review, left = [], []
        for block in again.blocks():
            _, l, v = engine.find(block.text)
            left += [("", place(block, s), s) for s in l]
            review += [("", place(block, s), s) for s in v]
        ids = {(s.type, " ".join(s.text.lower().split())): i for i, _, s in reversed(r.review)}
        review = [(ids.get((s.type, " ".join(s.text.lower().split())), "-"), w, s) for _, w, s in review]
        done.append((r, target, actions, entries, review, left, hashlib.sha256(data).hexdigest()))
        log += [(target.as_posix(), kind, where, text, n) for (kind, where, text), n in entries.items()]
    with open(out / "redaction-log.csv", "w", newline="", encoding="utf-8-sig") as f:
        writer = csv.writer(f)
        writer.writerow(["file", "type", "place", "replaced_with", "times"])
        writer.writerows([[cell(c) for c in row] for row in log])
    key = {n["as"]: n["name"] for n in rules.names if n["restorable"]}
    if key and done:
        private_write(out / "PRIVATE-name-key.json", json.dumps(key, indent=1, ensure_ascii=False))
    (out / "report.md").write_text(report(rules, done, failed, other, bool(key and done)), encoding="utf-8")
    print(json.dumps({
        "clean_files": [str(out / "clean" / d[1]) for d in done],
        "not_processed": [{"file": r.name, "reason": why} for r, _, why in failed],
        "needs_decision": sum(len(review_list(d[4])) for d in done),
        "report": str(out / "report.md"), "log": str(out / "redaction-log.csv"),
        **({"private_name_key": str(out / "PRIVATE-name-key.json")} if key and done else {})}, indent=1, ensure_ascii=False))
    return 1 if failed else 0


def report(rules, done, failed, other, has_key):
    mode = "US federal court filing (Fed. R. Civ. P. 5.2)" if rules.mode == "court" else "Full redaction"
    out = ["# Redaction report", "", f"- Date: {datetime.now(timezone.utc):%Y-%m-%d %H:%M} UTC", f"- Mode: {mode}",
           f"- Files cleaned and checked: {len(done)}", f"- Files not processed: {len(failed)}", "",
           "This report does not repeat the values that were removed. A person must read every document before it is filed or shared.", ""]
    if failed:
        out += ["## Not processed", ""] + [f"- **{t.as_posix()}**: {why}." for _, t, why in failed] + [""]
    if other:
        out += [f"{len(other)} file(s) of other types were not checked.", ""]
    for r, target, actions, entries, review, left, digest in done:
        out += [f"## {target.as_posix()}", ""]
        if entries:
            out += ["| Removed | Times | Where |", "|---|---|---|"]
            kinds = defaultdict(list)
            for (kind, where, _), n in entries.items():
                kinds[kind].append((where, n))
            out += [f"| {k} | {sum(n for _, n in v)} | {', '.join(places([w for w, _ in v]))} |" for k, v in sorted(kinds.items())]
        else:
            out.append("No listed or recognised details were found.")
        out += ["", "Also done:"] + [f"- {a}" for a in actions or ["nothing else was needed"]]
        items = review_list(review)
        if items:
            out += ["", "**A person needs to decide:**"] + [
                f"- `{i['id']}` {i['type']}: `{i['hint']}` ({', '.join(i['places'])})" for i in items]
        if left:
            out += ["", "**Left in, because Rule 5.2 does not list them:** " + ", ".join(
                f"{k} ({v['count']})" for k, v in grouped(left).items())]
        checks = [*r.notes, *(f"{f['where']}: {f['problem']}" for f in r.failed if "not removed" in f["problem"])]
        checks += [k for k in r.hidden if "not removed" in k]
        if checks:
            out += ["", "**Check by eye:**"] + [f"- {n}" for n in checks]
        out += ["", f"SHA-256 of the clean file: `{digest}`", ""]
    if has_key:
        out += ["The name key is in `PRIVATE-name-key.json`. Keep it private and never send it with the clean files.", ""]
    return "\n".join(out)


def restore(args):
    source, target = Path(args.file), Path(args.out)
    if source.suffix.lower() not in (".docx", ".txt", ".md"):
        raise RulesError("names can be put back in Word and text files only. For a PDF, go back to the original")
    if target.exists():
        raise RulesError(f"{target} already exists")
    key = json.loads(Path(args.key).read_text(encoding="utf-8"))
    pattern = re.compile("|".join(literal(k) for k in sorted(key, key=len, reverse=True)))
    from detect import Span
    file, count = open_file(source), 0
    for block in list(file.blocks()):
        spans = [Span(m.start(), m.end(), "NAME", m.group(), key[m.group()]) for m in pattern.finditer(block.text) if m.group() in key]
        if spans:
            block.write(spans)
            count += len(spans)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "wb") as f:
        f.write(file.save())
    print(json.dumps({"restored": count, "file": str(target)}))
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = parser.add_subparsers(dest="command", required=True)
    for name in ("scan", "redact"):
        p = sub.add_parser(name)
        p.add_argument("paths", nargs="+")
        p.add_argument("--rules")
        p.add_argument("--mode", choices=["full", "court"])
        if name == "scan":
            p.add_argument("--masked-text", metavar="DIR")
        else:
            p.add_argument("--out", required=True)
            p.add_argument("--accept-changes", action="store_true")
    p = sub.add_parser("restore")
    p.add_argument("file")
    p.add_argument("--key", required=True)
    p.add_argument("--out", required=True)
    args = parser.parse_args()
    try:
        if args.command == "restore":
            return restore(args)
        args.raw_rules = Path(args.rules).read_text(encoding="utf-8") if args.rules else "{}"
        rules = Rules.load(json.loads(args.raw_rules), args.mode)
        return scan(args, rules) if args.command == "scan" else redact(args, rules)
    except (RulesError, OSError, json.JSONDecodeError, Refused) as e:
        print(f"Stopped: {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())

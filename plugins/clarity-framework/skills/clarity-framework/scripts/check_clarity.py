#!/usr/bin/env python3
"""Checks a Clarinet project against the framework's rules.

    python3 check_clarity.py PROJECT_FOLDER [--json]

It covers what `clarinet check` does not, so run both. Python 3.11+, no packages,
no network. Exit code: 0 clean or warnings only, 1 errors, 2 could not check.

To accept one finding, put this on the line above it, with a reason:
    ;; cf-ignore CF08: the token contract already prints this
"""
import json
import re
import sys
from pathlib import Path

try:
    import tomllib
except ModuleNotFoundError:
    sys.exit("This script needs Python 3.11 or newer.")

OLD = {
    "as-contract": "use as-contract? and list exactly what may leave the contract",
    "at-block": "removed from the language; store the value you need when it changes",
    "block-height": "use stacks-block-height, or burn-block-height for Bitcoin time",
    "get-block-info?": "use get-stacks-block-info? or get-tenure-info?",
    "with-stacking": "use with-staking",
}
WRITES = {"var-set", "map-set", "map-insert", "map-delete", "stx-transfer?", "stx-burn?", "ft-transfer?",
          "ft-mint?", "ft-burn?", "nft-transfer?", "nft-mint?", "nft-burn?"}
ADMIN = re.compile(r"owner|admin|govern|guardian|operator|deployer|minter|dao\b", re.I)
TOKEN = re.compile(r'\s+|(?P<c>;[^\n]*)|(?P<s>u?"(?:\\.|[^"\\])*")|(?P<p>[(){}])|(?P<a>[^\s(){};"]+)')


class Node(list):
    """A bracketed expression. Plain words inside it are Atom strings."""
    line = 0


class Atom(str):
    line = 0


def parse(text):
    """Returns (top-level nodes, {line: comment})."""
    root, comments = Node(), {}
    stack, pos, line = [root], 0, 1
    while pos < len(text):
        m = TOKEN.match(text, pos)
        if not m:
            raise ValueError(f"line {line}: could not read this text")
        if m["c"]:
            comments[line] = m["c"]
        elif m["p"] and m["p"] in "({":
            node = Node()
            node.line = line
            stack[-1].append(node)
            stack.append(node)
        elif m["p"]:
            if len(stack) == 1:
                raise ValueError(f"line {line}: closing bracket without an opening one")
            stack.pop()
        elif m["s"] or m["a"]:
            atom = Atom(m["s"] or m["a"].rstrip(","))
            atom.line = line
            stack[-1].append(atom)
        line += m[0].count("\n")
        pos = m.end()
    if len(stack) > 1:
        raise ValueError(f"line {stack[-1].line}: this bracket is never closed")
    return list(root), comments


def walk(node):
    yield node
    if isinstance(node, Node):
        for child in node:
            yield from walk(child)


def atoms(node):
    return [n for n in walk(node) if isinstance(n, Atom)]


def calls(node, name):
    return [n for n in walk(node) if isinstance(n, Node) and n and n[0] == name]


def above(node, comments):
    """The comment lines directly above a node."""
    found, line = [], node.line - 1
    while line in comments:
        found.append(comments[line])
        line -= 1
    return " ".join(found)


class Contract:
    def __init__(self, path, text):
        self.path, self.found, self.addresses = path, [], set()
        self.top, self.comments = parse(text)
        self.functions = {}
        for node in self.top:
            if (isinstance(node, Node) and len(node) > 2 and isinstance(node[1], Node) and node[1]
                    and node[0] in ("define-public", "define-private", "define-read-only")):
                self.functions[node[1][0]] = node

    def simnet(self, node):
        return "#[env(simnet)]" in above(node, self.comments)

    def add(self, rule, level, line, message, fix):
        for near in (line, line - 1):
            m = re.search(r"cf-ignore\s+(CF\d+)\s*:\s*\S+", self.comments.get(near, ""))
            if m and m[1] == rule:
                return
        self.found.append({"file": self.path, "line": line, "rule": rule, "level": level,
                           "message": message, "fix": fix})

    def reach(self, fn):
        """A function plus the contract's own functions it calls."""
        seen, todo = [], [fn]
        while todo:
            node = todo.pop()
            if any(node is s for s in seen):
                continue
            seen.append(node)
            for n in walk(node):
                if isinstance(n, Node) and n and isinstance(n[0], Atom) and n[0] in self.functions:
                    todo.append(self.functions[n[0]])
        return seen

    def check(self):
        for node in self.top:
            if isinstance(node, Node) and not self.simnet(node):
                self.check_everywhere(node)
        for name, fn in self.functions.items():
            self.check_fuzz(name, fn)
            if not self.simnet(fn):
                self.check_function(name, fn)
        return self.found

    def check_everywhere(self, node):
        for a in atoms(node):
            if a in OLD:
                self.add("CF02", "error", a.line, f"`{a}` is not available in Clarity 7.", OLD[a])
            if re.search(r"\.pox(-[234])?$", a) and a.startswith("'"):
                self.add("CF03", "error", a.line, f"`{a}` is a retired staking contract.",
                         "use pox-5; see references/staking-pox5.md")
            if re.match(r"'S[TN][0-9A-Z]{20,}", a) and a not in self.addresses:
                self.addresses.add(a)
                self.add("CF13", "error", a.line, f"Testnet address `{a[1:]}` written into the contract.",
                         "write the mainnet address; Clarinet swaps pox-5, sBTC and requirements on other networks")
        for n in calls(node, "with-all-assets-unsafe"):
            self.add("CF04", "error", n.line, "`with-all-assets-unsafe` removes every spending limit.",
                     "list the exact assets and amounts with with-stx, with-ft or with-nft")

    def check_fuzz(self, name, fn):
        kind = next((k for k in ("test-", "invariant-") if name.startswith(k)), None)
        if not kind:
            return
        if not self.simnet(fn):
            self.add("CF11", "error", fn.line, f"Test function `{name}` would be deployed to the real network.",
                     "put ;; #[env(simnet)] on the line above it")
        want = "define-private" if kind == "test-" else "define-read-only"
        if fn[0] != want:
            self.add("CF11", "error", fn.line, f"`{name}` must use {want}.",
                     "Rendezvous skips it otherwise, and still reports success")

    def check_function(self, name, fn):
        # CF05: owner checks that a phishing contract can pass.
        direct = any("tx-sender" in n and "contract-caller" in n for n in calls(fn, "is-eq"))
        for n in calls(fn, "is-eq"):
            inside = atoms(n)
            if "tx-sender" in inside and not direct and any(ADMIN.search(a) for a in inside):
                self.add("CF05", "error", n.line, f"`{name}` checks the owner with tx-sender alone.",
                         "also require (is-eq tx-sender contract-caller), or a phishing contract can act as the owner")
        # CF06: inside as-contract? the contract is tx-sender, so it pays itself.
        for block in calls(fn, "as-contract?"):
            for n in walk(block):
                if not isinstance(n, Node) or not n:
                    continue
                to = None
                if n[0] in ("stx-transfer?", "stx-transfer-memo?") and len(n) > 3:
                    to = n[3]
                elif n[0] in ("ft-transfer?", "nft-transfer?") and len(n) > 4:
                    to = n[4]
                elif n[0] == "contract-call?" and len(n) > 5 and n[2] == "transfer":
                    to = n[5]
                if to == "tx-sender":
                    self.add("CF06", "error", n.line, f"`{name}` sends the asset back to the contract itself.",
                             "save tx-sender in a let binding before as-contract? and send to that")
        # CF07: bare error codes.
        for n in calls(fn, "err"):
            if len(n) == 2 and isinstance(n[1], Atom) and re.fullmatch(r"u\d+", n[1]):
                self.add("CF07", "warning", n.line, f"`{name}` returns the bare code {n[1]}.",
                         "define it once as an ERR_ constant")
        # CF09: calling a contract the caller chose.
        for param in fn[1][1:]:
            if not (isinstance(param, Node) and len(param) == 2 and str(param[1]).startswith("<")):
                continue
            checked = any(len(n) > 1 and n[1] == param[0] for n in calls(fn, "contract-of"))
            used = [n for n in calls(fn, "contract-call?") if len(n) > 1 and n[1] == param[0]]
            if used and not checked:
                self.add("CF09", "error", used[0].line, f"`{name}` calls `{param[0]}`, a contract chosen by the caller.",
                         "compare (contract-of ...) with an approved contract first")
        if fn[0] != "define-public":
            return
        # CF08: state changes nobody can see.
        reach = self.reach(fn)
        if any(calls(f, w) for f in reach for w in WRITES) and not any(calls(f, "print") for f in reach):
            self.add("CF08", "warning", fn.line, f"`{name}` changes state without a print event.",
                     'add (print { event: "...", ... }) so apps and indexers can follow it')
        # CF10: the staking callback.
        if name == "validate-stake!" and not any(
                "contract-caller" in atoms(n) and any(a.endswith(".pox-5") for a in atoms(n))
                for f in reach for n in calls(f, "is-eq")):
            self.add("CF10", "error", fn.line, "Anyone can call `validate-stake!` directly.",
                     "require contract-caller to be the pox-5 contract")


def check_project(root):
    manifest = root / "Clarinet.toml"
    if not manifest.is_file():
        raise ValueError(f"No Clarinet.toml in {root}")
    config = tomllib.loads(manifest.read_text(encoding="utf-8"))
    lines = manifest.read_text(encoding="utf-8").splitlines()
    contracts = config.get("contracts", {})
    if not contracts:
        raise ValueError("Clarinet.toml lists no contracts, so nothing was checked.")
    tests = "\n".join(p.read_text(encoding="utf-8") for ext in ("ts", "js", "mts", "mjs")
                      for p in sorted((root / "tests").rglob(f"*.{ext}")))
    found = []
    for name, entry in contracts.items():
        line = next((i for i, t in enumerate(lines, 1) if re.match(rf'\[contracts\."?{re.escape(name)}"?\]', t)), 1)
        if entry.get("clarity_version") != 7 or str(entry.get("epoch")) not in ("latest", "4.1"):
            found.append({"file": "Clarinet.toml", "line": line, "rule": "CF01", "level": "error",
                          "message": f"`{name}` is not set to Clarity 7.",
                          "fix": 'set clarity_version = 7 and epoch = "latest"; the network rejects older versions'})
        contract = Contract(entry["path"], (root / entry["path"]).read_text(encoding="utf-8"))
        contract.check()
        for fn_name, fn in contract.functions.items():
            if fn[0] == "define-public" and not contract.simnet(fn) and not re.search(
                    rf"""["'`]{re.escape(fn_name)}["'`]""", tests):
                contract.add("CF12", "warning", fn.line, f"`{fn_name}` is not called by name in any test.",
                             "add a test for the success case and each error")
        found += contract.found
    ignored = (root / ".gitignore").read_text(encoding="utf-8") if (root / ".gitignore").is_file() else ""
    for net in ("Mainnet", "Testnet"):
        if (root / f"settings/{net}.toml").is_file() and f"settings/{net}.toml" not in ignored:
            found.append({"file": f"settings/{net}.toml", "line": 1, "rule": "CF14", "level": "error",
                          "message": "This file can hold a seed phrase and is not in .gitignore.",
                          "fix": f"add **/settings/{net}.toml to .gitignore before the next commit"})
    return len(contracts), found


def main():
    args = [a for a in sys.argv[1:] if a != "--json"]
    if len(args) != 1 or args[0] in ("-h", "--help"):
        print(__doc__)
        return 2
    try:
        count, found = check_project(Path(args[0]))
    except (ValueError, KeyError, OSError) as e:
        print(f"Could not check: {e}", file=sys.stderr)
        return 2
    errors = sum(f["level"] == "error" for f in found)
    if "--json" in sys.argv:
        print(json.dumps({"contracts": count, "errors": errors, "findings": found}, indent=2))
    else:
        for f in sorted(found, key=lambda f: (f["level"], f["file"], f["line"])):
            print(f"{f['level'].upper():7} {f['rule']}  {f['file']}:{f['line']}\n        {f['message']}\n        Fix: {f['fix']}\n")
        s = "" if count == 1 else "s"
        print(f"{count} contract{s} checked: {errors} errors, {len(found) - errors} warnings.")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())

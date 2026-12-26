"""Tests for the clarity-framework scripts. No Clarinet needed, except where noted."""
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SKILL = Path(__file__).resolve().parent.parent / "plugins/clarity-framework/skills/clarity-framework"
CHECK = SKILL / "scripts/check_clarity.py"
NEW = SKILL / "scripts/new_project.py"
MANIFEST = '[project]\nname = "x"\n\n[contracts.c]\npath = "contracts/c.clar"\nclarity_version = 7\nepoch = "latest"\n'
OWNER = "(define-data-var contract-owner principal tx-sender)\n"
POX = "'SP000000000000000000002Q6VF78.pox-5"


def run(project):
    p = subprocess.run([sys.executable, CHECK, project, "--json"], capture_output=True, text=True)
    return p, (json.loads(p.stdout)["findings"] if p.stdout else [])


class Checker(unittest.TestCase):
    def setUp(self):
        self.dir = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.dir)

    def rules(self, source, manifest=MANIFEST, tests='"f" "g"'):
        for d in ("contracts", "tests"):
            (self.dir / d).mkdir(exist_ok=True)
        (self.dir / "Clarinet.toml").write_text(manifest)
        (self.dir / "contracts/c.clar").write_text(source)
        (self.dir / "tests/c.test.ts").write_text(tests)
        return [(f["rule"], f["line"]) for f in run(self.dir)[1]]

    def test_starters_are_clean(self):
        # The package stores contracts as .clar.txt, which new_project.py renames.
        project = self.dir / "project"
        shutil.copytree(SKILL / "template", project)
        for f in (project / "contracts").glob("*.clar.txt"):
            f.rename(f.with_suffix(""))
        p, found = run(project)
        self.assertEqual((p.returncode, found), (0, []))

    def test_01_version(self):
        for old in ("clarity_version = 6", ""):
            self.assertEqual(self.rules("", MANIFEST.replace("clarity_version = 7", old)), [("CF01", 4)])
        self.assertEqual(self.rules("", MANIFEST.replace('"latest"', "4.0")), [("CF01", 4)])
        self.assertEqual(self.rules("", MANIFEST.replace('"latest"', "4.1")), [])

    def test_02_removed_names(self):
        src = "(define-read-only (f)\n  (list (as-contract tx-sender)\n    block-height))"
        self.assertEqual(self.rules(src), [("CF02", 2), ("CF02", 3)])
        self.assertEqual(self.rules('(define-read-only (f) "block-height") ;; block-height'), [])

    def test_03_old_pox(self):
        src = "(define-read-only (f) (contract-call? %s get-pox-info))"
        self.assertEqual(self.rules(src % POX.replace("pox-5", "pox-4")), [("CF03", 1)])
        self.assertEqual(self.rules(src % POX), [])

    def test_04_unlimited_allowance(self):
        self.assertEqual(self.rules("(define-private (f) (as-contract? ((with-all-assets-unsafe)) true))"), [("CF04", 1)])

    def test_05_owner_check(self):
        bad = OWNER + "(define-private (f)\n  (is-eq tx-sender (var-get contract-owner)))"
        self.assertEqual(self.rules(bad), [("CF05", 3)])
        pending = OWNER + "(define-private (f)\n  (is-eq (some tx-sender) (var-get pending-owner)))"
        self.assertEqual(self.rules(pending), [("CF05", 3)])
        good = OWNER + "(define-private (f) (and (is-eq tx-sender contract-caller) (is-eq tx-sender (var-get contract-owner))))"
        self.assertEqual(self.rules(good), [])
        self.assertEqual(self.rules(OWNER + "(define-private (f) (is-eq contract-caller (var-get contract-owner)))"), [])
        self.assertEqual(self.rules("(define-private (f (sender principal)) (is-eq tx-sender sender))"), [])

    def test_06_pays_itself(self):
        src = "(define-private (f)\n  (as-contract? ((with-stx u1))\n    (try! (stx-transfer? u1 tx-sender %s))))"
        self.assertEqual(self.rules(src % "tx-sender"), [("CF06", 3)])
        self.assertEqual(self.rules(src % "user"), [])
        ft = "(define-private (f) (as-contract? () (try! (contract-call? .t transfer u1 tx-sender %s none))))"
        self.assertEqual(self.rules(ft % "tx-sender"), [("CF06", 1)])
        self.assertEqual(self.rules(ft % "user"), [])

    def test_07_bare_error(self):
        self.assertEqual(self.rules("(define-private (f) (err u5))"), [("CF07", 1)])
        self.assertEqual(self.rules("(define-constant ERR_X (err u5))\n(define-private (f) ERR_X)"), [])

    def test_08_silent_change(self):
        src = "(define-data-var n uint u0)\n(define-private (h) (var-set n u1))\n(define-public (f) (begin (h) %s (ok true)))"
        self.assertEqual(self.rules(src % ""), [("CF08", 3)])
        self.assertEqual(self.rules(src % '(print { event: "f" })'), [])

    def test_08_ignore_needs_a_reason(self):
        src = "(define-data-var n uint u0)\n%s\n(define-public (f) (ok (var-set n u1)))"
        self.assertEqual(self.rules(src % ";; cf-ignore CF08: internal counter"), [])
        self.assertEqual(self.rules(src % ";; cf-ignore CF08:"), [("CF08", 3)])
        self.assertEqual(self.rules(src % ";; cf-ignore CF07: wrong rule"), [("CF08", 3)])

    def test_09_unknown_contract(self):
        src = "(define-read-only (f (t <ft>)) (begin %s (contract-call? t get-name)))"
        self.assertEqual(self.rules(src % ""), [("CF09", 1)])
        self.assertEqual(self.rules(src % "(is-eq (contract-of t) (var-get approved))"), [])

    def test_10_staking_callback(self):
        src = "(define-public (validate-stake! (s principal)) (begin %s (ok true)))"
        t = '"validate-stake!"'
        self.assertEqual(self.rules(src % "", tests=t), [("CF10", 1)])
        self.assertEqual(self.rules(src % "(is-eq contract-caller tx-sender)", tests=t), [("CF10", 1)])
        self.assertEqual(self.rules(src % f"(is-eq contract-caller {POX})", tests=t), [])

    def test_11_fuzz_functions(self):
        note = ";; #[env(simnet)]\n"
        self.assertEqual(self.rules("(define-private (test-a) (ok true))"), [("CF11", 1)])
        self.assertEqual(self.rules(note + "(define-public (test-a) (ok true))"), [("CF11", 2)])
        self.assertEqual(self.rules(note + ";; more\n(define-private (test-a) (ok true))"), [])
        self.assertEqual(self.rules(note + "(define-read-only (invariant-a) true)"), [])

    def test_12_untested(self):
        src = "(define-public (f) (ok true))\n(define-public (h) (ok true))"
        self.assertEqual(self.rules(src), [("CF12", 2)])

    def test_13_testnet_address(self):
        src = "(define-read-only (f) (contract-call? 'ST000000000000000000002AMW42H.pox-5 get-pox-info))"
        self.assertEqual(self.rules(src), [("CF13", 1)])

    def test_14_seed_phrase_file(self):
        (self.dir / "settings").mkdir()
        (self.dir / "settings/Mainnet.toml").write_text("")
        self.assertEqual(self.rules(""), [("CF14", 1)])
        (self.dir / ".gitignore").write_text("**/settings/Mainnet.toml\n")
        self.assertEqual(self.rules(""), [])

    def test_never_passes_when_it_could_not_check(self):
        for source, manifest in (("(define-private (f)", MANIFEST), ("(ok 1))", MANIFEST), ("", '[project]\nname = "x"\n')):
            self.rules(source, manifest)
            p, _ = run(self.dir)
            self.assertEqual(p.returncode, 2, p.stdout)
        self.assertEqual(run(self.dir / "missing")[0].returncode, 2)


class NewProject(unittest.TestCase):
    def new(self, *args):
        return subprocess.run([sys.executable, NEW, *args], capture_output=True, text=True)

    def test_refuses_existing_folder_and_unknown_starter(self):
        with tempfile.TemporaryDirectory() as d:
            self.assertIn("already exists", self.new(d + "/../" + Path(d).name).stderr)
            self.assertIn("Unknown starter", self.new(d + "/a", "--contracts", "nope").stderr)
            self.assertIn("folder name", self.new(d + "/1 bad").stderr)

    @unittest.skipUnless(shutil.which("clarinet"), "Clarinet is not installed")
    def test_every_single_starter_is_a_clean_project(self):
        with tempfile.TemporaryDirectory() as d:
            for c in ("token", "nft", "vault", "signer-manager"):
                p = self.new(f"{d}/{c}", "--contracts", c)
                self.assertEqual(p.returncode, 0, p.stderr)
                self.assertEqual(run(f"{d}/{c}")[1], [])
                self.assertEqual((Path(d) / c / "Clarinet.toml").read_text().count("[contracts."), 1)


if __name__ == "__main__":
    unittest.main()

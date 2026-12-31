"""Real temporary Git trees and the release workflow's actual planning and gate steps."""
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from textwrap import dedent

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from ci_scope import classify  # noqa: E402

WORKFLOW = (ROOT / ".github/workflows/database.yml").read_text()
PARTIES = Path("web/parties.js")
STYLES = Path("web/style.css")
PLANNER = Path("scripts/ci_scope.py")
BUTTON = "button('查看详情', 'open-party', 'secondary', row.id)"
COPY = BUTTON.replace("查看详情", "查看明细")
STYLE = ".bank-row p { margin-bottom: 6px; }"


def step(marker, **env):
    # Exercise the real literal Bash block. A missing step must break this test.
    source = WORKFLOW.split(marker + "\n", 1)[1]
    block = re.search(r"^        run: \|\n((?:          .*\n)+)", source, re.M)[1]
    return subprocess.run(["bash", "-c", dedent(block)], text=True, capture_output=True,
                          env={"PATH": os.environ["PATH"], "GITHUB_EVENT_NAME": "pull_request",
                               "GITHUB_STEP_SUMMARY": os.devnull, "GITHUB_OUTPUT": os.devnull, **env})


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


class Scope(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.addCleanup(os.chdir, Path.cwd())
        os.chdir(folder.name)
        git("init", "-q")
        git("config", "user.name", "Test")
        git("config", "user.email", "ci@example.invalid")
        for folder in ("web", "scripts", "acceptance/accounts"):
            Path(folder).mkdir(parents=True)
        PARTIES.write_text(BUTTON)
        STYLES.write_text(STYLE)
        Path("web/trade.js").write_text("button('确认删除', 'delete-sale')")
        self.first = self.commit()
        PLANNER.write_bytes((ROOT / PLANNER).read_bytes())
        self.base = self.commit()

    def commit(self):
        git("add", ".")
        git("commit", "-qm", "synthetic")
        return git("rev-parse", "HEAD")

    def classify(self, path, content, expected, base=None):
        path.write_text(content)
        self.assertEqual(classify(base or self.base, self.commit())[0], expected)

    def test_copy_and_label_dependencies(self):
        self.classify(PARTIES, COPY, "quick")
        for path in ("acceptance/accounts/browser.mjs", "web/main.js"):
            with self.subTest(path=path):
                PARTIES.write_text(BUTTON)
                Path(path).write_text("button(page, '查看详情')" if path.startswith("acceptance")
                                      else "if (target.textContent === '查看明细') act()")
                base = self.commit()
                self.classify(PARTIES, COPY, "full", base)
                Path(path).unlink()

    def test_no_dictionary_or_fixed_declaration(self):
        pager = "button('上一页', 'previous')"
        PARTIES.write_text(pager)
        base = self.commit()
        for text in ("返回上一页", "向前翻页", "回看前页"):
            self.classify(PARTIES, pager.replace("上一页", text), "quick", base)
        self.classify(PARTIES, "button('回看前页', 'previous'); approve()", "full", base)
        self.classify(PARTIES, "button('回看前页', 'approve')", "full", base)
        PARTIES.write_text("button('提交', 'submit')")
        base = self.commit()
        self.classify(PARTIES, "button('立即提交', 'submit')", "full", base)
        style = ".bank-list header {\n  padding: 4px 10px;\n  gap: 8px;\n}"
        STYLES.write_text(style)
        base = self.commit()
        self.classify(STYLES, style.replace("4px", "5px").replace("8px", "11px"), "parties", base)
        self.classify(STYLES, style.replace("4px", "5px").replace("header", "header, form"), "full", base)

    def test_existing_regressions_drive_setup(self):
        for kind, file, chromium in [("service", "test_owner.py", "no"), ("database", "test_db.py", "no"),
                                     ("browser", "owner.test.mjs", "yes")]:
            PARTIES.write_text(BUTTON)
            path = Path("acceptance/standalone") / kind / file
            path.parent.mkdir(parents=True)
            path.write_text("synthetic")
            base = self.commit()
            PARTIES.write_text(COPY)
            candidate = self.candidate(base, self.commit())
            self.assertEqual(step("id: scope", **candidate).returncode, 0)
            files = len(list(Path("acceptance/standalone").glob("*/*")))
            expected = f"mode=quick\nfiles={files}\nchromium={chromium}\n"
            self.assertTrue(Path(".git/out").read_text().endswith(expected))
            path.write_text("changed")
            self.assertEqual(classify(base, self.commit())[0], "full")

    def test_single_page_only(self):
        self.classify(STYLES, STYLE.replace("6px", "10px"), "parties")
        for rule in ("99vw", "6px; display: none", "url(test)", "6px; } .files { position: fixed"):
            self.classify(STYLES, STYLE.replace("6px", rule), "full")
        STYLES.write_text(STYLE)
        focus = "case 'reset-search':\n        filters.reset();\n        filters.elements.query.focus();"
        PARTIES.write_text(focus)
        base = self.commit()
        self.classify(PARTIES, focus.replace("focus()", "focus({ preventScroll: true })"), "full", base)
        self.classify(PARTIES, focus.replace("focus()", "submit()"), "full", base)

    def test_no_partial_match_or_untrusted_exemption(self):
        for value in ("确认删除", "查看明细\\n", "查看明细' + total + '"):
            self.classify(PARTIES, BUTTON.replace("查看详情", value), "full")
        self.classify(PARTIES, COPY.replace("open-party", "delete-sale"), "full")
        for logic in ("amount++", "pay()", "approve()", "role = 'owner'", "upload()", "history.pop()", "unlock()"):
            self.classify(PARTIES, COPY + "; " + logic, "full")
        PARTIES.write_text(COPY)
        PARTIES.chmod(0o755)
        self.assertEqual(classify(self.base, self.commit())[0], "full")
        PARTIES.chmod(0o644)
        self.classify(STYLES, STYLE.replace("6px", "8px"), "full")
        PARTIES.unlink()
        PARTIES.symlink_to("style.css")
        STYLES.write_text(STYLE)
        self.assertEqual(classify(self.base, self.commit())[0], "full")
        PARTIES.unlink()
        PARTIES.write_text(BUTTON)
        for name in ("unknown", "web/new.js", "database/migrations/new.sql", "scripts/ci_scope.py",
                     "acceptance/accounts/browser.mjs", ".github/workflows/database.yml",
                     "acceptance/standalone/service/test_order.py"):
            path = Path(name)
            path.parent.mkdir(exist_ok=True, parents=True)
            path.write_text("initial")
            base = self.commit()
            self.classify(path, "changed", "full", base)
        with self.assertRaises(ValueError):
            classify("main", self.base)
        with self.assertRaises(subprocess.CalledProcessError):
            classify("a" * 40, self.base)

    def candidate(self, base, head):
        merge = git("commit-tree", head + "^{tree}", "-p", base, "-p", head, "-m", "test merge")
        git("checkout", "-q", "--detach", merge)
        return dict(BASE=base, PR_HEAD=head, GITHUB_SHA=merge, RUNNER_TEMP=".git", GITHUB_OUTPUT=".git/out")

    def test_trusted_plan_and_identity(self):
        install = self.candidate(self.first, self.base)
        self.assertEqual(step("id: scope", **install).returncode, 0)
        self.assertEqual(Path(".git/out").read_text(), "mode=full\nfiles=0\nchromium=yes\n")
        PARTIES.write_text(COPY)
        change = self.candidate(self.base, self.commit())
        self.assertEqual(step("id: scope", **change).returncode, 0)
        self.assertTrue(Path(".git/out").read_text().endswith("mode=quick\nfiles=0\nchromium=no\n"))
        for key in ("BASE", "PR_HEAD", "GITHUB_SHA"):
            self.assertNotEqual(step("id: scope", **{**change, key: self.first}).returncode, 0)
        PLANNER.write_text("print('quick')")
        bad = self.commit()
        proposal = self.candidate(self.base, bad)
        self.assertEqual(step("id: scope", **proposal).returncode, 0)
        self.assertTrue(Path(".git/out").read_text().endswith("mode=full\nfiles=0\nchromium=yes\n"))
        for script in ("raise ValueError()", "print('unknown')", ""):
            PLANNER.write_text(script)
            base = self.commit()
            PLANNER.write_text("print('quick')")
            self.assertNotEqual(step("id: scope", **self.candidate(base, self.commit())).returncode, 0)


class Summary(unittest.TestCase):
    def test_results(self):
        def check(expected, **env):
            result = step("name: Require every planned group and actual counts", **env)
            self.assertEqual(result.returncode == 0, expected, (env, result.stderr))

        full = dict(MODE="full", BUILD="success", SERVICE="success", MIGRATION="success", ACCOUNTS="29",
                    BROWSER="success", WEB="26", RUNNER="success", FILES="2", STANDALONE="3")
        page = dict(full, MODE="parties", SERVICE="skipped", MIGRATION="", ACCOUNTS="", WEB="9")
        copy = dict(page, MODE="quick", WEB="")
        empty = dict(copy, FILES="0", BROWSER="skipped", RUNNER="", STANDALONE="")
        reuse = dict(empty, MODE="reuse", GITHUB_EVENT_NAME="push", FILES="")
        for case in (full, page, copy, empty, reuse, dict(full, FILES="0", STANDALONE="0")):
            check(True, **case)
            for field, state in case.items():
                if state == "success":
                    for value in ("failure", "skipped", "cancelled", ""):
                        check(False, **{**case, field: value})
        for field, value in (("ACCOUNTS", "28"), ("WEB", "25"), ("STANDALONE", "1"), ("FILES", ""),
                             ("MODE", "unknown"), ("MODE", ""), ("WEB", "0")):
            check(False, **{**full, field: value})
        check(False, **dict(page, WEB="8"))
        check(False, **dict(empty, FILES="1"))
        check(False, **dict(empty, GITHUB_EVENT_NAME="push"))
        check(False, **dict(reuse, GITHUB_EVENT_NAME="pull_request"))

    def test_description_edits_not_subscribed(self):
        for name in ("database", "demo-ci", "acceptance-integrity"):
            workflow = (ROOT / f".github/workflows/{name}.yml").read_text()
            events = re.search(r"^    types: \[(.+)]$", workflow, re.M)[1].split(", ")
            self.assertNotIn("edited", events)
            self.assertTrue({"opened", "synchronize", "reopened"} <= set(events))


if __name__ == "__main__":
    unittest.main(verbosity=2)

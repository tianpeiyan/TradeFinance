"""Exercise the CI selector via its actual CLI in a temporary Git repository."""
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SCRIPT = Path(__file__).resolve().with_name("ci_scope.py")


class ScopeTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.git("init", "-q")
        self.write("README.md")
        self.write("database/manage.py")
        self.base = self.commit()

    def git(self, *args):
        return subprocess.check_output([
            "git", "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
            "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", *args,
        ], cwd=self.root, text=True).strip()

    def write(self, name):
        path = self.root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text("sample\n", encoding="utf-8")

    def commit(self):
        self.git("add", "--all")
        self.git("commit", "-qm", "scope fixture")
        return self.git("rev-parse", "HEAD")

    def check(self, expected, base=None, candidate="HEAD"):
        base = base or self.base
        result = subprocess.run(
            [sys.executable, "-I", str(SCRIPT), base, candidate],
            cwd=self.root, capture_output=True, text=True,
        )
        if expected is None:
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(result.stdout, "")
        else:
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(result.stdout, expected + "\n")
            self.assertIn(base, result.stderr)
            self.assertIn(self.git("rev-parse", "HEAD"), result.stderr)

    def test_only_known_docs_and_database_files(self):
        (self.root / "README.md").write_text("updated\n")
        self.write("docs/roadmap.md")
        self.commit()
        self.check("quick")
        (self.root / "database/manage.py").write_text("updated\n")
        self.write("database/migrations/0002/05_permissions.sql")
        self.write("database/provision.sql")
        head = self.commit()
        self.check("quick", candidate=head)
        self.check("quick", base=self.git("rev-parse", "HEAD^"))

    def test_other_paths_force_full(self):
        previous = self.base
        for name in (
            "src/app.js", "index.html", "package-lock.json", "database/requirements.txt",
            "docs/database/v1/tests/payments.sql", "docs/database/v1/tests/README.md",
            "docs/delivery-31/contract.md", "docs/issue_template.md", "AGENTS.md",
            ".github/workflows/demo-ci.yml", "scripts/ci_scope.py", "acceptance/new.md",
            "database/migrations/next/01.sql", "database/migrations/0002/01.sql\nREADME.md",
            "unknown.md",
        ):
            with self.subTest(path=name):
                self.write(name)
                current = self.commit()
                self.check("full", base=previous)
                previous = current

    def test_checks_entire_range_even_after_doc_only_update(self):
        self.write("src/app.js")
        self.commit()
        self.write("docs/roadmap.md")
        self.commit()
        self.check("full")

    def test_rename_deletion_mode_and_symlink(self):
        old = self.root / "README.md"
        new = self.root / "docs" / "roadmap.md"
        new.parent.mkdir()
        old.rename(new)
        renamed = self.commit()
        self.check("full")
        new.unlink()
        deleted = self.commit()
        self.check("full", base=renamed)
        old.symlink_to("database/manage.py")
        linked = self.commit()
        self.check("full", base=deleted)
        self.git("update-index", "--chmod=+x", "database/manage.py")
        self.git("commit", "-qm", "mode change")
        self.check("full", base=linked)

    def test_empty_diff_and_invalid_refs(self):
        self.check("full")
        self.check(None, base="HEAD")
        self.check(None, base="f" * 40)
        self.write("docs/roadmap.md")
        other = self.commit()
        self.check(None, candidate=self.base)
        self.git("checkout", "--detach", "-q", self.base)
        self.check(None, base=other)


if __name__ == "__main__":
    unittest.main()

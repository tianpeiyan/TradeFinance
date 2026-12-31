"""Exercise discovery and the actual unittest and Playwright runners on synthetic files."""
import sys
import tempfile
import unittest
from contextlib import chdir
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import run_acceptance as runner  # noqa: E402

SERVICE = Path("acceptance/standalone/service/test_owner.py")
DATABASE = Path("acceptance/standalone/database/test_owner.py")
BROWSER = Path("acceptance/standalone/browser/owner.test.mjs")
PY = """from standalone import ServiceCase
class Check(ServiceCase):
    def test_first(self):
        self.assertTrue(self.owner)
"""
JS = """import { test, expect } from '@playwright/test';
test('first', () => expect(1).toBe(1));
"""


class Repository(unittest.TestCase):
    def setUp(self):
        self.enterContext(chdir(self.enterContext(tempfile.TemporaryDirectory())))
        for path in (SERVICE, DATABASE, BROWSER):
            path.parent.mkdir(parents=True)
        Path("node_modules").symlink_to(runner.ROOT / "node_modules")
        runner.git("init", "-q")
        runner.git("config", "user.name", "Acceptance test")
        runner.git("config", "user.email", "test@example.invalid")
        self.base = self.commit()

    def commit(self):
        runner.git("add", "acceptance")
        runner.git("commit", "-qm", "snapshot", "--allow-empty")
        return runner.git("rev-parse", "HEAD").strip()


class Runner(Repository):
    def test_plan(self):
        self.assertEqual(runner.plan(self.base, []), {})
        SERVICE.write_text(PY)
        old = self.commit()
        BROWSER.write_text(JS)
        DATABASE.write_text("# synthetic")
        self.commit()
        BROWSER.write_text(JS + "\n")
        current = self.commit()
        files = runner.plan(old, [])
        self.assertEqual(list(files), [str(SERVICE), str(BROWSER), str(DATABASE)])
        self.assertEqual(files, runner.plan(current, []))
        for path, blob in files.items():
            runner.check_file(path, blob)
        SERVICE.write_text("# different from Git")
        with self.assertRaisesRegex(AssertionError, "Changed checkout"):
            runner.check_file(str(SERVICE), files[str(SERVICE)])
        SERVICE.unlink()
        self.commit()
        with self.assertRaisesRegex(AssertionError, "Missing regressions"):
            runner.plan(old, [])

    def test_unittest(self):
        SERVICE.write_text(PY + "Alias = Check")
        self.assertEqual(runner.python_tests(SERVICE, "synthetic"), 1)
        for body in ("", "import unittest", "raise SystemExit(0)",
                     PY + "    def test_later(self): self.fail()",
                     PY + "    def test_later(self): self.skipTest('skip')",
                     PY + "    async def test_later(self): self.fail()",
                     PY + "    def test_later(self): self.fail(); yield 1",
                     PY + "    def test_later(self): return False",
                     PY + "def setUpModule(): raise RuntimeError()",
                     PY + "def test_later(): raise RuntimeError()",
                     PY + "    def test_later(self): __import__('os')._exit(0)",
                     PY + "def load_tests(loader, cases, pattern): return cases"):
            with self.subTest(body=body), self.assertRaises(AssertionError):
                SERVICE.write_text(body)
                runner.python_tests(SERVICE, "synthetic")

    def test_unittest_filters_cannot_hide_failures(self):
        for setting in ("defaultTestLoader.testNamePatterns = ['*.test_first']",
                        "defaultTestLoader.testMethodPrefix = 'test_first'",
                        "TestLoader.testMethodPrefix = 'test_first'"):
            with self.subTest(setting=setting), self.assertRaisesRegex(AssertionError, "1/2 passed"):
                SERVICE.write_text("import unittest\n" + PY + "    def test_later(self): self.fail()\n"
                                   + "unittest." + setting)
                runner.python_tests(SERVICE, "synthetic")

    def test_playwright_generators(self):
        for callback in ("function*", "async function*"):
            with self.subTest(callback=callback), self.assertRaisesRegex(AssertionError, "generator functions"):
                BROWSER.write_text(JS + "test('second', " + callback + "() { expect(1).toBe(2); yield 3; });")
                runner.browser(BROWSER, "synthetic")

    def test_playwright(self):
        BROWSER.write_text(JS + "test.describe('nested', () => test('second', () => {}));")
        BROWSER.with_name("also-owner.test.mjs").write_text(JS + "throw Error('wrong file');")
        self.assertEqual(runner.browser(BROWSER, "synthetic"), 2)
        for body in ("", "process.exit(0);", JS + "test('bad', () => expect(1).toBe(2));",
                     JS + "test.skip('skip', () => {});", JS + "test.only('focus', () => {});",
                     JS + "test('stop', () => process.exit(0));"):
            with self.subTest(body=body), self.assertRaises(AssertionError):
                BROWSER.write_text(body)
                runner.browser(BROWSER, "synthetic")


class Live(Repository):
    """Optional end-to-end reproduction after building the site and installing Chromium."""
    def test_release(self):
        for path in ("server", "database", "acceptance/accounts"):
            Path(path).symlink_to(runner.ROOT / path)
        SERVICE.write_text(PY + """        self.request("me", expected=401)
        self.assertEqual(self.request("me", cookie=self.owner)[0]["role"], "owner")
""")
        DATABASE.write_text("""from standalone import DatabaseCase
class Check(DatabaseCase):
    def test_empty(self):
        self.assertEqual(self.db.execute("SELECT current_user").fetchone()[0], "tf_runtime")
        self.assertEqual(self.db.execute("SELECT count(*) FROM tf.app_user").fetchone()[0], 0)
""")
        BROWSER.write_text("""import { test, expect } from '../../accounts/owner.mjs';
test('owner', async ({ page }) => {
  await page.getByRole('button', { name: '开通账号', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
""")
        self.commit()
        SERVICE.write_text(SERVICE.read_text() + "\n")
        self.commit()
        files = runner.plan(self.base, [])
        self.assertEqual(set(files), {str(SERVICE), str(BROWSER), str(DATABASE)})
        for name, blob in files.items():
            with self.subTest(file=name):
                self.assertEqual(runner.run_file(runner.check_file(name, blob)), 1)


if __name__ == "__main__":
    unittest.main(defaultTest="Runner", verbosity=2)

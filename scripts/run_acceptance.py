"""Run each standalone release test in its own process and disposable PostgreSQL cluster."""
import argparse
import json
import os
import re
import subprocess
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / "scripts"), str(ROOT / "acceptance/accounts")]
import standalone  # noqa: E402
import test_accounts as tf  # noqa: E402
from check_delivery31_contract import FORMAL, candidate_sha  # noqa: E402


def git(*args):
    return subprocess.check_output(["git", *args], text=True)


def inventory(ref):
    files = {}
    for row in filter(None, git("ls-tree", "-rz", ref, "--", "acceptance/standalone").split("\0")):
        meta, name = row.split("\t", 1)
        mode, kind, blob = meta.split()
        tf.require(mode == "100644" and kind == "blob" and FORMAL.fullmatch(name),
                   f"Invalid standalone file: {name!r}")
        files[name] = blob
    return files


def plan(base, names):
    if names:
        tf.require(base is None and len(set(names)) == len(names), "Use unique local paths or --base")
        return dict.fromkeys(names)
    current = inventory("HEAD")
    prior = inventory(candidate_sha(base)) if base else {}
    tf.require(prior.keys() <= current.keys(), f"Missing regressions: {prior.keys() - current.keys()}")
    # Finish all previously accepted files before loading any new ones.
    return {name: current[name] for name in sorted(current, key=lambda key: key not in prior)}


def check_file(name, blob):
    path = Path(name)
    tf.require(FORMAL.fullmatch(name) and path.is_file() and path.resolve() == Path.cwd() / path
               and not path.stat().st_mode & 0o111, f"Invalid checkout: {name}")
    if blob:
        tf.require(git("hash-object", "--no-filters", "--", name).strip() == blob, f"Changed checkout: {name}")
    return path


def completed(args, **options):
    result = subprocess.run(args, text=True, capture_output=True, timeout=120, check=False, **options)
    # Do not echo test output, input credentials, response bodies or Playwright attachments.
    try:
        report = json.loads(result.stdout)
    except ValueError:
        raise AssertionError(f"missing test report (exit {result.returncode})") from None
    return result.returncode, report


def specs(suites):
    for suite in suites:
        yield from suite["specs"]
        yield from specs(suite.get("suites", []))


def browser_failures(path, suites):
    # Never copy test titles, exception text, attachments or reported paths into CI.
    # Only positions within the selected file can identify a failure in that test.
    lines = len(path.read_text().splitlines())

    def line(value):
        return type(value) is int and 0 < value <= lines

    failures = []
    for index, spec in enumerate(specs(suites), 1):
        if spec["file"] != path.name:
            continue
        for test in spec["tests"]:
            for result in test["results"]:
                status = result["status"]
                if status == "passed":
                    continue
                error = result.get("error") or {}
                message = error.get("message", "")
                category = {"skipped": "skipped", "interrupted": "interrupted"}.get(status, "failure")
                if status == "timedOut" or re.search(r"timed out|timeout", message, re.I):
                    category = "timeout"
                elif "expect(" in message:
                    category = "assertion"
                location = error.get("location") or result.get("errorLocation") or {}
                if location.get("file") == str(path.resolve()) and line(location.get("line")):
                    where = f"error line {location['line']}"
                elif line(spec.get("line")):
                    where = f"definition line {spec['line']}"
                else:
                    where = "line unknown"
                failures.append(f"{path} · case #{index} · {category} · {where}")
    return "\n".join(failures) or f"{path} · incomplete report or run · line unknown"


def browser(path, password):
    # Playwright counts a generator callback as passed without running its body.
    # Check syntax before loading this file, including for targeted local runs.
    syntax = subprocess.run([
        "node", "node_modules/eslint/bin/eslint.js", "--no-config-lookup", "--no-inline-config",
        "--max-warnings=0", "--rule", 'no-restricted-syntax: [error, "[generator=true]"]', path,
    ], capture_output=True, timeout=30, check=False)
    tf.require(syntax.returncode == 0, "check browser file syntax, generator functions are not supported")
    with tempfile.TemporaryDirectory() as output:
        status, report = completed([
            "node", "node_modules/@playwright/test/cli.js", "test", "--config", path.parent,
            "--forbid-only", "--workers=1", "--reporter=json", "--retries=0", "--output", output,
            "/" + re.escape(path.name) + "$",
        ], env={**os.environ, "TF_TEST_PASSWORD": password})
    stats = report["stats"]
    total = sum(stats[key] for key in ("expected", "skipped", "flaky", "unexpected"))
    if status != 0 or report["errors"] or total <= 0 or stats["expected"] != total:
        details = browser_failures(path, report["suites"])
        raise AssertionError(f"{stats['expected']}/{total} passed, {stats['skipped']} skipped (exit {status})\n{details}")
    count = 0
    for spec in specs(report["suites"]):
        tf.require(spec["file"] == path.name and spec["ok"], "unexpected test source or failure")
        for test in spec["tests"]:
            tf.require(test["expectedStatus"] == "passed" and test["status"] == "expected"
                       and [r["status"] for r in test["results"]] == ["passed"],
                       f"incomplete browser test at line {spec['line']}")
            count += 1
    tf.require(count == total, "incomplete browser run")
    return count


def python_tests(path, cookie=""):
    # unittest warns on non-None returns (including a generator whose body never ran).
    status, report = completed([sys.executable, "-IB", "-W", "error::DeprecationWarning",
                                __file__, "--worker", path], input=cookie)
    tf.require(status == 0 and report["file"] == str(path) and report["ok"] and not report["skipped"]
               and report["total"] == report["passed"] > 0,
               f"{report['passed']}/{report['total']} passed, {report['skipped']} skipped")
    return report["passed"]


def run_file(path):
    with tf.isolated_cluster():
        tf.provision("tf_stage_standalone", "staging")
        tf.run(*tf.MANAGE, "migrate")
        if path.parent.name == "database":
            return python_tests(path)
        tf.local_origin()
        password = tf.secret()
        tf.require(tf.operator(password, "init-owner", tf.OWNER, "负责人") == 0, "owner initialization")
        with tf.serving():
            if path.parent.name == "browser":
                return browser(path, password)
            return python_tests(path, tf.login(tf.OWNER, password))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base", help="accepted Git SHA for a complete run")
    parser.add_argument("files", nargs="*", help="local paths for a targeted run")
    args = parser.parse_args()
    tf.require(Path.cwd() == ROOT, "run from repository root")
    files = plan(args.base, args.files)
    total = 0
    for name, blob in files.items():
        print(f"Running {name}", flush=True)
        try:
            count = run_file(check_file(name, blob))
        except Exception:
            tf.report(f"{name} · FAILED · local retry `python -IB -u scripts/run_acceptance.py {name}`")
            raise
        tf.report(f"{name} · {count}/{count} passed")
        total += count
    tf.report(f"Standalone · {len(files)} files, {total} tests passed")


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--worker":
        path = check_file(sys.argv[2], None)
        with redirect_stdout(sys.stderr):
            report = standalone.execute(path, sys.stdin.read())
        print(json.dumps(report))
    else:
        main()

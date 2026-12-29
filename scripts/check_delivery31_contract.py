"""Compare the merge candidate with the trusted base. Never execute candidate files."""
import re
import subprocess
import sys

PROTECTED = [
    "acceptance/", ".github/", "scripts/", "audit/u1/visual.mjs", "package.json",
    "package-lock.json", ".npmrc", ".gitmodules", ":(glob)eslint.config.*",
    ":(glob)vite.config.*", ".githooks/", "AGENTS.md", "docs/delivery-31/contract.md",
    "docs/issue_template.md", "docs/pull_request_template.md",
    ":(glob)docs/database/**/tests/**", "database/requirements.txt",
]

# #67 / PR #68. The first PostgreSQL gate is one indivisible set of new files.
# No approval for a subtree, a later edit, or any other file mode.
EXPECTED = {
    path: ["000000", "100644", "0" * 40, blob, "A"]
    for path, blob in {
        ".github/workflows/database.yml": "bf36f775495cc5abf25f45af9721596668de7eea",
        "database/requirements.txt": "627fec51b981e419a6d51dac1c93b8e36aba5f94",
        "docs/database/v1/tests/accept.py": "d81b3619b9d794ca3dbb68f5c1ddda7cdff1672c",
        "docs/database/v1/tests/concurrency.py": "6966907c68327784c3527f5c3315609c028b849d",
        "docs/database/v1/tests/correction.sql": "cabfbdfc585720ae98f875252a2d5d1fda920b17",
        "docs/database/v1/tests/helpers.sql": "4ca18017f91204a090822492634361614f59f299",
        "docs/database/v1/tests/payments.sql": "95eb70de90e69518daf35051bac6d2bb9f829448",
        "docs/database/v1/tests/receipts.sql": "6fd46cd6cadf7c246a0e59deafd8ddf811fb2f68",
        "docs/database/v1/tests/review.sql": "9de5322fcd0056b0f54fa9cba0119d13c86aae61",
        "docs/database/v1/tests/settlement.sql": "ee7b6817cb46d92f2260abb5af8762d25fa7cdbb",
        "docs/database/v1/tests/shipping.sql": "de6b258dc2722f7718cb86836d876821b859e0fd",
    }.items()
}


def read_changes(raw):
    if not raw:
        return {}
    parts = raw.split(b"\0")
    if parts.pop() != b"" or len(parts) % 2:
        raise ValueError("Malformed raw Git diff")
    changes = {}
    for meta, pathname in zip(parts[::2], parts[1::2]):
        if not meta.startswith(b":"):
            raise ValueError("Malformed Git diff header")
        fields = meta[1:].decode("ascii").split()
        if len(fields) != 5 or fields[4] not in ("A", "M", "D", "T", "U", "X", "B"):
            raise ValueError("Unexpected Git diff status")
        name = pathname.decode("utf-8", errors="strict")
        if name in changes:
            raise ValueError("Duplicate Git diff path")
        changes[name] = fields
    return changes

# Only standalone, non-executable regular files in the isolated Node job.
# Once merged they are part of the baseline. Never exempt edits or mixed sets.
REGRESSION = re.compile(r"acceptance/regressions/[a-z0-9][a-z0-9-]{0,79}\.test\.mjs")


def standalone(path, fields):
    old_mode, mode, old, blob, status = fields
    return (REGRESSION.fullmatch(path) and status == "A" and old_mode == "000000"
            and mode == "100644" and old == "0" * 40 and blob != "0" * 40
            and re.fullmatch(r"[0-9a-f]{40}", blob))


def approved(changes):
    if not changes or all(standalone(*item) for item in changes.items()):
        return
    if changes != EXPECTED:
        extra = sorted(set(changes) - set(EXPECTED))
        missing = sorted(set(EXPECTED) - set(changes))
        different = sorted(k for k in set(changes) & set(EXPECTED) if changes[k] != EXPECTED[k])
        raise ValueError(f"Unreviewed protected change: extra={extra}; missing={missing}; different={different}")

def candidate_sha(candidate, cwd=None):
    # CI passes the checked-out merge commit as literal HEAD. Resolve only
    # that trusted, fixed alias; do not accept arbitrary symbolic revisions.
    if candidate == "HEAD":
        candidate = subprocess.check_output(
            ["git", "rev-parse", "--verify", "HEAD^{commit}"],
            cwd=cwd, text=True,
        ).strip()
    if not re.fullmatch(r"[0-9a-f]{40}", candidate):
        raise ValueError("Expected an exact full Git SHA or literal HEAD")
    return candidate

def check_database_entry(candidate, cwd=None):
    # Reject a first migration shipped without *any* protected files. An empty
    # protected diff is otherwise valid for an ordinary product-only change.
    entries = {".github/workflows/database.yml", "docs/database/v1/tests/accept.py",
               "database/requirements.txt"}
    names = subprocess.check_output([
        "git", "ls-tree", "-r", "--name-only", "-z", candidate, "--", "database", *sorted(entries),
    ], cwd=cwd).decode().split("\0")
    if any(name.startswith("database/") for name in names):
        missing = entries.difference(names)
        if missing:
            raise ValueError(f"Database delivery missing acceptance files: {sorted(missing)}")


def verify(base, candidate):
    if not re.fullmatch(r"[0-9a-f]{40}", base):
        raise ValueError("Expected an exact full Git base SHA")
    candidate = candidate_sha(candidate)
    raw = subprocess.check_output([
        "git", "diff", "--raw", "-z", "--no-abbrev", "--no-renames",
        base, candidate, "--", *PROTECTED,
    ])
    changes = read_changes(raw)
    approved(changes)
    check_database_entry(candidate)
    kind = "unchanged" if not changes else "reviewed set" if changes == EXPECTED else "new isolated regressions"
    print(f"Acceptance integrity passed: {len(changes)} protected changes ({kind}).")

def self_test():
    from copy import deepcopy
    import tempfile
    from pathlib import Path
    # Exercise the real raw Git format as well as synthetic mutations.
    with tempfile.TemporaryDirectory() as tmp:
        def git(*args):
            return subprocess.check_output(["git", "-C", tmp, *args], stderr=subprocess.DEVNULL)
        git("init", "-q")
        git("config", "user.name", "Gate self-test")
        git("config", "user.email", "gate-test@example.invalid")
        path = Path(tmp) / "sample"
        path.write_text("before")
        git("add", "sample")
        git("commit", "-qm", "before")
        current = git("rev-parse", "HEAD").decode().strip()
        assert candidate_sha("HEAD", cwd=tmp) == current
        assert candidate_sha(current) == current
        for bad in ("main", "HEAD~1", "--help", "deadbeef"):
            try:
                candidate_sha(bad, cwd=tmp)
            except ValueError:
                continue
            raise AssertionError("Accepted unapproved revision syntax")
        old = git("rev-parse", "HEAD:sample").decode().strip()
        path.write_text("after")
        git("add", "sample")
        new = git("rev-parse", ":sample").decode().strip()
        real_raw = git("diff", "--raw", "-z", "--no-abbrev", "--no-renames", "--cached")
        assert read_changes(real_raw) == {"sample": ["100644", "100644", old, new, "M"]}
        # Prove the real Git path filter sees the new acceptance paths. Also
        # prove that an ordinary product file is not treated as an approval.
        protected = set(EXPECTED) | {
            "AGENTS.md", "docs/delivery-31/contract.md", "docs/issue_template.md",
            "docs/pull_request_template.md", ".githooks/pre-commit", "acceptance/a.test.mjs",
            "scripts/check_delivery31_contract.py", "docs/database/v1/tests/extra.sql",
        }
        for name in protected | {"database/manage.py"}:
            f = Path(tmp) / name
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_text("fixture")
        git("add", "database/manage.py")
        try:
            check_database_entry(git("write-tree").decode().strip(), cwd=tmp)
        except ValueError as error:
            if "database.yml" not in str(error):
                raise
        else:
            raise AssertionError("Accepted first database delivery without its gate")
        git("add", ".")
        check_database_entry(git("write-tree").decode().strip(), cwd=tmp)
        filtered = git("diff", "--raw", "-z", "--no-abbrev", "--no-renames",
                       "--cached", "--", *PROTECTED)
        if set(read_changes(filtered)) != protected:
            raise AssertionError("Unexpected protected paths")
        # A real added file qualifies once. Editing, moving or deleting it does not.
        name = "acceptance/regressions/approval-42.test.mjs"
        f = Path(tmp) / name
        f.parent.mkdir(parents=True)
        before = git("write-tree").decode().strip()
        f.write_text("fixture")
        git("add", name)
        added = read_changes(git("diff", "--raw", "-z", "--no-abbrev", "--no-renames",
                                 "--cached", before, "--", *PROTECTED))
        assert set(added) == {name}
        approved(added)
        first = git("write-tree").decode().strip()
        f.write_text("changed")
        git("add", name)
        edited = read_changes(git("diff", "--raw", "-z", "--no-abbrev", "--no-renames",
                                  "--cached", first, "--", *PROTECTED))
    approved({})
    approved(deepcopy(EXPECTED))
    key = next(iter(EXPECTED))
    entry = added[name]
    approved({**added, "acceptance/regressions/other.test.mjs": entry})
    cases = [edited, {**EXPECTED, **added}, {**added, "acceptance/fixtures/data.json": entry}]
    for path in ("acceptance/regressions/.test.mjs", "acceptance/regressions/nested/a.test.mjs",
                 "acceptance/regressions/a.test.mjs\n", "acceptance/regressions/package.json",
                 "acceptance/integration/new.test.mjs", "scripts/run-regressions.mjs"):
        cases.append({path: entry})
    for index, value in ((0, "100644"), (1, "120000"), (1, "100755"), (1, "160000"),
                         (2, "f" * 40), (3, "0" * 40), (4, "D"), (4, "M"), (4, "T")):
        case = deepcopy(added)
        case[name][index] = value
        cases.append(case)
    for mutation in (
        lambda d: d.pop(key),
        lambda d: d[key].__setitem__(3, "f" * 40),
        lambda d: d[key].__setitem__(1, "100755"),
        lambda d: d.__setitem__("acceptance/unreviewed.test.mjs", ["000000", "100644", "0"*40, "a"*40, "A"]),
        lambda d: d[key].__setitem__(4, "D"),
        lambda d: d.__setitem__("scripts/check_delivery31_contract.py", ["100644", "100644", "a"*40, "b"*40, "M"]),
    ):
        candidate = deepcopy(EXPECTED)
        mutation(candidate)
        cases.append(candidate)
    for path in EXPECTED:
        changed = deepcopy(EXPECTED)
        changed[path][3] = "0" * 40
        cases.append(changed)
    for case in cases:
        try:
            approved(case)
        except ValueError:
            continue
        raise AssertionError("Verifier accepted an unauthorized change")
    for path, fields in EXPECTED.items():
        raw = (":" + " ".join(fields)).encode() + b"\0" + path.encode() + b"\0"
        assert read_changes(raw) == {path: fields}
    print(f"Verifier self-test: path filter, exact set and unchanged accepted; {len(cases)} tampering cases rejected.")

if __name__ == "__main__":
    try:
        if sys.argv[1:] == ["--self-test"]:
            self_test()
        elif len(sys.argv) == 3:
            verify(*sys.argv[1:])
        else:
            raise ValueError("Usage: verifier BASE_SHA MERGE_SHA")
    except (ValueError, subprocess.CalledProcessError) as exc:
        raise SystemExit(str(exc)) from exc

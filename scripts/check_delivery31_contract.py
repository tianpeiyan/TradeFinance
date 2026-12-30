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

# Only an independent maintenance PR may register the exact *pending* raw diff.
# Binding its old blobs to the trusted tree consumes the approval after merge.
PENDING = {
    "acceptance/accounts/browser.mjs": [
        "100644", "100644", "7fcdbb7e37c07399b16e1f138b661ce5d1659530",
        "bf6c0b37565a3e3df00203f3fac4b3901f6f9975", "M",
    ],
    "acceptance/accounts/test_accounts.py": [
        "100644", "100644", "a87341704b264cae8efd53b5c9320a11b09e3062",
        "c38cbaaa5b9b214553c3adc179a15ac33fc2dd58", "M",
    ],
    "docs/database/v1/tests/accept.py": [
        "100644", "100644", "c6a3cc2f14dba5c03b66b69f9870cff153f5dd5c",
        "ddc066fca085b8c8fcb6ecce685bc8678b870797", "M",
    ],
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

# Only standalone, non-executable regular files handled by the corresponding runners.
# Once merged they are part of the baseline. Never exempt edits or mixed sets.
REGRESSION = re.compile(r"acceptance/regressions/[a-z0-9][a-z0-9-]{0,79}\.test\.mjs")
FORMAL = re.compile(
    r"acceptance/standalone/(?:(?:service|database)/test_[a-z][a-z0-9_]{0,63}\.py"
    r"|browser/[a-z0-9][a-z0-9-]{0,79}\.test\.mjs)"
)


def standalone(path, fields):
    old_mode, mode, old, blob, status = fields
    return ((REGRESSION.fullmatch(path) or FORMAL.fullmatch(path))
            and status == "A" and old_mode == "000000"
            and mode == "100644" and old == "0" * 40 and blob != "0" * 40
            and re.fullmatch(r"[0-9a-f]{40}", blob))


def pending(base, reviewed=PENDING, cwd=None):
    if not reviewed:
        return {}
    tree = subprocess.check_output([
        "git", "ls-tree", "-r", "-z", base, "--", *reviewed,
    ], cwd=cwd).decode().split("\0")
    old = {}
    for item in filter(None, tree):
        meta, name = item.split("\t", 1)
        mode, _, blob = meta.split()
        old[name] = (mode, blob)
    if any(old.get(name, ("000000", "0" * 40)) != (entry[0], entry[2])
           for name, entry in reviewed.items()):
        return {}
    return reviewed


def approved(changes, reviewed=None):
    if not changes or all(standalone(*item) for item in changes.items()):
        return
    if changes != reviewed:
        raise ValueError(f"Unreviewed protected change: {sorted(changes)}")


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
    reviewed = pending(base)
    approved(changes, reviewed)
    check_database_entry(candidate)
    kind = "unchanged" if not changes else "reviewed set" if changes == reviewed else "new isolated regressions"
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
        protected = {
            ".github/workflows/database.yml", "docs/database/v1/tests/accept.py",
            "database/requirements.txt", "eslint.config.mjs", "package.json", "package-lock.json",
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
        reviewed = read_changes(filtered)
        if set(reviewed) != protected:
            raise AssertionError("Unexpected protected paths")
        # Exercise real Git objects without authorizing any past delivery.
        assert pending(current, reviewed, tmp) == reviewed
        assert not pending(git("write-tree").decode().strip(), reviewed, tmp)
        try:
            approved(reviewed)
        except ValueError:
            pass
        else:
            raise AssertionError("Accepted a set without registration")
        # A real added file qualifies once. Editing, moving or deleting it does not.
        name = "acceptance/regressions/approval-42.test.mjs"
        f = Path(tmp) / name
        f.parent.mkdir(parents=True)
        before = git("write-tree").decode().strip()
        f.write_text("fixture")
        git("add", name)

        def delta(base):
            return read_changes(git("diff", "--raw", "-z", "--no-abbrev", "--no-renames",
                                    "--cached", base, "--", *PROTECTED))

        added = delta(before)
        assert set(added) == {name}
        approved(added)
        first = git("write-tree").decode().strip()
        f.write_text("changed")
        git("add", name)
        edited = delta(first)
        # A file can change during review. Only its status against the target counts.
        formal = ["acceptance/standalone/" + item for item in
                  ("service/test_orders.py", "browser/orders.test.mjs", "database/test_orders.py")]
        for item in formal:
            sample = Path(tmp) / item
            sample.parent.mkdir(parents=True, exist_ok=True)
            sample.write_text("one")
        git("add", *formal)
        assert set(delta(before)) == {name, *formal}
        approved(delta(before))
        merged = git("write-tree").decode().strip()
        sample.write_text("two")
        git("add", *formal)
        approved(delta(before))
        extra = "acceptance/standalone/service/test_extra.py"
        (Path(tmp) / extra).write_text("new")
        git("add", extra)
        modified = delta(merged)
        assert modified[extra][-1] == "A" and modified[formal[2]][-1] == "M"
        sample.write_text("one")
        (Path(tmp) / formal[0]).unlink()
        git("add", "-u")
        deleted = delta(merged)
        assert set(deleted) == {extra, formal[0]} and deleted[formal[0]][-1] == "D"
        git("mv", formal[1], "acceptance/standalone/browser/moved.test.mjs")
        moved = delta(merged)
        assert moved[formal[1]][-1] == "D" and len(moved) == 4
    approved({})
    approved(deepcopy(reviewed), reviewed)
    key = next(iter(reviewed))
    entry = added[name]
    approved({**added, "acceptance/regressions/other.test.mjs": entry})
    cases = [edited, {**reviewed, **added}, {**added, "acceptance/fixtures/data.json": entry}]
    cases.extend([modified, deleted, moved])
    for path in ("acceptance/accounts/standalone.py", ".github/workflows/database.yml",
                 "scripts/run_acceptance.py", "scripts/check_delivery31_contract.py"):
        cases.append({extra: entry, path: edited[name]})
    for path in ("acceptance/standalone/service/test_A.py", "acceptance/standalone/database/test_x.pyc",
                 "acceptance/standalone/browser/extra/x.test.mjs", "acceptance/standalone/service/__init__.py",
                 "acceptance/standalone/browser/test_a.py", "acceptance/standalone/service/a.test.mjs",
                 "acceptance/regressions/.test.mjs", "acceptance/regressions/nested/a.test.mjs",
                 "acceptance/regressions/a.test.mjs\n", "acceptance/regressions/package.json",
                 "acceptance/integration/new.test.mjs", "scripts/run-regressions.mjs"):
        cases.append({path: entry})
    for index, value in ((0, "100644"), (1, "120000"), (1, "100755"), (1, "160000"),
                         (2, "f" * 40), (3, "0" * 40), (4, "D"), (4, "M"), (4, "T")):
        for target in [name, *formal]:
            fields = entry.copy()
            fields[index] = value
            cases.append({extra: entry, target: fields})
    for mutation in (
        lambda d: d.pop(key),
        lambda d: d[key].__setitem__(3, "f" * 40),
        lambda d: d[key].__setitem__(1, "100755"),
        lambda d: d.__setitem__("acceptance/unreviewed.test.mjs", ["000000", "100644", "0"*40, "a"*40, "A"]),
        lambda d: d[key].__setitem__(4, "D"),
        lambda d: d.__setitem__("scripts/check_delivery31_contract.py", ["100644", "100644", "a"*40, "b"*40, "M"]),
    ):
        candidate = deepcopy(reviewed)
        mutation(candidate)
        cases.append(candidate)
    for path in reviewed:
        changed = deepcopy(reviewed)
        changed[path][3] = "0" * 40
        cases.append(changed)
    for case in cases:
        try:
            approved(case, reviewed)
        except ValueError:
            continue
        raise AssertionError("Verifier accepted an unauthorized change")
    for path, fields in reviewed.items():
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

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
    ".github/workflows/database.yml": [
        "100644", "100644", "5f6bfd920bfb45804348f33e458e37ea4381d8e7",
        "82fab3ea03f8c1c7c0fa67443b36a78d85de2ac3", "M",
    ],
    "acceptance/accounts/browser.mjs": [
        "000000", "100644", "0000000000000000000000000000000000000000",
        "b2718c5af7076d073693d0988bee7a87cb9371eb", "A",
    ],
    "acceptance/accounts/test_accounts.py": [
        "000000", "100644", "0000000000000000000000000000000000000000",
        "8c4fa1356b8a3826652a7d012452fc9a4c75496a", "A",
    ],
    "docs/database/v1/tests/accept.py": [
        "100644", "100644", "87dd9b5cec7ce488a5d01f741f2ea828d15339bd",
        "3e137e028952959938d1ce182cbc44bfcd13c70e", "M",
    ],
    "docs/database/v1/tests/concurrency.py": [
        "100644", "100644", "6966907c68327784c3527f5c3315609c028b849d",
        "2c1814fa933a97e2746fd49521450a2fc29de1cc", "M",
    ],
    "docs/database/v1/tests/correction.sql": [
        "100644", "100644", "cabfbdfc585720ae98f875252a2d5d1fda920b17",
        "1cbb9c15fc94e36ccd42c38aedbcd14be58356e9", "M",
    ],
    "docs/database/v1/tests/helpers.sql": [
        "100644", "100644", "4ca18017f91204a090822492634361614f59f299",
        "3daca32688e1380beda256a164dd290d94d04d5a", "M",
    ],
    "docs/database/v1/tests/payments.sql": [
        "100644", "100644", "cf0d188a230ce6a278547e5221341a0c6f3e40bd",
        "90d322e71400c4457861d8c7077c0baef45e5535", "M",
    ],
    "docs/database/v1/tests/receipts.sql": [
        "100644", "100644", "6fd46cd6cadf7c246a0e59deafd8ddf811fb2f68",
        "b18402007ad3139362e729cd7506a7d838ba0fb3", "M",
    ],
    "docs/database/v1/tests/review.sql": [
        "100644", "100644", "df9fecc807e929245ece2fc01388492c9c9000d7",
        "18830f77ef5afe1196df986d117ca66136588d2c", "M",
    ],
    "docs/database/v1/tests/settlement.sql": [
        "100644", "100644", "ee7b6817cb46d92f2260abb5af8762d25fa7cdbb",
        "ac15b89cb236438988afba41473650310ad09fa0", "M",
    ],
    "docs/database/v1/tests/shipping.sql": [
        "100644", "100644", "de6b258dc2722f7718cb86836d876821b859e0fd",
        "bff0d5ef3984736c7f33433c9a72cb95117df494", "M",
    ],
    "eslint.config.mjs": [
        "100644", "100644", "773f0ac6883f752784bd82c5114b3eaa05a148cb",
        "b17e9bcc11a5a7aec3aec262b487d951d40fbfdf", "M",
    ],
    "package.json": [
        "100644", "100644", "792cd7da6d6f3fdf38a90626b251d0ea70390bfa",
        "f71a47cdeddddec71984d5e96e658c82f50777cf", "M",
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

# Only standalone, non-executable regular files in the isolated Node job.
# Once merged they are part of the baseline. Never exempt edits or mixed sets.
REGRESSION = re.compile(r"acceptance/regressions/[a-z0-9][a-z0-9-]{0,79}\.test\.mjs")


def standalone(path, fields):
    old_mode, mode, old, blob, status = fields
    return (REGRESSION.fullmatch(path) and status == "A" and old_mode == "000000"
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
    approved(deepcopy(reviewed), reviewed)
    key = next(iter(reviewed))
    entry = added[name]
    approved({**added, "acceptance/regressions/other.test.mjs": entry})
    cases = [edited, {**reviewed, **added}, {**added, "acceptance/fixtures/data.json": entry}]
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

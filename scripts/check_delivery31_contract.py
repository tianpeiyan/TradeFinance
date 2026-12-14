"""Trusted-base acceptance integrity verifier for the independently reviewed #40 migration.

Compare the merge candidate with its base. No candidate files are executed here.
Exact old/new blob identities, modes and statuses include additions.
"""
import json
import re
import subprocess
import sys

PROTECTED = ["acceptance/",".github/","scripts/","audit/u1/visual.mjs","package.json","package-lock.json",".npmrc",".gitmodules",":(glob)eslint.config.*",":(glob)vite.config.*"]
EXPECTED = json.loads(r'''{
  "acceptance/e2e/cash-language-37.spec.cjs": [
    "100644",
    "100644",
    "3b349793e75d3114bacfce2755b9babe2c674bf0",
    "2a9c8a30f417fe426562662bfd7fd37dc073fdd6",
    "M"
  ],
  "acceptance/e2e/delivery31.spec.cjs": [
    "100644",
    "100644",
    "7dbcc7e7effeb72f13510a1d1c9a0b84056afcef",
    "8ce68e488032754047e80187c58b1a9649c6c93d",
    "M"
  ],
  "acceptance/e2e/s2-finance.spec.cjs": [
    "100644",
    "100644",
    "a126c2bd1e3615bf416a108331bf56e8db56251e",
    "c5ae1ccc1c4b0e9911138764982e33d6b9fd7fbf",
    "M"
  ],
  "acceptance/e2e/settlement-language-37.spec.cjs": [
    "100644",
    "100644",
    "f05b6daf808705a403109ea5772370eabfe2c4f3",
    "6fdbaddc6c4bfa7bf37081dd565ba577cda6cf09",
    "M"
  ],
  "acceptance/e2e/u1-combined-funding.spec.cjs": [
    "100644",
    "100644",
    "1ef5fa812f844be132e4f886e0ca0cb05cd44165",
    "4a8ad28fc521670331c057fa5dedeec8ab2b5495",
    "M"
  ],
  "acceptance/integration/b1-receipts.test.mjs": [
    "100644",
    "100644",
    "00fc08f61c6f2fdf612cb548cf0fc2e9a71de178",
    "7b1cbd25233188d4f4af6f7c7452c4be844985e3",
    "M"
  ],
  "acceptance/integration/cash-settlement.test.mjs": [
    "100644",
    "100644",
    "f22ea0e9c29274a74c976888d7c41cbbe64c1fa8",
    "6d674a1b5988b417ba9f2b7f060ac2878293927c",
    "M"
  ],
  "acceptance/integration/delivery31.test.mjs": [
    "100644",
    "100644",
    "a8898d3909185d8e970e9a7702eaf8d7b0b4107b",
    "0cf8c72d94f1311e62eaefc2a6a73283731d9c48",
    "M"
  ],
  "acceptance/integration/s2-finance.test.mjs": [
    "100644",
    "100644",
    "fcd5632cae9163c2c9b5a805441df7b74cee1d07",
    "1147b23d70525e9ff3331dca6821d30da3cde925",
    "M"
  ]
}''')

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

def approved(changes):
    if not changes:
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
    print(f"Acceptance integrity passed: {len(changes)} protected changes; exact reviewed contract required.")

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
    approved({})
    approved(deepcopy(EXPECTED))
    key = next(iter(EXPECTED))
    cases = []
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
    for case in cases:
        try:
            approved(case)
        except ValueError:
            continue
        raise AssertionError("Verifier accepted an unauthorized change")
    for path, fields in EXPECTED.items():
        raw = (":" + " ".join(fields)).encode() + b"\0" + path.encode() + b"\0"
        assert read_changes(raw) == {path: fields}
    print("Verifier self-test: exact set and unchanged accepted; 6 tampering cases rejected.")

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

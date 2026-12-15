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
  "acceptance/e2e/b2-receivable-adjustments.spec.cjs": [
    "100644",
    "100644",
    "41159376c1a3b1feb0053af9932f03c25215113f",
    "d0cae80f9157576f9a9d83c8804cf874452d8cd1",
    "M"
  ],
  "acceptance/e2e/cash-settlement.spec.cjs": [
    "100644",
    "100644",
    "cefb756469b8aa0f80b6360d3c052e34f6fc00b8",
    "d8ae591a77b3aecab2f6c2ce8d8cf45bb5b0339e",
    "M"
  ],
  "acceptance/e2e/delivery31.spec.cjs": [
    "100644",
    "100644",
    "3a7831309a0204ef116945c22147cdc13a037243",
    "a9d6a2742e08f5b621d70137ed0eb31196c8cfba",
    "M"
  ],
  "acceptance/e2e/r4-reconstruction.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "1f7aa66c0d6571b6ddb79c091377d851a3504283",
    "A"
  ],
  "acceptance/e2e/s2-finance.spec.cjs": [
    "100644",
    "100644",
    "c5ae1ccc1c4b0e9911138764982e33d6b9fd7fbf",
    "f768250d500ad92eb3b2b8dbf51ee166adf4125d",
    "M"
  ],
  "acceptance/e2e/s3-registration.spec.cjs": [
    "100644",
    "100644",
    "e1a0ccaa270aaf8e82dae3ced67c01159598ad26",
    "58fa6dbdb3d1515237b970f89737ee19c32f6fad",
    "M"
  ],
  "acceptance/e2e/settlement-recheck-31.spec.cjs": [
    "100644",
    "100644",
    "43b3ed065df743889af61fce74d6b9a356b3eee7",
    "bd2212b46eba7762c8000ba13965bd25c61da4bd",
    "M"
  ],
  "acceptance/e2e/ui-experience.spec.cjs": [
    "100644",
    "100644",
    "4d61e5656ef50fb0126c8b0baa684989c6d6da95",
    "62b599c8d01ef3b2abbad644bf9bed741b1e3850",
    "M"
  ],
  "acceptance/fixtures/archive-contract.cjs": [
    "100644",
    "100644",
    "337327bc8d493b29ba3137daf954e8b5f0de5e66",
    "1b02a131479a6b1e32a48fc3bf3d53c1e557bce4",
    "M"
  ],
  "acceptance/fixtures/r4-world.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "ec0169b86ed6d254493cd8d170e7e6651accddf4",
    "A"
  ],
  "acceptance/fixtures/r4/legacy-v4-settlements.json": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "3302546615d3f60b117cd3056681f4259eb7403a",
    "A"
  ],
  "acceptance/fixtures/r4/README.md": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "eb3f1f81989bc1273d8b0021b14f2f410ff840ac",
    "A"
  ],
  "acceptance/integration/cash-settlement.test.mjs": [
    "100644",
    "100644",
    "26cfc7b3c74b712ada7a2cdf9ffa3769f122981a",
    "ea78f637ad855b45366c17b4643ad468e21da0c5",
    "M"
  ],
  "acceptance/integration/delivery31.test.mjs": [
    "100644",
    "100644",
    "c84298ea447f52758bcd93c0eaa6aa286476aebf",
    "2c7dd0a9600859314203b084ed899ec421b84abf",
    "M"
  ],
  "acceptance/integration/demo-recovery.test.mjs": [
    "100644",
    "100644",
    "d54a96e49519d76a06cfb7432151128713ac2d69",
    "2e8093264e104b26ed49542d56363bd0f0160eca",
    "M"
  ],
  "acceptance/integration/r4-reconstruction.test.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "62f222c5c6a37f03ced439500bd0ca0da2d9aaf3",
    "A"
  ],
  "acceptance/integration/s3-registration.test.mjs": [
    "100644",
    "100644",
    "8eea12ae3fcd6a7494c925c33ef82129f8054b0d",
    "e4898fad07bc777a7882397845cbe7a38c84355c",
    "M"
  ],
  "acceptance/integration/settlement-scope-31.test.mjs": [
    "100644",
    "100644",
    "24de70bcee7192469c80323d19feb0701d3ab42b",
    "6a6d6abf8eabf7bc6e457e450c191e69b3f651f2",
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

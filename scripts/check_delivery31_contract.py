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
  "acceptance/e2e/delivery31.spec.cjs": [
    "100644",
    "100644",
    "8ce68e488032754047e80187c58b1a9649c6c93d",
    "3a7831309a0204ef116945c22147cdc13a037243",
    "M"
  ],
  "acceptance/e2e/r2-reconstruction.spec.cjs": [
    "100644",
    "100644",
    "8efe4d6d9d0a58193626f58e7f1637834635942e",
    "f0eea0759d691d3acb2d5338d01e507db61c881b",
    "M"
  ],
  "acceptance/e2e/r3-reconstruction.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "64250a1ab2129a2720dd9b9a66bbee45acd8337f",
    "A"
  ],
  "acceptance/e2e/s1-shipping.spec.cjs": [
    "100644",
    "100644",
    "54ae9bc57d20eef3c22731cecbfbcb7f3fb5b6d0",
    "90e627a8f65897bb36016efca5bae22ab4b8221c",
    "M"
  ],
  "acceptance/e2e/s3-registration.spec.cjs": [
    "100644",
    "100644",
    "17c6718078216692e312c1155a7acfe2959ae7c6",
    "e1a0ccaa270aaf8e82dae3ced67c01159598ad26",
    "M"
  ],
  "acceptance/fixtures/archive-contract.cjs": [
    "100644",
    "100644",
    "4243b02614f0e453bb17fa370642adefcd26ea5a",
    "337327bc8d493b29ba3137daf954e8b5f0de5e66",
    "M"
  ],
  "acceptance/fixtures/r2-migration-contract.mjs": [
    "100644",
    "100644",
    "a0557e14b28281a2374b564b62f322df4ad3ebbd",
    "c00021b76b46dd32e8a1f00650013160f27de71c",
    "M"
  ],
  "acceptance/fixtures/r3/legacy-v3-history.json": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "07041ba61d693d98a4613e7924cced265ff5247c",
    "A"
  ],
  "acceptance/fixtures/r3/README.md": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "e97903eb75f43056e277e3783f781d38c1fba852",
    "A"
  ],
  "acceptance/integration/r3-reconstruction.test.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "89bfd17d8eb51516816b09041bf0332e1a6ad599",
    "A"
  ],
  "acceptance/integration/s3-registration.test.mjs": [
    "100644",
    "100644",
    "8a3c3158f606c8668f3fb6f22dc16e9f88584a0e",
    "8eea12ae3fcd6a7494c925c33ef82129f8054b0d",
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

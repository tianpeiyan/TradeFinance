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
    "cc1de1a5b33eae0ba250ab7aa455926a89c809f5",
    "41159376c1a3b1feb0053af9932f03c25215113f",
    "M"
  ],
  "acceptance/e2e/demo-recovery.spec.cjs": [
    "100644",
    "100644",
    "7c2ab5906201ced3faa671edc8dd18907a481d11",
    "23685c7ff82a97f41fcbd13052386cdd9e343a33",
    "M"
  ],
  "acceptance/e2e/r2-reconstruction.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "8efe4d6d9d0a58193626f58e7f1637834635942e",
    "A"
  ],
  "acceptance/e2e/s1-cash.spec.cjs": [
    "100644",
    "100644",
    "bc15e06f632f37cd48111ccdc8d4dd763c23b5d8",
    "13de5d7fb7f0caf11df71fc8ed272cb773373a7d",
    "M"
  ],
  "acceptance/e2e/s1-shipping.spec.cjs": [
    "100644",
    "100644",
    "48ef0aee6bcdfa808b2ed56200949fd2d165f129",
    "54ae9bc57d20eef3c22731cecbfbcb7f3fb5b6d0",
    "M"
  ],
  "acceptance/fixtures/archive-contract.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "4243b02614f0e453bb17fa370642adefcd26ea5a",
    "A"
  ],
  "acceptance/fixtures/r2-migration-contract.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "a0557e14b28281a2374b564b62f322df4ad3ebbd",
    "A"
  ],
  "acceptance/fixtures/r2/legacy-v2-exceptions.json": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "6a237adbad862d936e2ad67a5c5ca1c92c57812a",
    "A"
  ],
  "acceptance/fixtures/r2/legacy-v2-s1-first.json": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "1ba9074d81d191668eb5e3aee709d4b47721916e",
    "A"
  ],
  "acceptance/fixtures/r2/legacy-v2-s1-history.json": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "cb7ea683a4c0bb0413a1b16058db59ef8462f9f1",
    "A"
  ],
  "acceptance/fixtures/r2/README.md": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "0479586b6357489626fc4834e36d1a89d8a3b3e6",
    "A"
  ],
  "acceptance/integration/b1-legacy-coverage.test.mjs": [
    "100644",
    "100644",
    "909875aca9c2978a3fff996797af04b4022ca541",
    "0d994a0e55dd59bd039c62296bf76d9d53d6335f",
    "M"
  ],
  "acceptance/integration/b2-document-corrections.test.mjs": [
    "100644",
    "100644",
    "06ac56e81d2de543c3d08bbe415aa1fae1a27085",
    "13132ad763906cb988655d58681b7572e5cac17f",
    "M"
  ],
  "acceptance/integration/b2-recovery.test.mjs": [
    "100644",
    "100644",
    "c8e79201e5097f5259ba7f6d1285fbdd6595eb62",
    "88cdac6daa20f478025f20087169d37797d8d1b5",
    "M"
  ],
  "acceptance/integration/delivery31.test.mjs": [
    "100644",
    "100644",
    "0fc888cdd11a1ba444a7315efae007f74be860d2",
    "c84298ea447f52758bcd93c0eaa6aa286476aebf",
    "M"
  ],
  "acceptance/integration/demo-recovery.test.mjs": [
    "100644",
    "100644",
    "bbf648856812d608a8e257cdc7bccc6832b107fc",
    "d54a96e49519d76a06cfb7432151128713ac2d69",
    "M"
  ],
  "acceptance/integration/r1-reconstruction.test.mjs": [
    "100644",
    "100644",
    "07a9bb8755cfc360d0cad9b701682cb21c6df3da",
    "717df8814a4bb14a8ad7def3e69e085d239f6658",
    "M"
  ],
  "acceptance/integration/r2-reconstruction.test.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "25924c62ab8e01cdfff53d8014d728a737dfe388",
    "A"
  ],
  "acceptance/integration/s1-shipping.test.mjs": [
    "100644",
    "100644",
    "e273fb6e7aadaa705fe90fb962918795287c5f4d",
    "37fb7184847a79cc4ad7027800d6c2d40f0a16c1",
    "M"
  ],
  "acceptance/integration/shipment-receivables.test.mjs": [
    "100644",
    "100644",
    "a5c4939e6358d1ec46b3ca5dcf20e5b8f342d440",
    "f9bc17765732d5a8329874b3ec2826e91d6a7062",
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

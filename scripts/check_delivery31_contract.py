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
    "e308712f740ffbaab8fcf17acd1c6259560507ec",
    "cc1de1a5b33eae0ba250ab7aa455926a89c809f5",
    "M"
  ],
  "acceptance/e2e/cash-language-37.spec.cjs": [
    "100644",
    "100644",
    "2a9c8a30f417fe426562662bfd7fd37dc073fdd6",
    "268f406f34e2a3f9d9193f534ef7b15a739aaa2b",
    "M"
  ],
  "acceptance/e2e/demo-recovery.spec.cjs": [
    "100644",
    "100644",
    "eb486fea8b2a81deed11a94dc29471c66895fc13",
    "7c2ab5906201ced3faa671edc8dd18907a481d11",
    "M"
  ],
  "acceptance/e2e/s1-cash.spec.cjs": [
    "100644",
    "100644",
    "c2aecd30075c70d91de09048b6b3f0b4a1ac5e2e",
    "bc15e06f632f37cd48111ccdc8d4dd763c23b5d8",
    "M"
  ],
  "acceptance/e2e/s1-payment-review.spec.cjs": [
    "100644",
    "100644",
    "b88d14f809fd416a9f32bbfac0ce45bfc57926ee",
    "78ea49a7508b940042a94aa37ed4a572835c7264",
    "M"
  ],
  "acceptance/e2e/s1-purchase.spec.cjs": [
    "100644",
    "100644",
    "d48fce1e7fcd1df80713e1a5546fb8970774d3ea",
    "873520a58e0e214edd4d81f3e8d173599e37e070",
    "M"
  ],
  "acceptance/fixtures/s2-orders.mjs": [
    "100644",
    "100644",
    "a13703a5061a351be95cc2026f2cabe4775f927d",
    "51378e4c0da5110b215bd72a1995b94057fcfcb3",
    "M"
  ],
  "acceptance/fixtures/s3-records.mjs": [
    "100644",
    "100644",
    "2fbb51773b4ebc974960fa68bd0ca5139b08660e",
    "47f8d92131f628ab61815ec704bad6776f8eabbe",
    "M"
  ],
  "acceptance/integration/b1-legacy-coverage.test.mjs": [
    "100644",
    "100644",
    "ab963d29cfdbe5bf1b5d3e6df701e37b06eb5973",
    "909875aca9c2978a3fff996797af04b4022ca541",
    "M"
  ],
  "acceptance/integration/b1-payments.test.mjs": [
    "100644",
    "100644",
    "34de1e814af67f3b1ce5ca760a449aaa6e7a5e10",
    "ad52d0de0a33631f32a705da04a4c5e49b21ebf2",
    "M"
  ],
  "acceptance/integration/cash-settlement.test.mjs": [
    "100644",
    "100644",
    "6d674a1b5988b417ba9f2b7f060ac2878293927c",
    "26cfc7b3c74b712ada7a2cdf9ffa3769f122981a",
    "M"
  ],
  "acceptance/integration/delivery31.test.mjs": [
    "100644",
    "100644",
    "0cf8c72d94f1311e62eaefc2a6a73283731d9c48",
    "0fc888cdd11a1ba444a7315efae007f74be860d2",
    "M"
  ],
  "acceptance/integration/demo-recovery.test.mjs": [
    "100644",
    "100644",
    "c1fd44f1d70500fc1d1647187f591e13b9792978",
    "bbf648856812d608a8e257cdc7bccc6832b107fc",
    "M"
  ],
  "acceptance/integration/procurement-approval.test.mjs": [
    "100644",
    "100644",
    "4e5b166c97d9eba5215d4eb3505456771b9112f2",
    "5daf928071578760663371c509cab76cd9818ec7",
    "M"
  ],
  "acceptance/integration/purchase-payment.test.mjs": [
    "100644",
    "100644",
    "93e7c8c4241a3b42c74a60f6881bbbf3b509fd11",
    "b49df38a58aef8726035e9494d184f4f178c228c",
    "M"
  ],
  "acceptance/integration/r1-reconstruction.test.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "07a9bb8755cfc360d0cad9b701682cb21c6df3da",
    "A"
  ],
  "acceptance/integration/s1-cash.test.mjs": [
    "100644",
    "100644",
    "cef78643555aa4de54becf0eba34ea69812fd13e",
    "2cdf84eba841f7a1d697f057c5c112299842f87e",
    "M"
  ],
  "acceptance/integration/s1-payment-identity.test.mjs": [
    "100644",
    "100644",
    "3d8d9d9fb2e75b00f7cd7aa0a9949f5b9e9fbf4f",
    "4bf59bd160b816389ae9f8f4a3c3e9ce32bfccf8",
    "M"
  ],
  "acceptance/integration/s1-purchase.test.mjs": [
    "100644",
    "100644",
    "338f5ca4d3d06982f65f8b9421ac347e0c3c03c8",
    "6fb9260058631c133d541f1be3cac9170cec7099",
    "M"
  ],
  "acceptance/integration/s3-registration.test.mjs": [
    "100644",
    "100644",
    "73fd6dfb02838e14407640dcce32c7d3e83d87b7",
    "8a3c3158f606c8668f3fb6f22dc16e9f88584a0e",
    "M"
  ],
  "acceptance/integration/u1-combined-funding.test.mjs": [
    "100644",
    "100644",
    "9df0bb351cbff959bb449bc91c8860327d48f2aa",
    "dc25096671677f5cb3b99deffdbf3a749c3f57e2",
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

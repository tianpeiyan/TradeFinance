"""Trusted-base acceptance integrity verifier for the independently reviewed #36 migration.

Compare the merge candidate with its base. No candidate files are executed here.
Exact old/new blob identities, modes and statuses include additions.
"""
import json
import re
import subprocess
import sys

PROTECTED = ["acceptance/",".github/","scripts/","audit/u1/visual.mjs","package.json","package-lock.json",".npmrc",".gitmodules",":(glob)eslint.config.*",":(glob)vite.config.*"]
EXPECTED = json.loads(r'''{
  ".github/workflows/demo-ci.yml": [
    "100644",
    "100644",
    "04ab11bedd9f6eba1090a568531bb38a9f42c4c4",
    "d7b9a3e179b1a6ad91c43f56d2a1395936238d85",
    "M"
  ],
  "acceptance/e2e/b1-coverage.spec.cjs": [
    "100644",
    "100644",
    "ddd32452542b72e2dbbb7101064613f66897d5a7",
    "f3a75db6520bc3a0698f18e600d573ec16683d68",
    "M"
  ],
  "acceptance/e2e/b1-funding.spec.cjs": [
    "100644",
    "100644",
    "4ba15f6bdcf2d65520c289501ad3cc0ef12beb9e",
    "a4b565feb481d8246900c9d6869c304699fc83d7",
    "M"
  ],
  "acceptance/e2e/b1-legacy-coverage.spec.cjs": [
    "100644",
    "100644",
    "6aae5ec7838b0b10685907b19e85855741d89247",
    "8a991fe260ea4c02631eb770a60667dac48cc324",
    "M"
  ],
  "acceptance/e2e/b2-receivable-adjustments.spec.cjs": [
    "100644",
    "100644",
    "cfc97820a1eb6ee5f286c8b8a4a636ec042d1203",
    "e308712f740ffbaab8fcf17acd1c6259560507ec",
    "M"
  ],
  "acceptance/e2e/b2-shipment-corrections.spec.cjs": [
    "100644",
    "100644",
    "764bb1aad52a7ad9e758b256dbc3001a21873bbe",
    "3310082215b20c9c366c7786fbbf5edbacb8a1b4",
    "M"
  ],
  "acceptance/e2e/cash-language-37.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "3b349793e75d3114bacfce2755b9babe2c674bf0",
    "A"
  ],
  "acceptance/e2e/cash-settlement.spec.cjs": [
    "100644",
    "100644",
    "5bfa311d532fd1444d7de2f2a0f0d13d8540d105",
    "cefb756469b8aa0f80b6360d3c052e34f6fc00b8",
    "M"
  ],
  "acceptance/e2e/delivery31.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "7dbcc7e7effeb72f13510a1d1c9a0b84056afcef",
    "A"
  ],
  "acceptance/e2e/demo-recovery.spec.cjs": [
    "100644",
    "100644",
    "1920673261eb2cb3b341cd16653e36e23cb50e5b",
    "eb486fea8b2a81deed11a94dc29471c66895fc13",
    "M"
  ],
  "acceptance/e2e/procurement-approval.spec.cjs": [
    "100644",
    "100644",
    "13f5bb0f17d51de792f06c085cf24527ea0688c9",
    "976289447987373b9733b4f54f123d1a9fe4b202",
    "M"
  ],
  "acceptance/e2e/purchase-payment.spec.cjs": [
    "100644",
    "100644",
    "05d58b1d712802f8037ffb1e330eb5ea0d021572",
    "e0b139ba2bccf7ca6a415c4cdc841e1bcb384262",
    "M"
  ],
  "acceptance/e2e/purchasing-language-37.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "7ffbe34c5f2be461ecfadea7c833d67507962614",
    "A"
  ],
  "acceptance/e2e/s1-cash.spec.cjs": [
    "100644",
    "100644",
    "675e6749c2d6030ec4bb5ad0b4e63301a93c4e52",
    "c2aecd30075c70d91de09048b6b3f0b4a1ac5e2e",
    "M"
  ],
  "acceptance/e2e/s1-payment-review.spec.cjs": [
    "100644",
    "100644",
    "05a3e7b61e873225bc9d3904f544e4be52f7d88b",
    "b88d14f809fd416a9f32bbfac0ce45bfc57926ee",
    "M"
  ],
  "acceptance/e2e/s1-purchase.spec.cjs": [
    "100644",
    "100644",
    "602c70cac58c893e79fe0a15a67455fbe31d7b10",
    "d48fce1e7fcd1df80713e1a5546fb8970774d3ea",
    "M"
  ],
  "acceptance/e2e/s1-shipping.spec.cjs": [
    "100644",
    "100644",
    "7860503c290677d5440626ceefa2821869cc97a9",
    "48ef0aee6bcdfa808b2ed56200949fd2d165f129",
    "M"
  ],
  "acceptance/e2e/s2-finance.spec.cjs": [
    "100644",
    "100644",
    "c60eb8a29439bde43c9a43b93d6db91b98c8cc84",
    "a126c2bd1e3615bf416a108331bf56e8db56251e",
    "M"
  ],
  "acceptance/e2e/s3-registration.spec.cjs": [
    "100644",
    "100644",
    "46bfa453a7f55eaa6e49f99f9fb4a84dca8c3d50",
    "17c6718078216692e312c1155a7acfe2959ae7c6",
    "M"
  ],
  "acceptance/e2e/sales-fields.spec.cjs": [
    "100644",
    "100644",
    "3f161eafa66db703387143471e2a2b6f2139e7f1",
    "811cf4c5f8ed3dba7a1aeca74d4babaa96878577",
    "M"
  ],
  "acceptance/e2e/sales.spec.cjs": [
    "100644",
    "100644",
    "57137b6cd5c06ab9e4cd744e32171a932cc8bd23",
    "2b14d7a240ccb5956cff15b8413927109f6ac8e2",
    "M"
  ],
  "acceptance/e2e/settlement-language-37.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "f05b6daf808705a403109ea5772370eabfe2c4f3",
    "A"
  ],
  "acceptance/e2e/settlement-recheck-31.spec.cjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "43b3ed065df743889af61fce74d6b9a356b3eee7",
    "A"
  ],
  "acceptance/e2e/shipment-receivables.spec.cjs": [
    "100644",
    "100644",
    "73b3b7070fdfa9a5df708b28a064c59b5b112fd8",
    "3da1aa69da722e84e3b11565e37756f816d49b24",
    "M"
  ],
  "acceptance/e2e/u1-combined-funding.spec.cjs": [
    "100644",
    "100644",
    "e6cdd3e487647101755657b91d61ff9590250acd",
    "1ef5fa812f844be132e4f886e0ca0cb05cd44165",
    "M"
  ],
  "acceptance/e2e/u1-current-draft-options.spec.cjs": [
    "100644",
    "100644",
    "611b69939d778e6485c788adb3483345a0d389ed",
    "efde1dd6fe8a81a0132312c1bed8d0f7b9d62919",
    "M"
  ],
  "acceptance/e2e/u1-funding-drafts.spec.cjs": [
    "100644",
    "100644",
    "61160ed8935072f607bccc4d4ddbdcf0c843de5d",
    "c82240d5d2ccd9fcd1c6cde3149ca066744be258",
    "M"
  ],
  "acceptance/e2e/u1-motion-journeys.spec.cjs": [
    "100644",
    "100644",
    "bef3111a60595fbc53a5410250357acf3f5d02ff",
    "b4eac903125ec186601d69189542d885ae63b8f0",
    "M"
  ],
  "acceptance/e2e/ui-experience.spec.cjs": [
    "100644",
    "100644",
    "1f33e8ce34807b502a6b0cbe76ad392cc854ce8f",
    "4d61e5656ef50fb0126c8b0baa684989c6d6da95",
    "M"
  ],
  "acceptance/fixtures/delivery31/legacy-b2.json": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "b4f90da0bcb307d356c8322f3d5003e8fea1b02e",
    "A"
  ],
  "acceptance/fixtures/delivery31/legacy-s2.json": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "bd9e5705de644fc8268521160ad33ffa0ef015c4",
    "A"
  ],
  "acceptance/integration/b1-payments.test.mjs": [
    "100644",
    "100644",
    "f8244d85479bc860c531b87a8213e6adde7e319f",
    "34de1e814af67f3b1ce5ca760a449aaa6e7a5e10",
    "M"
  ],
  "acceptance/integration/b2-document-corrections.test.mjs": [
    "100644",
    "100644",
    "01d36c1035877fd73a2119f1fb88a2a2a4fa8c28",
    "06ac56e81d2de543c3d08bbe415aa1fae1a27085",
    "M"
  ],
  "acceptance/integration/cash-settlement.test.mjs": [
    "100644",
    "100644",
    "f7c82dbc8e781244a11fdb122af16b4fa13d55f9",
    "f22ea0e9c29274a74c976888d7c41cbbe64c1fa8",
    "M"
  ],
  "acceptance/integration/delivery31.test.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "a8898d3909185d8e970e9a7702eaf8d7b0b4107b",
    "A"
  ],
  "acceptance/integration/s1-cash.test.mjs": [
    "100644",
    "100644",
    "76fbf7fd288a0cce8b595c0f3f91201e675072cd",
    "cef78643555aa4de54becf0eba34ea69812fd13e",
    "M"
  ],
  "acceptance/integration/s1-payment-identity.test.mjs": [
    "100644",
    "100644",
    "30c10785e3466f06fa3ac335f70b6453524736cb",
    "3d8d9d9fb2e75b00f7cd7aa0a9949f5b9e9fbf4f",
    "M"
  ],
  "acceptance/integration/s2-finance.test.mjs": [
    "100644",
    "100644",
    "cc5d5ff526aa1740117ff42dd362424fb6fe576f",
    "fcd5632cae9163c2c9b5a805441df7b74cee1d07",
    "M"
  ],
  "acceptance/integration/s3-registration.test.mjs": [
    "100644",
    "100644",
    "141729e27accfcd1bd453fe0d655426ae56e0c64",
    "73fd6dfb02838e14407640dcce32c7d3e83d87b7",
    "M"
  ],
  "acceptance/integration/settlement-scope-31.test.mjs": [
    "000000",
    "100644",
    "0000000000000000000000000000000000000000",
    "24de70bcee7192469c80323d19feb0701d3ab42b",
    "A"
  ],
  "audit/u1/visual.mjs": [
    "100644",
    "100644",
    "21455a8c622bf950325cf1a1b098a291e23a1595",
    "01daf7f5003284efd123f3977e03f33c4768f5b1",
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

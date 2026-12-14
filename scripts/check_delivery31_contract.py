"""Gate the exact #32/#37 migration using this file from the PR base commit only."""

import subprocess
import sys

PROTECTED = (
    "acceptance/",
    ".github/workflows/",
    "scripts/check_repo.py",
    "scripts/check_delivery31_contract.py",
    "audit/u1/visual.mjs",
)
# These are Git blobs (before, after), not filenames alone. See #32, #37 and PR #38.
# Includes the 2026-12-14 decision to remove date/amount similarity barriers.
EXPECTED = {
    'acceptance/e2e/b1-coverage.spec.cjs': (
        'ddd32452542b72e2dbbb7101064613f66897d5a7', '9d196968d3a0be1a38636725062dafcecfbf8c88',
    ),
    'acceptance/e2e/b1-funding.spec.cjs': (
        '4ba15f6bdcf2d65520c289501ad3cc0ef12beb9e', '867a53256f5c5e2d5e31f795926588778d95513e',
    ),
    'acceptance/e2e/b1-legacy-coverage.spec.cjs': (
        '6aae5ec7838b0b10685907b19e85855741d89247', 'b774f5a5d35d26ecfa186e52a9ca04027d40b350',
    ),
    'acceptance/e2e/b2-receivable-adjustments.spec.cjs': (
        'cfc97820a1eb6ee5f286c8b8a4a636ec042d1203', '5de5f3801e42b6a02be089d846b031fe50f7b580',
    ),
    'acceptance/e2e/b2-shipment-corrections.spec.cjs': (
        '764bb1aad52a7ad9e758b256dbc3001a21873bbe', 'cb2e1695846bc6da5d99dd8b9072aa90bf48f80d',
    ),
    'acceptance/e2e/cash-settlement.spec.cjs': (
        '5bfa311d532fd1444d7de2f2a0f0d13d8540d105', 'e3fb3e4940d40fb96f32b559b4e9d9347b442d61',
    ),
    'acceptance/e2e/demo-recovery.spec.cjs': (
        '1920673261eb2cb3b341cd16653e36e23cb50e5b', 'f7ce66520edc121f4f12aa23921fe98392abb1d7',
    ),
    'acceptance/e2e/procurement-approval.spec.cjs': (
        '13f5bb0f17d51de792f06c085cf24527ea0688c9', '9352ceb6b8de9af354cd1a61d97a4853a7d11737',
    ),
    'acceptance/e2e/purchase-payment.spec.cjs': (
        '05d58b1d712802f8037ffb1e330eb5ea0d021572', 'b37a1a5a2f5f3fd06e7d3a5dae2d789735ea607d',
    ),
    'acceptance/e2e/s1-cash.spec.cjs': (
        '675e6749c2d6030ec4bb5ad0b4e63301a93c4e52', 'f6433df60e97f693fa8cb0c8e941157cf3841bae',
    ),
    'acceptance/e2e/s1-purchase.spec.cjs': (
        '602c70cac58c893e79fe0a15a67455fbe31d7b10', 'acd055eeaccbf3a8a1da2d3d859422b165259aca',
    ),
    'acceptance/e2e/s1-shipping.spec.cjs': (
        '7860503c290677d5440626ceefa2821869cc97a9', '8edd2012b68ab1c9f1a5f27bb4fc3cd22e96b6d6',
    ),
    'acceptance/e2e/s2-finance.spec.cjs': (
        'c60eb8a29439bde43c9a43b93d6db91b98c8cc84', '9ab3d409c05c4744d88a1a54328d32d4b26e0193',
    ),
    'acceptance/e2e/s3-registration.spec.cjs': (
        '46bfa453a7f55eaa6e49f99f9fb4a84dca8c3d50', '75eb2a61c1b20bc62f88438459fea35f012876a2',
    ),
    'acceptance/e2e/sales-fields.spec.cjs': (
        '3f161eafa66db703387143471e2a2b6f2139e7f1', 'f0f17d42c93fab09c9dc84e62604920c2995a94b',
    ),
    'acceptance/e2e/sales.spec.cjs': (
        '57137b6cd5c06ab9e4cd744e32171a932cc8bd23', 'e08b3648e10c634a51f92b63f6bb6bdadd49fdd5',
    ),
    'acceptance/e2e/shipment-receivables.spec.cjs': (
        '73b3b7070fdfa9a5df708b28a064c59b5b112fd8', 'c843a4f08e4da249069451a4841c03f7123b6219',
    ),
    'acceptance/e2e/u1-combined-funding.spec.cjs': (
        'e6cdd3e487647101755657b91d61ff9590250acd', '572df6b215e9b4f7f3566772adcbe7184ec28d1d',
    ),
    'acceptance/e2e/u1-current-draft-options.spec.cjs': (
        '611b69939d778e6485c788adb3483345a0d389ed', 'b1d31e9123b079fbf4a35757421ac073863c962b',
    ),
    'acceptance/e2e/u1-funding-drafts.spec.cjs': (
        '61160ed8935072f607bccc4d4ddbdcf0c843de5d', 'ad6283c404cca3db61ce9d6d6b9b379e86832e8e',
    ),
    'acceptance/e2e/u1-motion-journeys.spec.cjs': (
        'bef3111a60595fbc53a5410250357acf3f5d02ff', 'aa88ea8525ad3de364fd514f5c9ff1e10d697344',
    ),
    'acceptance/e2e/ui-experience.spec.cjs': (
        '1f33e8ce34807b502a6b0cbe76ad392cc854ce8f', '4a5951accd15eb80ce41f6c4a39963b26326691c',
    ),
    'acceptance/integration/b1-payments.test.mjs': (
        'f8244d85479bc860c531b87a8213e6adde7e319f', '9a873566e8c9825aa2296b444643abd376ddd35a',
    ),
    'acceptance/integration/b2-document-corrections.test.mjs': (
        '01d36c1035877fd73a2119f1fb88a2a2a4fa8c28', '06ac56e81d2de543c3d08bbe415aa1fae1a27085',
    ),
    'acceptance/integration/cash-settlement.test.mjs': (
        'f7c82dbc8e781244a11fdb122af16b4fa13d55f9', 'f22ea0e9c29274a74c976888d7c41cbbe64c1fa8',
    ),
    'acceptance/integration/s1-cash.test.mjs': (
        '76fbf7fd288a0cce8b595c0f3f91201e675072cd', 'cef78643555aa4de54becf0eba34ea69812fd13e',
    ),
    'acceptance/integration/s1-payment-identity.test.mjs': (
        '30c10785e3466f06fa3ac335f70b6453524736cb', '3d8d9d9fb2e75b00f7cd7aa0a9949f5b9e9fbf4f',
    ),
    'acceptance/integration/s2-finance.test.mjs': (
        'cc5d5ff526aa1740117ff42dd362424fb6fe576f', 'fcd5632cae9163c2c9b5a805441df7b74cee1d07',
    ),
    'acceptance/integration/s3-registration.test.mjs': (
        '141729e27accfcd1bd453fe0d655426ae56e0c64', '0105e743c931fa559147ece3a4957f900766fdb0',
    ),
    'audit/u1/visual.mjs': (
        '21455a8c622bf950325cf1a1b098a291e23a1595', '2d85d96b055d00330f9f45e300df6e91fe4d2d89',
    ),
}


def verify(base, head):
    raw = subprocess.check_output([
        "git", "diff", "--raw", "-z", "--no-abbrev", "--no-renames",
        "--diff-filter=MDTR", base, head, "--", *PROTECTED,
    ])
    if not raw:
        return
    entries = raw.split(b"\0")
    if entries.pop() or len(entries) % 2:
        raise SystemExit("Invalid raw diff")
    seen = set()
    for meta, path in zip(entries[::2], entries[1::2]):
        file = path.decode("utf-8", errors="surrogateescape")
        old_mode, new_mode, old, new, action = meta.decode("ascii").split()
        if (old_mode, new_mode, action) != (":100644", "100644", "M"):
            raise SystemExit(f"Protected mode, deletion, or type change: {file!r}")
        if EXPECTED.get(file) != (old, new):
            raise SystemExit(f"Unapproved protected change: {file!r}")
        seen.add(file)
    if seen != set(EXPECTED):
        raise SystemExit(f"Incomplete #32/#37 migration. Missing {sorted(set(EXPECTED) - seen)!r}")
    print(f"Matched all {len(seen)} protected source and target blobs. Run the full suite.")


if __name__ == "__main__":
    verify(*sys.argv[1:])

"""Select only the single-user browser step. All other checks still run."""
import re
import subprocess
import sys


# Revisit when the demo starts consuming formal services or database files.
# Keep this explicit: docs/ also contains executable acceptance tests and policy.
INDEPENDENT = {
    "README.md",
    "docs/roadmap.md", "docs/requirements.md", "docs/business-model.md",
    "docs/product-design.md", "docs/demo-learning-guide.md",
    "docs/delivery-31/guide.md", "docs/delivery-37/business-language.md",
    "docs/database/v1/README.md", "docs/database/v1/dictionary.md",
    "docs/database/v1/30_shipping.md", "docs/database/v1/40_cash.md",
    "database/manage.py", "database/provision.sql",
}
MIGRATION = re.compile(r"database/migrations/[0-9]{4}/[a-zA-Z0-9_][a-zA-Z0-9_-]*\.sql")


def classify(raw):
    if not raw:
        return "full", "empty diff"
    fields = raw.split(b"\0")
    if fields.pop() or len(fields) % 2:
        raise ValueError("Malformed Git diff")
    for header, path in zip(fields[::2], fields[1::2]):
        old, new, _, _, status = header.split()
        name = path.decode("utf-8", "surrogateescape")
        if (old, new, status) not in (
            (b":000000", b"100644", b"A"),
            (b":100644", b"100644", b"M"),
        ):
            return "full", f"deletion, rename or file mode outside allowlist: {ascii(name)}"
        if name not in INDEPENDENT and not MIGRATION.fullmatch(name):
            return "full", f"path outside allowlist: {ascii(name)}"
    return "quick", f"all {len(fields) // 2} changes are independent documentation or database files"


def main(base, candidate):
    if not re.fullmatch(r"[0-9a-f]{40}", base):
        raise ValueError("Expected full base commit SHA")
    head = subprocess.check_output(["git", "rev-parse", "--verify", "HEAD^{commit}"], text=True).strip()
    if candidate not in ("HEAD", head):
        raise ValueError("Expected HEAD or its exact commit SHA")
    print(f"base={base} candidate={head}", file=sys.stderr)
    subprocess.run(["git", "merge-base", "--is-ancestor", base, head], check=True)
    # Without rename detection a move always includes a deletion. Read the
    # complete commit-to-commit diff, including unusual names and submodules.
    raw = subprocess.check_output([
        "git", "diff", "--raw", "-z", "--no-renames", "--no-relative",
        "--no-ext-diff", "--no-textconv", "--ignore-submodules=none", base, head, "--",
    ])
    mode, reason = classify(raw)
    print(f"browser scope={mode} ({reason})", file=sys.stderr)
    print(mode)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: ci_scope.py BASE_SHA HEAD")
    try:
        main(*sys.argv[1:])
    except (ValueError, subprocess.CalledProcessError, OSError) as exc:
        raise SystemExit(f"Cannot determine browser scope: {exc}") from exc

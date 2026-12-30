"""Scan Git-tracked files for accidental disclosure. Never print file contents."""
import argparse
import hashlib
import json
import re
import subprocess
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SECRET = re.compile(
    rb"-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|"
    rb"github_pat_[A-Za-z0-9_]{30,}|AKIA[A-Z0-9]{16}"
)
# Existing reviewed synthetic exports only. No fixture is required and no
# directory is exempt, even if a private ledger replaces a former sample.
SYNTHETIC_EXPORTS = {
    "43b43b4f7e66b29c1c031f0de13803b707a3bc0d98d4425771d4c1d192a8ff53",
    "ff81ba4333d8e2009565704441e68f22df7c446db0fef79c78f0681ea2408371",
    "c818bf104310245345145663787de3e682b9b6c92037140c9727eee28219c1a2",
    "f6df995a9c8934400d61e36deb885a4dd150ea6233ad9df412f3ba73b406d2aa",
    "6ce53d926eac18733065204a15c917e421e6e6369dff61100578686bf7ba3d49",
    "19896caa2995c463e7360d77788409f6bf5918d2d11bad31e1d6a9b85a17f816",
    "5ad207af3619a7cb703027e3a5e3d68a36587dbf9d5d38c0ec510ecb4ee573be",
    "2c8c1b4dcb44cf96e12ba838a3870b06c856c8bd6b7822778179b39fbc48e37f",
    "f80a5faa1901b693d2327de82c9fc30e1b16bfbe004738c4a04f59c7dc22dbe3",
    "892336608648fece3456eea631cc7bcdf0f360a8663cc34cda221eeecacf983c",
}


def file_error(name, data):
    """Use the same checks for staged blobs and for files in CI."""
    filename = Path(name).name.lower()
    if (filename in {".pgpass", "pgpass.conf", ".env"}
            or (filename.startswith(".env.") and filename != ".env.example")
            or filename.endswith((".pem", ".key", ".pfx", ".pdf", ".docx", ".xlsx",
                                  ".m4a", ".mp3", ".wav", ".dump", ".backup", ".sql.gz",
                                  ".dump.gz", ".backup.gz"))):
        return f"禁止提交私密配置、备份或原始文件 {name}"
    if data.startswith((b"PGDMP", b"--\n-- PostgreSQL database dump")):
        return f"检测到数据库备份 {name}"
    if SECRET.search(data):
        return f"检测到疑似凭据 {name}"
    if b"trade-finance-demo" in data:
        try:
            value = json.loads(data)
        except ValueError:
            return
        if (isinstance(value, dict) and value.get("kind") == "trade-finance-demo"
                and hashlib.sha256(data).hexdigest() not in SYNTHETIC_EXPORTS):
            return f"检测到应用账本，请移出暂存区并用合成数据复现 {name}"


def check_demo():
    fixtures = json.loads((ROOT / "acceptance/fixtures/finance.json").read_bytes(), parse_float=Decimal)
    a, b, fx = (fixtures[k] for k in ("A", "B", "FX"))
    assert a["shipment"] + a["customerCharge"] == a["receivable"] == sum(a["receipts"])
    assert sum(a["procurements"]) == a["goodsPaid"]
    refund = Decimal(a["goodsPaid"]) / a["refundDivisor"] * a["refundMultiplier"]
    assert refund.quantize(Decimal(".01"), rounding=ROUND_HALF_UP) == a["theoreticalRefund"]
    assert (sum(a["receipts"]) + a["actualRefund"] - a["goodsPaid"]
            - a["directPaid"] - a["afterSalesPaid"]) == a["savedResult"]
    assert a["savedResult"] - a["laterAfterSalesPaid"] == a["updatedResult"]
    assert b["receipt"] - sum(b["allocations"]) == b["unallocated"]
    assert b["receipt"] - b["allocations"][0] == b["unallocatedAfterReversal"]
    assert sum(b["details"]) == sum(b["payments"]) == b["application"]
    assert sum(b["payments"]) + b["indirectPaid"] == b["companyPaid"]
    assert sum(Decimal(n) * r for n, r in zip(fx["receiptsUSD"], fx["rates"])) == fx["receiptsCNY"]
    assert fx["receivableUSD"] - sum(fx["receiptsUSD"]) == fx["outstandingUSD"]
    print("Synthetic fixture arithmetic passed.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--demo", action="store_true", help="also check legacy fixture arithmetic")
    options = parser.parse_args()
    paths = subprocess.check_output(["git", "ls-files", "-z"], cwd=ROOT).decode().split("\0")
    for name in filter(None, paths):
        path = ROOT / name
        if not path.is_symlink() and path.is_file():
            error = file_error(name, path.read_bytes())
            if error:
                raise SystemExit(error)
    print("Tracked file checks passed.")
    if options.demo:
        check_demo()

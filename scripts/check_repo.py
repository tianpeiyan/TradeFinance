"""Baseline sanity checks; not a substitute for application integration/E2E or review."""
import json, re, subprocess
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

root=Path(__file__).resolve().parents[1]
required=['docs/requirements.md','docs/business-model.md','docs/product-design.md','docs/demo-acceptance.md','docs/roadmap.md','docs/issue-01.md','acceptance/fixtures/finance.json','acceptance/integration/sales.test.mjs','acceptance/e2e/sales.spec.cjs','acceptance/playwright.config.cjs']
for path in required:
    assert (root/path).is_file() and (root/path).stat().st_size>0, f'Missing {path}'
fixtures=json.loads((root/'acceptance/fixtures/finance.json').read_text(),parse_float=Decimal)
a,b,fx=(fixtures[k] for k in ('A','B','FX'))
assert a['shipment']+a['customerCharge']==a['receivable']==sum(a['receipts'])
assert sum(a['procurements'])==a['goodsPaid']
assert (Decimal(a['goodsPaid'])/a['refundDivisor']*a['refundMultiplier']).quantize(Decimal('.01'),rounding=ROUND_HALF_UP)==a['theoreticalRefund']
assert sum(a['receipts'])+a['actualRefund']-a['goodsPaid']-a['directPaid']-a['afterSalesPaid']==a['savedResult']
assert a['savedResult']-a['laterAfterSalesPaid']==a['updatedResult']
assert b['receipt']-sum(b['allocations'])==b['unallocated']
assert b['receipt']-b['allocations'][0]==b['unallocatedAfterReversal']
assert sum(b['details'])==sum(b['payments'])==b['application']
assert sum(b['payments'])+b['indirectPaid']==b['companyPaid']
assert sum(Decimal(n)*r for n,r in zip(fx['receiptsUSD'],fx['rates']))==fx['receiptsCNY']
assert fx['receivableUSD']-sum(fx['receiptsUSD'])==fx['outstandingUSD']
if (root/'.git').exists():
    paths=[root/p for p in subprocess.check_output(['git','ls-files','-z'],cwd=root).decode().split('\0') if p]
else:
    paths=[p for p in root.rglob('*') if p.is_file()]
secret=re.compile(r'-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[A-Z0-9]{16}')
for p in paths:
    rel=p.relative_to(root)
    if p.name in ('.env.example',): continue
    if p.name=='.env' or p.name.startswith('.env.') or p.suffix.lower() in {'.pem','.key','.pfx','.pdf','.docx','.xlsx','.m4a','.mp3','.wav'}:
        raise SystemExit(f'Forbidden sensitive/raw file type in public demo: {rel}')
    if p==Path(__file__): continue
    if p.is_file() and p.stat().st_size<3_000_000:
        try: data=p.read_text(encoding='utf-8')
        except UnicodeDecodeError: continue
        if secret.search(data): raise SystemExit(f'Potential credential: {rel}')
print('Bootstrap checks passed (documents, synthetic fixture arithmetic, basic credential/raw-file checks). No application tests implied.')

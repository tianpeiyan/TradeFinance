"""Reconcile only the synthetic CNY exports from the two-version browser journey."""
import json
from pathlib import Path

exports = Path(__file__).resolve().parent / 'exports'
def read(scenario):
    return json.loads((exports / (scenario + '.json')).read_text())['state']['tables']

base = read('A11')
assert [entry['result'] for entry in base['settlements']] == [50500, 48500]
ids = [r['id'] for r in base['payments']]
assert len(set(ids)) == len(ids) == 4

print('scenario\tin\tout\tfee\ttax\tnet\tactive payments\tsaved results')
for case, expected in [('unlinked',48500),('from-payment',48500),('A11',48500),('B01',48700),('B02',47500),
                       ('B03',50500),('B09-edit',48000),('B09-void',43500)]:
    data = read(case)
    def total(table, col='amountCents'):
        rows = [r for r in data[table] if not r.get('voided')]
        assert all(r['currency']=='CNY' and r['amountCents']==r['cnyCents'] for r in rows)
        return sum(int(r[col]) for r in rows)
    cash = total('receipts')
    paid = total('payments')
    fees = total('payments','feeCents')
    tax = total('taxReceipts')
    assert [r['id'] for r in data['payments']] == ids
    active = sum(not r.get('voided') for r in data['payments'])
    assert active == (3 if case=='B03' else 4)
    assert len(data['receipts']) == 2 and len(data['taxReceipts']) == 1
    assert data['settlements'] == base['settlements'][:1 if case in ('unlinked','from-payment') else 2]
    net = cash + tax - paid - fees
    assert net == 100 * expected, case
    amounts = [str(n//100) + '.' + str(n%100).zfill(2) for n in [cash,paid,fees,tax,net]]
    print(case,*amounts,active,[s['result'] for s in data['settlements']],sep='\t')

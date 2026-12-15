# R3 frozen V3 fixture

Generated via the actual R2 session at `1b5ab2751b6595c6dcbc3feb8d40ad5448130c1b` before R3 implementation. The same frozen version imported the export and compared the complete state exactly. No fake schema version or edited historic facts.

- Run: https://github.com/tianpeiyan/TradeFinance/actions/runs/49469315393
- Generator: isolated commit `7902ae5702b42ba2164ef6c0014238281cc8c6f3`, never merge its workflow.
- legacy-v3-history.json SHA-256: 5ad207af3619a7cb703027e3a5e3d68a36587dbf9d5d38c0ec510ecb4ee573be
- A: USD 1,000 with 2 product rows; first shipment USD 500 (300+200), confirmed AR USD 500 then +20, receipt USD 300 at 7.1, original collection reversed, 250 recollected, payment trace CNY 50, saved settlement CNY 2,080. Outstanding USD 270. Second shipment history 100 →160→200, draft remains at 160; latest combined shipment A 300 + B 250 = 550, not confirmed. Old invoice/method strings and attachment bytes included.

# TradeFinance

外贸财务管理 Web Demo。支持销售、采购与付款审批、出运与结汇、实际收付款、正式归集、出口结算和财务看板。数据与附件保留在当前页面会话内，刷新页面或点击「重置演示」会清空数据。

## 本地运行

需要 Node.js 22（22.12 或更新版本）与 npm。

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 4173
```

打开 <http://127.0.0.1:4173>。老板可创建销售订单，在工作台审批和登记实付。员工可通过工作台查询本人申请与处理结果。

在「收款管理」登记客户水单并分配订单，在「付款管理」查看实际付款或补录已发生的支出。打开已确认结汇单核对并确认归集，然后在「出口结算」提取订单并保存版本。「财务看板」按实际资金日期筛选，点击金额和流水号可追溯来源。

## 验证

```sh
python3 scripts/check_repo.py
npm run lint
npm run build
node --test acceptance/integration/*.test.mjs
npm exec -- playwright install chromium
npm exec -- playwright test --config=acceptance/playwright.config.cjs
```

浏览器测试自行启动开发服务器，执行前请释放 4173 端口。CI 的 `demo-gate` 上传 Playwright HTML 报告。

## 项目资料

- [需求基线 V0.5（脱敏副本）](docs/requirements.md)
- [业务模型 V0.1（脱敏副本）](docs/business-model.md)
- [产品设计 V0.2（脱敏副本）](docs/product-design.md)
- [Demo 目标及验收标准](docs/demo-acceptance.md)
- [阶段计划](docs/roadmap.md)
- [D1 Issue](docs/issue-01.md)

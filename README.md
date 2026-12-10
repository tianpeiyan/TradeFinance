# TradeFinance

外贸财务管理 Web Demo。D1 提供客户管理、销售合同和审批流程。数据与附件保留在当前页面会话内，刷新页面或点击「重置演示」会清空数据。

## 本地运行

需要 Node.js 22（22.12 或更新版本）与 npm。

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 4173
```

打开 <http://127.0.0.1:4173>，切换到「员工A」新建客户并提交销售订单，再切回「老板」从工作台审批。老板可以在订单详情与财务看板查看有效合同金额。员工通过工作台查询本人申请与处理结果。

D1 的有效合同金额按每笔合同的录入汇率折为人民币、四舍五入至分后汇总。收款和付款在后续阶段开放。

## 验证

```sh
python3 scripts/check_repo.py
npm run lint
npm run build
node --test acceptance/integration/*.test.mjs
npm exec -- playwright install chromium
npm exec -- playwright test --config=acceptance/playwright.config.cjs
```

本地和 CI 的浏览器测试默认使用 Playwright 配套的 Chromium Headless Shell。首次运行或升级 Playwright 后，请执行上面的浏览器安装命令。浏览器测试自行启动开发服务器，执行前请释放 4173 端口。CI 的 `demo-gate` 上传 Playwright HTML 报告。

## 项目资料

- [需求基线 V0.5（脱敏副本）](docs/requirements.md)
- [业务模型 V0.1（脱敏副本）](docs/business-model.md)
- [产品设计 V0.2（脱敏副本）](docs/product-design.md)
- [Demo 目标及验收标准](docs/demo-acceptance.md)
- [阶段计划](docs/roadmap.md)
- [D1 Issue](docs/issue-01.md)

# TradeFinance

外贸财务管理 Web Demo。支持销售、采购与付款审批、出运与结汇、实际收付款、正式归集、出口结算、财务看板和可恢复的教学演示。

## 本地运行

需要 Node.js 22（22.12 或更新版本）与 npm。

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 4173
```

打开 <http://127.0.0.1:4173>。老板可创建销售订单，在工作台审批和登记实付。员工可通过工作台查询本人申请与处理结果。

在「收款管理」登记客户水单并分配订单，在「付款管理」查看实际付款或补录已发生的支出。打开已确认结汇单核对并确认归集，然后在「出口结算」提取订单并保存版本。「财务看板」的公司资金按实际资金日期筛选，点击金额和流水号可追溯来源。全量有效合同、累计出运和确认应收不受资金日期筛选影响。

## 保存、备份与教学

- 首次打开时是空白演示。每次成功办理业务后，浏览器自动保存当前演示。看到顶部「已保存」后，可在同一浏览器用同一站点地址刷新或重新打开。附件、审批历史、资金关系和已保存的结算版本随业务恢复。
- 老板可打开「演示数据」，选择 A 的五个阶段、B 的撤销练习或 FX 的美元收齐练习，点击「载入样例」。载入后打开「教学任务卡」，从实际单号进入详情，按卡片核对已有记录和下一步。已存在的收付款可直接查看和归集。[业务学习任务卡](docs/demo-learning-guide.md)
- 「载入样例」「导入并替换」都会替换唯一的当前演示。用「导出当前演示」下载 JSON 可保留现有进度。恢复时选择「演示备份文件」并点击「导入并替换」。备份检查失败会提示原因并保留当前演示。
- 「保存失败」时本页业务仍可查看，可先由老板导出备份，再点击「重试保存」。启动时若提示「恢复失败」，可导入有效备份或点击「重置演示」。重置立即清空当前演示，并自动保存空白。

保存使用浏览器本地存储。不同浏览器、设备和站点地址各自保存，可通过 JSON 备份转移进度。存储空间受浏览器配额限制，含附件的演示可导出备份留存。公开演示、备份和操作证据使用合成数据，真实业务在独立实例或数据空间核对。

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
- [U1 界面与状态变化设计](docs/ui/experience-redesign.md)、[可交互视觉参考](docs/ui/ui-reference.html)
- [U1 验收合同](docs/acceptance/u1.md)、[改版前实测记录](docs/acceptance/u1-baseline.md)
- [D1 Issue](docs/issue-01.md)

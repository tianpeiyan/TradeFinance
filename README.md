# TradeFinance · 外贸财务工作台

外贸团队用销售订单查账。经办人录入合同、付款申请和凭证，老板审批、核对实际收支并保存出口结算。客户可能先付定金，采购也可能在销售订单确定前就付款。每笔钱都要能追溯到原始凭证。

## 第一次接手

1. 读[项目进度](docs/roadmap.md)，正式版从空账启用。单机试用已结束，旧界面及用例仅供核对业务。
2. 读[业务需求](docs/requirements.md)和[金额口径](docs/business-model.md)。例如先付采购款 1,000 元，后来关联销售订单。订单已付增加 1,000 元，公司支出保持不变。
3. 核对现有行为可从[回归用例](docs/demo-acceptance.md)找到场景，再查[业务源码](src/)。正式版从[数据库设计总览](docs/database/v1/README.md)进入，按需查具体表和测试。实施范围和验收条件看对应 Issue。

## 正式版数据库

[安装、检查和恢复](docs/database/v1/README.md#operations) · [独立 PostgreSQL 16 验收](docs/database/v1/README.md#verification) · [迁移入口](database/manage.py)。F1 只交付数据库基础。[登录与人员管理](https://github.com/tianpeiyan/TradeFinance/issues/73)将接入正式版构建和真实账户验收。当前没有正式版网页发布包。

## 单机版历史参考

[运行和备份指引](docs/delivery-31/guide.md) · [业务词典](docs/delivery-37/business-language.md) · [页面取舍](docs/product-design.md) · [界面验收](docs/delivery-37/acceptance.md) · [验收契约](docs/delivery-31/contract.md)

仅需重现历史行为时，使用 Node.js 24 和 npm 启动原型。

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 4173 --strictPort
```

打开 <http://127.0.0.1:4173>。本地记录随浏览器配置和站点地址隔离。演示请用[合成样例](docs/demo-learning-guide.md)。先停止开发服务器，浏览器测试会自行占用 4173 端口。

```sh
python3 -I scripts/check_repo.py --demo
npm run lint
npm run build:demo
node --test acceptance/integration/*.test.mjs
npm exec -- playwright install chromium
npm exec -- playwright test --config=acceptance/playwright.config.cjs
```

## 提交前

公开仓库只使用合成数据。真实订单、回单、截图和备份留在公司私密环境。Git 默认忽略应用导出的文件名。

运行 `python3 .githooks/pre-commit` 检查暂存的账本、备份、凭据和 Markdown 相对链接。CI 同时扫描跟踪文件，无法撤回已经推送的内容。若当前克隆没有自定义钩子，可运行 `git config --local core.hooksPath .githooks` 随提交自动检查。

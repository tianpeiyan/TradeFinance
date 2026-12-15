# TradeFinance · 外贸财务工作台

按销售订单查账的单机 Web 应用。先看[现行需求](docs/requirements.md)和[试用进度](docs/roadmap.md)。Windows 交付与现场验证见 [#50](https://github.com/tianpeiyan/TradeFinance/issues/50)。

[老板单机版 · 一页运行、保存、备份及办理指引](docs/delivery-31/guide.md) · [业务词典](docs/delivery-37/business-language.md) · [L01—L12](docs/delivery-37/acceptance.md) · [#32 验收契约迁移登记](docs/delivery-31/contract.md)

## 开发与验证

在本机使用 Node.js 22.12+ 和 npm。下列命令启动开发演示。Windows 试用账本使用便携包的独立入口。

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 4173 --strictPort
```

打开 <http://127.0.0.1:4173>。本地记录随浏览器配置和站点地址隔离。演示请用[合成样例](docs/demo-learning-guide.md)。先停止开发服务器，浏览器测试会自行占用 4173 端口。

```sh
python3 scripts/check_repo.py
npm run lint
npm run build
node --test acceptance/integration/*.test.mjs
npm exec -- playwright install chromium
npm exec -- playwright test --config=acceptance/playwright.config.cjs
```

[金额与单据关系](docs/business-model.md) · [界面设计取舍](docs/product-design.md) · [按改动选择回归测试](docs/demo-acceptance.md)

## 提交前

公开仓库只使用合成数据。真实订单、回单、截图和备份留在公司私密环境。Git 默认忽略应用导出的文件名。

运行 `python3 .githooks/pre-commit` 检查暂存的改名账本、两份冻结样本和 Markdown 相对链接。合成验收样本目录由独立验收保护。此本地检查不属于 CI。若当前克隆没有自定义钩子，可运行 `git config --local core.hooksPath .githooks` 随提交自动检查。

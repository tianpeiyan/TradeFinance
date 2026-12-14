# 复验方式

产品和验收同一提交 [2642c00](https://github.com/tianpeiyan/TradeFinance/commit/2642c007a077e18ce47239565c65dac3a3a442f8)，本目录单独保存证据。所有输入均为合成数据。实际使用已有锁定依赖与本地 Chromium。干净环境可在项目目录执行 `npm ci` 和 `npm exec -- playwright install chromium` 后复验。仓库 CI 选择 Node 22，本地实际环境见 [environment.txt](logs/environment.txt)。

## 产品根目录执行

```sh
git rev-parse HEAD
git status --short --branch
git diff --check 521e585 HEAD
git diff --exit-code d55cf76 HEAD -- acceptance/fixtures/finance.json acceptance/playwright.config.cjs .github/workflows scripts/check_repo.py
python3 scripts/check_repo.py
npm run lint
npm run typecheck --if-present
npm run build
node --test acceptance/integration/*.test.mjs
d=$(mktemp -d)
mkdir -p "$d/screens"
TF31_EVIDENCE="$d/screens" PLAYWRIGHT_HTML_OUTPUT_DIR="$d/html" npm exec -- playwright test --config=acceptance/playwright.config.cjs --output="$d/results"
```

正式运行使用原 Playwright 配置，单 worker、零重试，输出单独存放以保留之前证据。日志中颜色变量警告来自 Node 终端。仓库检查、集成和 Chromium 退出码均为 0。公开回放只将测试源路径中的本机项目目录替换为 `/repo/TradeFinance`，同步更新源文件的路径索引，已逐项核对压缩包，浏览器快照、动作和网络记录保持原值。没有单独的 typecheck 脚本。业务测试没有浏览器界面，页面证据来自另行运行的 Chromium。

## 补充走查及复算

从产品根目录用 `node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4578 --strictPort` 启动构建产物。另开终端仍在产品根目录，运行 `node /path/to/journey.cjs`，将路径换成本目录的[脚本](journey.cjs)。本次采用临时输出目录。脚本创建隔离中文浏览器，使用真实控件从空账本办理，结算后对独立收款模拟一次存储配额不足，再恢复正常写入、重试、刷新。该脚本属于额外实操，没有替代仓库测试。

[按分复算脚本](reconcile.py)直接读[合成备份](exports/)，不引用产品计算函数。在证据目录运行 `python3 reconcile.py` 即可复验[收支及历史](logs/reconciliation.tsv)。金额依据是 #31 各独立分支预期。运行 `shasum -a 256 -c SHA256SUMS` 核对证据。回放可用项目的 `npm exec -- playwright show-trace /path/to/trace/A01.zip`。

## 门禁范围

在具备对应 Git 对象的产品目录进行只读核对。第一条版本检查针对 #38，第二条针对最终提交。这里未将待审验证器安装进主分支。

```sh
git show 52ff28420f3cfde3cad8c0ab47bb20e56367f100:scripts/check_delivery31_contract.py > "$d/governance.py"
python3 "$d/governance.py" d55cf76 521e585
python3 "$d/governance.py" d55cf76 2642c00
git diff 521e585 2642c00 -- acceptance audit/u1/visual.mjs
```

[三方文件版本](versions.tsv)逐行列出 main、#38、#36 文件的 Git blob。相对 #38 改动 28 份现有文件，另增 3 份专项脚本。相对 main，31 份既有验收或截图文件中 5 份沿用 #38 的确切版本，25 份在 #38 后变化，另有 1 份原先不在 #38 范围内的 s1-payment-review。9 个新增文件中 6 个来自原 #36。主分支当前的保护范围不包含截图脚本，#35 的新验证器包含它。见[实际试算结果](logs/governance.txt)和[逐文件行为差异](https://github.com/tianpeiyan/TradeFinance/blob/2642c007a077e18ce47239565c65dac3a3a442f8/docs/delivery-37/controls.md)。

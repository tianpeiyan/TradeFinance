# 复核命令和环境

各版本使用独立目录，锁文件安装依赖，合成数据。P0 为 761e19e0ae0e4bea2bb3f881e66ac15061ecf087，P 为 5dbd7515dd82f5273e2d091a0e651c7141165adf，V 为 46e5bbdbf1b42e54d26bb5c595e34a2cbc6c1f60。以下路径相对各自副本，日志出自本机 Node 24.24.0、npm 11.21.3、Playwright 1.65.2，GitHub CI 另用 Node 22。没有独立 typecheck 脚本。

## 业务与构建

```sh
git rev-parse HEAD
git diff --check d55cf76 HEAD
git diff --name-only --diff-filter=MDTR --no-renames d55cf76 HEAD -- acceptance/ .github/workflows/ scripts/check_repo.py
npm ci --cache=/private/tmp/tf31/npm-cache --no-audit --no-fund
python3 scripts/check_repo.py
npm run lint
npm run typecheck --if-present
npm run build
node --test acceptance/integration/*.test.mjs
```

P 上原门禁保护路径的 MDTR 结果为空。V 上保留候选差异，不能作为原门禁通过。安装记录含现有依赖弃用及安装脚本提示，未改版本与锁文件。原始输出见 [logs](logs) 与 [原始 ZIP](raw-logs.zip)。

## 完整 Chromium 复验

```sh
# P0 原超时，无重试
npm exec -- playwright test --config=acceptance/playwright.config.cjs --workers=5
# P 改用另一空闲端口，与 V 分别跑。临时文件未提交
sed 's/4173/4527/g' acceptance/playwright.config.cjs > acceptance/final-port.cjs
TF31_EVIDENCE=/private/tmp/tf31-triage/final-after npm exec -- playwright test --config=acceptance/final-port.cjs --fully-parallel --workers=9
# V 原配置 4173，单 worker
TF31_EVIDENCE=/private/tmp/tf31-triage/final-candidate-screens npm exec -- playwright test --config=acceptance/playwright.config.cjs
```

TF31_EVIDENCE 只指定额外导出图的目录，需先创建。无单步限时覆盖，无重试。P0 与 P 复现目的在于锁定原失败集合。V 保留原配置和完整流程。与第一次诊断逐个匹配文件名及用例标题，动作名及超时类首错人工核对。原失败编号与列表并发序号不同。

## 同组专项对照

在 P0 的临时副本只放入 P 新增的 settlement-scope-31.test.mjs 和 settlement-recheck-31.spec.cjs。用 node --test 运行前者，Chromium 运行后者。Web 服务为 127.0.0.1:4521，1 worker，0 retries，失败截图。P 与 V 保持相同两份测试，文件一致性见 [记录](logs/identity.txt)。本目录 [trace](trace) 来自 P 的 5 项回归。下载文件后可用 `npm exec -- playwright show-trace /path/to/B1.zip` 本机查看。

## 构建预览

P 的 dist 使用 `npm exec -- vite preview --host 127.0.0.1 --port 4519 --strictPort`。通过临时 Playwright 配置启动预览，baseURL 同端口，testDir 指向 P 的 acceptance/e2e，testMatch 仅限定 delivery31.spec.cjs 与 settlement-recheck-31.spec.cjs。1 worker，0 retries。预览 12 项单独计数，不代替 P 的 81 项整套复验。

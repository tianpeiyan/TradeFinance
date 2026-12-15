# #47 多来源结汇与精确核销自检

产品提交 `a0081c18970a07f1f26a13ee87130c069d31a0ba`，源码树 `0956963e12ceea74fbf8ddf14d45c3cb1846d17c`。自检证据单独提交。全部操作使用合成客户、合成单据和隔离的浏览器存储。

- 指定分支起点 `9a07c45f4cdd02e2694ea610a58064c664e8e641`，可信 main `f6b59639f0a03be4952d27e006bd49800ed217f1`。
- [验收候选 #58](https://github.com/tianpeiyan/TradeFinance/pull/58) 的 `d3fb27259ddab4cb4783bb35cc616131ce07276d` 和产品提交的 acceptance 树均为 `4531856841252e02d6dabfc42debc22017023f3d`。相对起点无受保护文件改动。相对 main 的 11 项均为起点带入的预批准差异。受保护的 `acceptance/integration/s3-registration.test.mjs:54` 原有行末空格保留。
- [环境、可信校验器和构建](raw/verification.log) · [148 项集成](raw/node.log) · [88 项 Chromium](raw/e2e.log) · [16 项专项复跑](raw/targeted.log)。本地 Playwright 沿用仓库配置、单 worker、零重试，使用隔离端口和结果目录。首次尝试在受限环境中启动 Chromium 遇到 SIGTRAP，授权后用新进程重跑。最终结果见上述日志。
- [附加业务走查](raw/scenario.log) · [8 个旧备份逐项对照](raw/migration.log) · [浏览器操作原文与导出复核](raw/capture.log)。附加脚本仅用于复现取证，不参与正式验收。

## 浏览器证据

| 业务步骤 | 观察结果 |
| --- | --- |
| [原定金](screens/01-deposit.png) | 实收 USD 5,000，A 分 3,000，B 分 2,000。上游订单、定金、出运和一笔运费由真实 session 建立后导入。 |
| [第一批](screens/02-AR1.png) · [第二批](screens/02-AR2.png) | 从合并出运生成结汇，第一批 A 扣 100、B 加 50，合计 6,950。第二批 8,000。 |
| [工作台](screens/03-tasks.png) · [核销定金](screens/04-apply-deposit.png) | 原到账的两份资金按订单办理，第一批剩 1,950。 |
| [超一分被拒](screens/05-rejected.png) · [改正后四目标](screens/06-four-targets.png) · [银行原单](screens/07-bank.png) | 第二笔 4,950 按 7.2 实收 ¥35,640。改正最后一项后合计只有两笔到账，第一张结清。 |
| [中期](screens/08-outstanding.png) · [撤销](screens/09-reversed.png) · [工作台重核、关联付款及新窗口恢复](screens/10-restored.png) | 第二张剩 5,000，撤销后 6,000，重核后 A 剩 4,000、B 剩 1,000。¥100 付款只保留追溯。 |
| [确认后调整](screens/11-adjust.png) | 选择 B 调减 50，再对同一笔反向更正。导出复核两项均指 B，现金 ¥70,640。 |
| [同一张选两批](screens/12-both-batches.png) · [逐订单确认](screens/13-one-ar.png) · [已有付款追溯](screens/13b-trace.png) | 在隔离副本中按四行合并，A 应收 9,900、B 应收 5,050。已有未分配运费 ¥40 归 B 并关联，未核销总额仍 14,950。 |
| [V3 历史](screens/14-v3.png) · [重新核对](screens/15-recheck.png) · [核对后确认](screens/16-rechecked.png) | 历史发票及方式可读。旧稿 120 + 40 保持 160，按当前 120 + 80 重新核对后才确认 200。 |

独立 Chromium 用例另测没有定金、一次收齐 USD 9,950 的情形，按 7.1 为 ¥70,645。两种入账方式汇率不同。集成主链还验证了尾款收齐、最终实收 ¥106,140。

## 旧备份与失败保护

用可信 main 的 R2 session 与本次版本分别读取相同的 4 份 V1、3 份 V2 和 1 份 V3。对照旧字段、金额、附件、核销、更正、结算快照和订单版本。逐份验证自动升级、手动导入、刷新、V4 重入和写入空间不足时原文及已有副本保留。原始文件摘要、各订单映射和财务对照见 [migration.log](raw/migration.log)。

冻结 V3 的 USD 500 来源拆为 300、200，确认后调整 +20，已核销 250，余额 270。撤销的 300 未复活。公司实收 ¥2,130、实付 ¥50、旧结算 ¥2,080 均保持。Chromium 重新下载的升级前原件与输入逐字节相同，SHA-256 为 `5ad207af3619a7cb703027e3a5e3d68a36587dbf9d5d38c0ec510ecb4ee573be`。

附加走查还验证了同一销售只确认部分出运行、剩余行改动后改回仍使旧预览失效、两份真实资金切片的结算、收付款更正后旧结算不重算。破坏历史核销、快照行、来源金额、行身份或表头折算后整份拒绝，当前数据不变。

## 交独立验收方复核的分币边界

[出运折算规则](../../docs/r2-shipment.md)按稳定行序累计折算取差。[T10 和 T32](../../docs/reconstruction-r0/acceptance.md)要求已确认依据不变，应收逐行折算，现金按真实资金切片。合成出运中 A 有 USD 100.01、200.01 两行，B 有 USD 100.01，汇率 7.5。确认 A 第一行及 B 后，只把 A 的第二行改成 201.02。B 的当期出运折算份额从 ¥750.08 到 ¥750.07，B 的已确认应收仍为 ¥750.08，原币与已保存依据不变。见 [scenario.log](raw/scenario.log)。本次保留两种计算口径。出运份额变动会使相应订单的既有结算提示待更新，旧金额不改，也不补记任何资金。

## 复现

在项目根目录使用已装好依赖与 Chromium 的环境。以下命令将取证脚本放到独立临时目录，保留仓库的正式验收文件。

```sh
stage=$(mktemp -d)
mkdir "$stage/base"
base=f6b59639f0a03be4952d27e006bd49800ed217f1
git archive "$base" src acceptance/fixtures | tar -xf - -C "$stage/base"
git show "$base:scripts/check_delivery31_contract.py" > "$stage/trusted.py"
python3 -I "$stage/trusted.py" --self-test
python3 -I "$stage/trusted.py" "$base" "$(git rev-parse HEAD)"
python3 scripts/check_repo.py
npm run lint
npm run build
for file in full.cjs capture.cjs scenario.mjs compare.mjs; do
  cp "audit/r3/raw/$file.txt" "$stage/$file"
done
node --test acceptance/integration/*.test.mjs
node "$stage/compare.mjs"
node "$stage/scenario.mjs"
npm exec -- playwright test --config="$stage/full.cjs"
sed 's/47481/47482/g;s@/full/@/focus/@g' "$stage/full.cjs" > "$stage/focus.cjs"
npm exec -- playwright test --config="$stage/focus.cjs" r3-reconstruction s3-registration r2-reconstruction b2-shipment-corrections s1-shipping shipment-receivables --trace on
```

截图复现会重新生成 screens 下的文件。另开终端运行 `npm run dev -- --host 127.0.0.1 --port 47483 --strictPort`，再在上面同一 shell 中运行 `node "$stage/capture.cjs" http://127.0.0.1:47483`。

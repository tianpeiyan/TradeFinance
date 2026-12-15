# Issue #48 出口结算与实际退税自检

[实施交接](../../docs/reconstruction-r0/r4-acceptance-handoff.md) · [操作说明](../../docs/r4-settlement.md) · [构建和可信校验](raw/verification.log) · [151 项业务集成](raw/integration.log) · [90 项 Chromium](raw/e2e.log) · [浏览器走查](raw/capture.log) · [迁移对照](raw/recovery.log) · [收支与损坏恢复](raw/scenario.log)

| 核对项 | Git 身份 |
| --- | --- |
| 可信 main | `dd859e253853b4a5a52de5bce33ccf9272133f60` |
| 指定起点 | `93294465701291d6e36d8497011eefe97306c5d3` |
| 产品 | `42075fac2055dd335df1963db185823f2bcbe8a0` |
| 产品 src 树 | `fe8c988dc553b2bf77b5a31d9d28b8176f3611a7` |
| [独立候选 #61](https://github.com/tianpeiyan/TradeFinance/pull/61) | `c58985bec51f029e441e12e428f2a5eca387f317` |
| 候选与产品相同的 acceptance 树 | `46c13d44aa3da4ae0c624c94342a8804d843bc56` |

候选分支已带入 [#62](https://github.com/tianpeiyan/TradeFinance/pull/62) 预批准的 18 个文件。相对指定起点未修改测试、校验器、依赖或工作流。自检使用合成数据。全量集成 151 通过，失败及跳过均为 0。单 worker、零重试的全量 Chromium 90 通过。原 4173 端口已有服务，本地运行使用隔离端口与输出目录。正式 PR 检查使用仓库原配置。

## 逐层金额与页面证据

合成订单、采购、出运、结汇和上游资金由真实 session 建立。[独立主链](../../acceptance/integration/r4-reconstruction.test.mjs)确认每单只取自己的应收行和现金份额。以下截图通过 Chromium 导入这些业务数据，再操作页面，部分结算在独立副本完成。

| 环节 | 核对结果 |
| --- | --- |
| [自选范围](screens/01-partial.png) · [保存并查看排除项](screens/02-excluded.png) | A 定金 ¥21,000 + 实退 ¥1,500 − 货款 ¥18,000 − 直接费 ¥1,800 = ¥2,700。排除后续收入 ¥20,880。再提取全单仍为 ¥23,580。 |
| [公司第一版](screens/03-company-v1.png) · [A 待办](screens/04-obligations.png) · [B 第一版](screens/05-b-v1.png) | A、B 分别 ¥23,580、¥7,660。未核销 USD 4,000 和 1,000。A 合同未付与申请待付均指向 ¥24,000。公司 ¥70,640 + ¥2,300 − ¥42,300 = ¥30,640。 |
| [补退录入与凭证](screens/06-refund-form.png) · [过期预览](screens/07-stale.png) · [复核调整草稿](screens/08-draft.png) | 补录 ¥500 后拦截原 ¥27,680 预览保存。重新提取后合成草稿 −¥100 和附件仍在，更新预览为 ¥28,080。移除此项后保存正式第二版。 |
| [A 第二版](screens/09-a-v2.png) · [两笔退税](screens/10-refunds.png) · [B 第二版](screens/11-b-v2.png) | A ¥70,280 + ¥2,000 − ¥42,000 − ¥2,100 = ¥28,180。B ¥35,860 + ¥800 − ¥21,000 − ¥900 = ¥14,760。 |
| [公司第二版](screens/12-company-v2.png) · [订单对照](screens/13-orders.png) | ¥106,140 + ¥2,800 − ¥66,600 = ¥42,340。与两单合计相差的 ¥600 是公司间接费用。 |
| [恢复后第一版账户](screens/14-original-bank.png) · [第二版退税凭证](screens/15-restored-proof.png) | 更名及补款后旧版仍保留原客户、收款账户名、账号 000420、开户行和金额。刷新后导出，独立窗口重新导入，确认 3 笔收款、7 笔付款、3 笔退税，下载原付款和补退凭证核对内容。 |
| [历史估算](screens/16-legacy-parameters.png) · [全单重提](screens/17-full-order.png) · [恢复后旧版](screens/18-mixed-history.png) | V4 两版结果 ¥24,980、¥25,880，保留原估算 ¥10,400、¥18,080 和自定义参数。旧版排除货款 ¥63,280，新全单包含该款，结果 ¥25,880 − ¥63,280 = −¥37,400。保存不改变现金。 |

T32 验证两笔 USD 100.01 的应收折算合计 ¥1,500.16，真实到账 ¥1,500.15。订单结算 ¥740.08、¥750.07，另扣公司手续费 ¥1 后净收支 ¥1,489.15。原 [¥50,500 到 ¥48,500](../../acceptance/e2e/delivery31.spec.cjs#L300) 及教学场景 ¥35,000 到 ¥33,000 继续通过。

## 兼容与设计发现

- 对照可信 main 读取的 V1 四份、V2 三份、V3 和 V4 各一份。逐份深度比较完整业务状态，包括历史分配、更正、附件字节、旧参数和结算。手动导入、自动升级、刷新和 V5 重入结果相同。模拟原件副本和主数据两种写入失败，均保留已有内容。冻结 V4 下载原件 SHA-256 为 `2c8c1b4dcb44cf96e12ba838a3870b06c856c8bd6b7822778179b39fbc48e37f`。
- 可信 main 接受了一份人为损坏的冻结样本副本。退税单仍为 ¥9,500，快照实退与结果同时增加 ¥1 后读成 ¥9,501 和 ¥24,981。原因是旧检查只校验合计公式，缺少实退明细对账。影响是损坏的备份可显示与现金不符的历史结果。依据交接第 2 节及 T25 增加来源校验。12 种损坏均拒绝且当前会话不变，含删旧字段、混入旧参数、重复退税、重复核销、改动资金切片、账户及凭证数量。合法退税更正与误录作废后，原版本仍按各自历史来源读取。
- 首次开发回归有两例因提取时间改成必填而失败。恢复原兼容规则后，缺失时间照原样保留。补充截图脚本首次按固定标签寻找已带文件名的附件控件超时，改用标签前缀重新走通。未改独立验收。

## 复现

仓库根目录已有锁定依赖、Chromium 和可信 main 提交时可运行以下命令。附加脚本仅复现走查，不参与独立验收。截图重拍会替换本目录截图。

```sh
stage=$(mktemp -d)
base=dd859e253853b4a5a52de5bce33ccf9272133f60
mkdir "$stage/base"
git archive "$base" src acceptance/fixtures | tar -xf - -C "$stage/base"
git show "$base:scripts/check_delivery31_contract.py" > "$stage/trusted.py"
python3 -I "$stage/trusted.py" --self-test
python3 -I "$stage/trusted.py" "$base" "$(git rev-parse HEAD)"
python3 scripts/check_repo.py
npm run lint
npm run build
node --test acceptance/integration/*.test.mjs
for file in full.cjs capture.cjs inspect.mjs recovery.mjs; do
  cp "audit/r4/raw/$file.txt" "$stage/$file"
done
node "$stage/recovery.mjs"
node "$stage/inspect.mjs"
npm exec -- playwright test --config="$stage/full.cjs"
```

另开终端运行 `npm run dev -- --host 127.0.0.1 --port 48483 --strictPort`，随后在前一个终端运行 `node "$stage/capture.cjs"`。

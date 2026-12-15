# Issue #46 · R2 自检与操作记录

本地产品提交为 `665d1baac31dfdc6cc49800a3425b1dd81d1c3f6`。证据提交仅添加本目录。产品与验收树分别是 `a2deb66c78f6d757cbe7c08fa1c04b4502d6e233` 和 `e39c90199c3adddbc446e78bd66ffccb13fa1479`。分支从指定的 `919cff34f8b5ed2ef9f94f8454a3cfcd49105fc8` 继续，验收树与独立冻结版 `1f74e25bc2884467c5b6f51a78887ddba56124bc` 相同。相对主线 `11c0564c7790d7d68dad07db2ec3f9a248a9ff9b` 的 20 处受保护变更全部来自起点。产品提交没有修改验收或批准清单。

## 原始输出

| 检查 | 结果 |
| --- | --- |
| [业务集成](raw/node.log) | 141 通过，0 失败，0 跳过 |
| [全量 Chromium](raw/e2e.log) | 86 通过，单工作进程，0 重试，4.5 分钟 |
| [出运及结汇专项复跑](raw/targeted.log) | 7 通过，含 R2、S1、B2 和 D3。开发中首次专项 6 通过、1 超时，切换数量方式时读取了尚未渲染的输入框，已修复并复验 |
| [主线验证器、仓库检查、lint、构建及样本摘要](raw/verification.log) | 通过。验证器使用可信主线脚本，6 种篡改自检均被拒绝 |
| [跨订单、同单多商品、更正和结算历史](raw/scenario.log) | 补充业务实走。USD 13.35 按 7.5 折算为 ¥100.13，A ¥99.98 加 B ¥0.15。重排和备注未动来源版本。移除 B 后旧结算保留且待更新，重新核对 A 的草稿后确认 USD 16.67，补航次后仍锁定 |
| [V1/V2 前后对照](raw/migration.log) | 7 份合成备份均验证原件、自动升级、手动导入、关闭重开、V3 导出再导入和模拟配额失败 |
| [独立浏览器操作记录](raw/capture.log) | 同一产品源码上另用合成数据留图，记录导出来源行、附件入口和原件摘要。此记录与补充业务实走均不计入正式套件数量 |

## 关键操作

| 批次 | 出运 | 订单 A | 订单 B |
| --- | --- | --- | --- |
| [首次录入](screens/1-entry.png) | [USD 7,000](screens/1-shipment.png) | [出 40 件，剩 60 件、USD 6,000](screens/1-sale-A.png) | [出 30 件，剩 20 件、USD 2,000](screens/1-sale-B.png) |
| [第二次录入](screens/2-entry.png) | [USD 8,000](screens/2-shipment.png) | [再出 60 件，剩 0](screens/2-sale-A.png) | [再出 20 件，剩 0](screens/2-sale-B.png) |

A、B 共 USD 15,000，汇率 7，累计 ¥105,000。另建无明细订单 C，先出 USD 2,500，再输入 [USD 7,500.01 被拒且保留内容](screens/3-refused.png)，改回 USD 7,500 保存。导出后用新浏览器上下文导入、刷新，[第二批两行仍为 USD 6,000 与 2,000](screens/4-restored.png)。[含 C 的公司出运 ¥175,000、应收为零](screens/5-company.png)，[实际收付均为零](screens/6-cash.png)。

[历史跨币](screens/7-legacy-fx.png) 仍是 USD 100 合同、CNY 700 出运，余额不可比较。[历史超额](screens/8-legacy-over.png) 仍是 USD 100 合同、USD 120 出运。两份订单均提示核对，实收及既有结算结果各 ¥213。重新打开后下载的原文件 SHA-256 与冻结文件一致，为 `f6df995a9c8934400d61e36deb885a4dd150ea6233ad9df412f3ba73b406d2aa`。

旧版由可信主线 session 读取，使用独立契约逐项比较其 V2 记录和当前 V3。包含原三份 V1 固定样本、R1 综合 V1 以及三份冻结 V2。R1 综合样本实收 ¥98,000、实付 ¥71,005.23、退税 ¥6,000、两版结算 ¥35,000 和 ¥33,000 均保留。写满模拟在保存升级副本后拒绝主键写入，核对当前原文与先前副本未被替换。

## 复跑

在仓库根目录、依赖和 Chromium 就绪后执行。因本机 4173 已占用，使用[临时配置](raw/full.cjs.txt)继承仓库配置，隔离端口和输出位置。CI 保留原始配置。以下补充记录脚本以文本存档，不接入验收套件。

```sh
set -e
work=$(mktemp -d)
mkdir -p "$work/base"
git archive 11c0564c7790d7d68dad07db2ec3f9a248a9ff9b src acceptance/fixtures | tar -xf - -C "$work/base"
for file in full.cjs compare.mjs scenario.mjs capture.cjs; do
  cp "audit/r2/raw/$file.txt" "$work/$file"
done
node --test acceptance/integration/*.test.mjs
npm exec -- playwright test --config="$work/full.cjs"
node "$work/compare.mjs"
node "$work/scenario.mjs"
```

另行截图时在一份隔离的检出中运行开发服务器，执行 `node "$work/capture.cjs" http://127.0.0.1:47148`。截图将写到该检出的 `audit/r2/screens`。开发记录中显示的端口仅供复跑。

[来源行说明及零货值批次边界](../../docs/r2-shipment.md) · [独立验收交接](../../docs/reconstruction-r0/r2-acceptance-handoff.md)

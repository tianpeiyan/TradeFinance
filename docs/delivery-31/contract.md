# 验收变更与审核

## 开始开发前

按[任务模板](../issue_template.md)约定可核对的结果，预期来自业务口径。例如同一笔 2,500 元实收已核销 2,000 元，结算可以只纳入 2,200 元，公司实收、核销和旧版本均不变。先判断旧断言冲突来自业务变化、定位变化还是产品缺陷。独立验收方核对新旧预期，保留仍成立的断言。

<a id="scope"></a>

## 改动影响与定向命令

本地先跑最小验证。用唯一编码或返回的 ID 查回数据，只有验证排序、分页本身时才断言位置。失败先定位，只重跑受影响项，扩大范围时说明理由。普通业务 PR 无需在开发机预跑全套。

PR 从可信基线读取[分级规则](../../scripts/ci_scope.py)，核对实际合并候选双亲和全部 Git 差异。只允许单个普通文件在已知展示区域内变化，其他字节须一致。标题、行数、标签、本地结果均不参与判定。首次引入规则按完整档运行，读取或执行异常、无效输出不得放行。

| 档位 | 可核对的影响 | 最终候选必须执行 |
| --- | --- | --- |
| `quick` | 往来、销售列表中的翻页、查看单位或清除筛选按钮仅改一处纯汉字标题。动作、参数和逻辑均不变。新旧标题在其他正式代码或自动化中有直接引用就升为完整档。当前「查看」已用于定位 | 可信验收差异、仓库检查、Lint、类型检查（如适用）、正式构建。PR 补实际显示与点击结果，必要时附窄屏证据。免原有数据库、服务及浏览器套件 |
| `parties` | 仅调整往来单位收款账户区域已有样式规则中的像素间距，选择器、属性和其他内容不变。共享选择器不适用 | 快速检查加发布物和[指定页面场景](../../acceptance/accounts/test_accounts.py)，逐项核对测试名称，保留桌面与窄屏截图。免原有服务、数据库业务套件和其他页面场景，仍使用真实隔离服务 |
| `full` | 新模块、金额、付款、审批、权限、附件写入、历史、并发、迁移、共享弹窗、表单提交、跨模块、测试或工作流改动，以及混合、未知或无法证明影响的改动 | 快速检查及完整的数据库、服务、发布物、浏览器和独立回归验收 |

各档均按 Git 树执行已合入与新增的独立回归，文件数为零才免对应组。新增文件本身走完整档。轻量档有正式版独立文件时仍逐件运行，只有其中包含浏览器文件才安装 Chromium。执行器自测使用 Playwright 报告器，无需启动浏览器。

机器只核对改动边界，文案是否符合操作、是否存在动态定位依赖由实现者和独立评审在原流程中核实。业务含义或依赖存疑时补相关回归，随新候选完整验收。修改旧断言仍须独立预审。扩大自动分级范围须提供正反例并按工程变更完整验收。

按 [README](../../README.md#正式版隔离验收)准备依赖、构建和升级基线。以下命令按需选择。预判使用包含最新 main 的已提交版本，不能代替 CI 的双亲核对。服务端按完整方法名选择，浏览器按标题正则选择，未匹配不能算通过。

```bash
base=$(git rev-parse origin/main)
git merge-base --is-ancestor "$base" HEAD
git show "$base:scripts/ci_scope.py" | python3 -I - "$base" "$(git rev-parse HEAD)"
python -B -u acceptance/accounts/test_accounts.py --suite service --case test_party_directory
python -B -u acceptance/accounts/test_accounts.py --suite browser --case '首屏迟到不能把旧游标'
TF_BROWSER_SCREENSHOTS="$(mktemp -d)" python -B -u acceptance/accounts/test_accounts.py --suite parties
```

## 修复与回归

在能可靠定位问题的最早一层防止重犯。结构限制优先用类型、约束或 Lint，金额关系用计算测试，权限、事务和并发用真实受限连接，界面关键路径用浏览器。资金、权限、历史缺陷第一次发现即补回归。能复现时用同一用例验证旧版按预期失败、修复后通过，不能用环境错误充当复现。记录例外原因和替代验证。

## 验收保护

[独立检查](../../.github/workflows/acceptance-integrity.yml) 从目标分支读取[审核器](../../scripts/check_delivery31_contract.py)，核对实际合并候选。受保护差异须为空、精确匹配整组登记，或仅包含下述新文件。原有断言、夹具、SQL 验收、依赖、测试入口、运行配置和规则的变更仍须独立预审。

<a id="standalone"></a>

### 随业务 PR 新增独立回归

[审核器](../../scripts/check_delivery31_contract.py)只读取 Git 对象。目标分支到实际合并候选的**全部受保护差异**都须是下列路径的新增普通文件，Git 状态 A、模式 100644。可与正常业务改动一起提交，同一 PR 内可继续修订。合入后文件即受保护。若还改了旧文件（包括仅追加）、共享夹具、入口、配置或检查规则，须整组预审。执行器要求保留旧路径，确需删除或改名时先核实覆盖并独立维护。

| 场景 | 路径 | 运行方式 |
| --- | --- | --- |
| 正式服务 | `acceptance/standalone/service/test_<模块>.py` | 真实 HTTP 服务，可用老板会话或发匿名请求 |
| 正式浏览器 | `acceptance/standalone/browser/<名称>.test.mjs` | Playwright 和 Chromium，使用正式构建及已登录页面 |
| 数据库 | `acceptance/standalone/database/test_<模块>.py` | 隔离 PostgreSQL 16，空账，使用 `tf_runtime` 连接 |
| 纯 Node | `acceptance/regressions/<名称>.test.mjs` | 无外部依赖的 `node:test` |

模块名为 1–64 个小写英文字母、数字或下划线，以字母开头。名称为 1–80 个小写英文字母、数字或中划线，以字母或数字开头。每个文件至少一个用例，不得跳过、聚焦部分用例或提前退出。评审者仍须核实断言能否发现目标错误。

#### 正式版示例与定向运行

按[正式版隔离验收](../../README.md#正式版隔离验收)准备依赖与构建。只新增所需文件。Python 用例直接继承[测试基类](../../acceptance/accounts/standalone.py)，定义同步的 `test_*` 方法。浏览器从[登录夹具](../../acceptance/accounts/owner.mjs)引入 `test` 和 `expect`，在独立浏览器文件中使用普通函数或 `async` 函数。Playwright 不会执行生成器回调的函数体，执行器会拒绝这类文件。

```python
# acceptance/standalone/service/test_owner.py
from standalone import ServiceCase


class Owner(ServiceCase):
    def test_me(self):
        self.request("me", expected=401)
        self.assertEqual(self.request("me", cookie=self.owner)[0]["role"], "owner")
```

```js
// acceptance/standalone/browser/owner.test.mjs
import { test, expect } from '../../accounts/owner.mjs';

test('老板可以开通账号', async ({ page }) => {
  await page.getByRole('button', { name: '开通账号', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});
```

```python
# acceptance/standalone/database/test_owner.py
from standalone import DatabaseCase


class Owner(DatabaseCase):
    def test_empty(self):
        self.assertEqual(self.db.execute("SELECT current_user").fetchone()[0], "tf_runtime")
        self.assertEqual(self.db.execute("SELECT count(*) FROM tf.app_user").fetchone()[0], 0)
```

```bash
python -IB scripts/run_acceptance.py acceptance/standalone/service/test_owner.py
python -IB scripts/run_acceptance.py acceptance/standalone/browser/owner.test.mjs
python -IB scripts/run_acceptance.py acceptance/standalone/database/test_owner.py
```

指定路径可运行本地未提交的新文件。完整检查用 `python -IB scripts/run_acceptance.py --base "$(git rev-parse origin/main)"`。CI 在对应的浏览器检查后按 Git 树核对每个独立文件和实际执行数，先跑已合入文件，再跑新增文件。每个文件独享进程和临时数据库，文件内的用例可能共享数据，勿依赖执行顺序。凭据、响应和附件内容不得写入日志。维护执行器时可用 `python -IB scripts/test_standalone.py Runner Live` 在临时 Git 仓库验证正反例和三类真实样例。

#### Node 独立回归

用 Node 24 在文件内直接注册 `node:test` 用例。已有回归与新增回归分开执行，未涉及的组不启动。执行器按文件核对内容、实际事件与计数，空文件、跳过、待办或提前退出不能代替通过。依赖单机会话的[过期审批操作](../../acceptance/integration/stale-sale-review.test.mjs)随历史场景手动复核。正式审批上线时应验证旧请求无法推翻已生效的决定或改变合同额。

需要预检时，在包含最新 main 的候选分支从根目录按需执行以下命令。仅在本地基线落后时执行 `git fetch origin main`。

```bash
set -euo pipefail
base=$(git rev-parse origin/main)
git merge-base --is-ancestor "$base" HEAD
git show "${base}:scripts/check_delivery31_contract.py" | python3 -I - "$base" HEAD
node scripts/run-regressions.mjs "$base" new
node scripts/run-regressions.mjs "$base" existing
```

### 更新既有验收

先复核口径，待受保护差异稳定后，验收方核对路径、前后 Git 对象、模式和状态，独立运行正反例，通过单独的维护 PR 在审核器的 `PENDING` 中一次登记精确差异。只有基线仍与全部变更前对象一致时登记才适用。基线内容改变后不再适用，下次登记直接替换。登记后如再改受保护内容，须重新审核登记。旧版会拦截对自身的修改，维护方须证明失败仅来自预期自保护，核验候选审核器和既有回归，按 [#62](https://github.com/tianpeiyan/TradeFinance/pull/62) 的受控流程处理。禁止关闭检查、放行整个目录或由产品 PR 批准自己的变更。

## 检查与合并

提交稳定即按[交付模板](../pull_request_template.md)交验。主 Agent 在当前任务中安排独立评审与 CI 并行。GitHub 检查不会自动启动 AI 复审，同一账号的分工记录不代表不同身份批准。

### 独立评审

按实际行为选择评审深度，混合改动取最高风险。各级均须独立评审，不改变 [CI 分级](#scope)或合并权限。

| 级别 | 改动影响 | 评审重点 |
| --- | --- | --- |
| L1 快审 | 仅改文案、样式或间距，业务含义不变 | 核实显示、点击和必要的窄屏效果 |
| L2 常规 | 普通查询、筛选、表单交互 | 核对主路径、边界和关联行为 |
| L3 深审 | 资金、审批、权限、附件、历史、数据库或验收机制 | 独立验证高风险反例。例如驳回后重提，第一轮的旧页面仍不能批准第二轮 |
| L4 用户决策 | 改变业务口径或授权边界、削弱验收保护、重大不可逆操作 | 先确认用户已明确决定和授权，再按 L3 深审。已有决定不重复询问 |

1. 首轮对照 Issue 查完整差异，同类问题一次列齐。阻塞项写清触发条件、实际后果、代码位置或复现证据及验证方法。偏好建议和无关历史问题默认不触发返修。已存在的重大风险如影响本次交付，仍须阻塞。
2. 第二轮核对原问题、返修差异和受影响的旧行为，沿用原意见记录修复证据或排除理由，不重复提报。例如修改销售查询时，同条件刷新期间仍可编辑，撤权后迟到的响应不能恢复金额。
3. 第三轮聚焦剩余阻塞和新改动的影响。仍有阻塞就暂停逐条返修，重新分析根因和方案，调整后再审。轮次不构成放行依据。

### 候选与合并

- 同一候选的可信结果直接引用，默认不重新克隆或复跑。证据不足、环境差异、可疑失败或改动影响原结论时，只补验相关项。评审者另在 PR 记录所审基线、源提交、候选、反例、未覆盖项和结论，复跑注明理由与范围。
- 等 CI 完成后引用对应检查链接，核实档位、实际执行数和免跑依据，不重复抄写日志。性能变更核对最慢步骤、并行区间、总耗时与资源代价。仅改 PR 说明不触发测试。勿频繁轮询或反复改写结论。

合并前核对最新 main、源提交、合并候选双亲和文件树。三者任一变化都须重新判定，在最终候选上完成一次适用验证。主分支前进后若检查仍指向旧基线，先同步分支以生成新候选并重新送审。独立复审通过、阻塞意见已解决且必需检查全部通过后，才可按授权合并已审产品提交。受控维护仍按[更新既有验收](#更新既有验收)处理。

合入后核对 main 的双亲、文件树和推送检查，确认本次完结的 Issue 已关闭，仅登记或分步交付时保留未完成任务。检查失败时继续定位和处理，未核实前不得报告全部通过。

- [demo-gate](../../.github/workflows/demo-ci.yml) 保留既有检查名。常规 PR 检查跟踪文件、Lint、类型检查（如适用）、验收保护、结果复用及回归执行器。存在独立回归时必须运行并通过。正式网页构建、真实登录与服务验收随 [#73](https://github.com/tianpeiyan/TradeFinance/issues/73) 加入必需检查和复用范围。
- acceptance-integrity 使用可信基线独立判断受保护变更。
- [database](../../.github/workflows/database.yml) 始终汇总计划、构建和各组的结果与计数。完整档在两台工作机上并行。服务组先验 PostgreSQL 16 空库安装、可信基线升级、回滚重试、受限账号、真实并发与非空恢复，再跑服务。浏览器组跑发布物、Chromium 和正式版独立回归。两组校验同一份只读构建，各自使用临时集群、账号、端口、文件及密钥。失败、取消、缺少计数或意外跳过均不能通过。并行耗时按起止时间计算，工作机用时另计。

仅手动运行 Demo CI 时构建单机版并执行旧集成和浏览器测试。保留手动入口用于查证历史，不以旧版通过代替正式服务验证。只取消同一 PR 已被新运行取代的旧任务。

主分支推送时，Demo CI 和 database 分别[核对 PR 证据](../../scripts/reuse_ci.py)。只复用同仓库、同基线、同源提交的双亲合并。三项工作流最近结果及各自必需任务须全部成功，两个测试工作流记录的合并候选须相同，候选双亲和完整文件树须与实际合并一致。复用时摘要给出原运行链接，按该 PR 实际适用的范围认定通过。直接推送、压缩合并、历史证据缺失、失败、接口异常或任何不一致都回到完整档。PR 自身不能复用旧结果。工作流名称中的 PR 编号和提交用于核验，变更格式须同步更新验证器。

必需检查缺失、意外跳过、取消、失败或属于旧提交时，产品 PR 不合并。恢复前后都要有已提交的业务事实。删除或合并有效业务测试前，核对独有断言，并用历史缺陷或故障注入验证剩余用例能拦住同一错误。

## 原因及历史依据

- [#32 迁移登记原文](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31/contract.md)与 [#37 变更](https://github.com/tianpeiyan/TradeFinance/issues/37)解释为何保留金额判断、调整控件与相似交易规则。
- [#39](https://github.com/tianpeiyan/TradeFinance/pull/39)修复本地通过但 CI 传入 `HEAD` 失败的问题。现在审核器自测覆盖该调用方式。
- [R0 第 8 节](https://github.com/tianpeiyan/TradeFinance/blob/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/reconstruction-r0/implementation.md#8-独立验收与合并治理)及[历次精确审查记录](https://github.com/tianpeiyan/TradeFinance/tree/6d1eb80d27867ddec4056cd077b892a08781d4c3/docs/delivery-31-governance)保留当时的决策与文件清单。

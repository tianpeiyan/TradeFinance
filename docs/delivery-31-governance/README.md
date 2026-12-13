# #32 验收治理提案 · 需独立审核

本提案从 `d55cf76c198072819143dbffa32aa8214bac5314` 单独分支。没有业务代码、测试迁移或自动批准。维护者未完成独立审核时不要合并。首次变更因基线尚无验证程序，修改工作流会触发原保护并失败。请按仓库正常权限和审查流程处理。分支保护不允许时应保留阻塞，不应跳过、强推或取消检查。

**已撤回 B1-13 迁移。** 未认领水单的 700 元属于待确认的订单线索，产品已修复。原 `b1-recovery.test.mjs` 按原断言通过。旧候选包含该文件，现提案验证器已实测拒绝该候选。其余 27 份逐字节延续原提案，仍需独立审批。

1. 对照[登记表](https://github.com/tianpeiyan/TradeFinance/blob/091c42c6b3f8d53da15c0a3edaf61844b1fffed9/docs/delivery-31/contract.md)核对[实际候选差异](https://github.com/tianpeiyan/TradeFinance/commit/24779f5ebf1cf63c7c5570aaa6e63cc7954bacdd)。产品提交 `091c42c6b3f8d53da15c0a3edaf61844b1fffed9` 包含产品修复和新增验收用例，保留所有已有验收。后一个提交只改已有验收与关联截图辅助脚本，包括 21 份浏览器测试、5 份业务测试和 1 份辅助脚本。
2. 审核 `scripts/check_delivery31_contract.py` 里的 27 对 Git blob。审定的单位为完整集合与逐个版本。必须同时为原版本、目标版本、普通文件模式和修改操作。删除、改名、额外改动、子集、不同内容、模式变化均拦截。已有新增文件策略不变。工作流、原检查脚本、新检查脚本本身没有豁免。
3. CI 仅从 PR 的基线 SHA 读取审核程序。初次没有该文件时明确失败。即使后续完全匹配，仍执行仓库检查、依赖安装、Lint、类型检查（如有）、构建、全部业务测试、Chromium 验收和产物留存。改过一次后原 blob 不再匹配，无法再次作为通用授权。
4. 独立验收方审定后，维护者处理治理自锁。待治理生效，才可将上述已审定测试提交应用于产品分支。必须重新跑合并候选的全部门禁并做最终独立审看。若审核修改任何一个字节，先更新提案并重新审查。

本地在带有产品和候选提交的 Git 仓库中执行 `python3 -I /path/to/check_delivery31_contract.py 091c42c6b3f8d53da15c0a3edaf61844b1fffed9 24779f5ebf1cf63c7c5570aaa6e63cc7954bacdd`。验证程序可核对内容，不能替代验收方的业务判断。

## 审查载体与实际权限

[完整变更](contract.patch) 的 SHA-256 为 `b28913b8cd8013da16c82fa3f097f4d5f29acda470e25e803701a40f201f75d0`。GitHub 拒绝了实际工作流分支的推送，原因是 OAuth 凭据没有 `workflow` 权限。本 PR 仅供独立评审，未写入生效的 workflow 或验证器。此 PR 的 CI 只检查现有基线和审查材料，即使绿色也不能解锁迁移。以下过程可在基线的临时副本中复核补丁内容。

```sh
shasum -a 256 docs/delivery-31-governance/contract.patch
git apply --check docs/delivery-31-governance/contract.patch
git apply --stat docs/delivery-31-governance/contract.patch
```

独立维护者仍需按正常权限处理首次实际治理变更以及自锁，严禁绕过。此处没有要求将材料 PR 合入产品。

# 项目进度

**正式版 F1 数据库基础已合并，下一阶段为 F2。** 单机试用结束，业务流程和试用反馈作为正式版开发依据。正式版面向一家公司多人协作，尚无正式后端和生产部署。

| 阶段 | 当前依据与交付边界 |
| --- | --- |
| 单机试用 | [已合并业务流程](https://github.com/tianpeiyan/TradeFinance/pull/64)用于核对现有行为。Windows 便携包已交付，见 [PR #65](https://github.com/tianpeiyan/TradeFinance/pull/65) 和[现场记录 #50](https://github.com/tianpeiyan/TradeFinance/issues/50)。单机专属功能和测试退出日常维护 |
| F0 数据库设计 | [PostgreSQL 16 设计](database/v1/README.md)已在隔离库验证 |
| F1 数据库基础 | [PR #68](https://github.com/tianpeiyan/TradeFinance/pull/68) 已交付 [#67](https://github.com/tianpeiyan/TradeFinance/issues/67) 的[版本化迁移、受限账号、隔离验收和恢复操作](database/v1/README.md#operations)。本阶段不改业务界面、不接生产库 |
| 后续计划 | F2 [登录和人员](https://github.com/tianpeiyan/TradeFinance/issues/73)、[权限管理](https://github.com/tianpeiyan/TradeFinance/issues/74)、往来档案和附件。F3 销售、采购及付款。F4 出运、结汇及收款。F5 结算、看板与上线验收。各阶段另行确认范围 |

功能合并后更新本页。每次只处理明确交办的 Issue，在独立分支实现，提交 PR 并附实际验证结果，由项目评审者审核合并。

## 仍需业务确认

| 观察到的情况 | 当前边界 | 需要核对 |
| --- | --- | --- |
| 多单共用一份采购或一笔退税 | 每份采购至多关联一单，每笔实际退税登记在一单 | 是否存在跨单业务，各单份额以什么为准 |
| 到账与应收币种不同，或另扣银行费用 | 收款核销要求同币，付款手续费留在公司层 | 真实回单如何列示币种、汇率和扣费 |
| 单独出运赠品或极小数量 | 整批货值须为正，零货值行不形成应收 | 是否需要单独登记零货值批次 |
| 结算后补款、售后或真的发生退款 | 可另存新版。误录作废仅处理未真实发生的记录 | 实际如何判断一单办完，退款及多收多付如何处理 |
| 员工实际参与审批 | 老板最高权限，财务、采购、业务员分岗。业务员数据隔离，老板按岗位和个人配置操作权限 | 各岗位默认授权、非采购费用发起与老板本人申请如何审批 |

待确认项先用合成数据复现，经业务确认后再纳入 Issue。

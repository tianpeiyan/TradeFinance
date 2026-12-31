# 项目进度

**正式版已进入 F3.3 付款申请与审批。** 单机版代码已停止维护，可继续收集试用反馈。正式版优先支持老板按订单查账、算账，沿用 [Demo 的视觉与交互](product-design.md)。正式版面向一家公司多人协作，尚未生产部署。

| 阶段 | 当前依据与交付边界 |
| --- | --- |
| 单机试用 | [已合并业务流程](https://github.com/tianpeiyan/TradeFinance/pull/64)用于核对现有行为。Windows 便携包已交付，见 [PR #65](https://github.com/tianpeiyan/TradeFinance/pull/65) 和[现场记录 #50](https://github.com/tianpeiyan/TradeFinance/issues/50)。单机专属功能和测试退出日常维护 |
| F0 数据库设计 | [PostgreSQL 16 设计](database/v1/README.md)已在隔离库验证 |
| F1 数据库基础 | [PR #68](https://github.com/tianpeiyan/TradeFinance/pull/68) 已交付 [#67](https://github.com/tianpeiyan/TradeFinance/issues/67) 的[版本化迁移、受限账号、隔离验收和恢复操作](database/v1/README.md#operations)。本阶段不改业务界面、不接生产库 |
| F2.1 登录与人员管理 | [#73](https://github.com/tianpeiyan/TradeFinance/issues/73) 在「系统管理」下管理员工，使用真实账号、岗位与受限服务，见[开通与恢复](../README.md#正式版登录与人员管理) |
| F2.2 权限管理 | [#74](https://github.com/tianpeiyan/TradeFinance/issues/74) 按岗位、人员、动作和记录限定范围，通过客户建档、销售草稿及受限查询验收 |
| F2.3 往来档案 | [#78](https://github.com/tianpeiyan/TradeFinance/issues/78) 在客户管理维护[单位、供货类别与多收款账户](../README.md#往来档案与收款账户)。最近使用和业务推荐已提供受限查询 |
| F2.4 私有附件 | [#79](https://github.com/tianpeiyan/TradeFinance/issues/79) 在单位、具体账户与销售草稿管理[原件及历史](../README.md#私有附件)。微信拖入和截图粘贴仍待目标电脑实测 |
| F3.1 销售订单 | [#94](https://github.com/tianpeiyan/TradeFinance/issues/94) 从销售草稿提交，在工作台明确审批。查回历次合同与原件，处理错单并按版保存[预计毛利试算](../README.md#sales) |
| F3.2 采购合同 | [#95](https://github.com/tianpeiyan/TradeFinance/issues/95) 从销售订单或采购管理建单，按轮次核对原件，支持[提前采购和事后补关联](../README.md#purchases) |
| F3.3 付款申请 | [#96](https://github.com/tianpeiyan/TradeFinance/issues/96) 从采购、销售或付款管理申请，核对收款方、账户和重复申请风险，按轮查回原件，支持[审批和换户重审](../README.md#payments)。审批不产生支出。已付场景仅用隔离库合成数据验证 |
| 后续计划 | F3 后续接入实付登记及关联。F4 出运、结汇及收款。F5 结算、看板与上线验收。各阶段另行确认范围 |

财务、采购等岗位和已有账号测试保留。业务员只保留岗位定义及通用身份能力。用两个合成业务员验证身份隔离，无需在启用时开通业务员账号，当前不设计业务员专属页面、权限或流程。

功能合并后更新本页。每次只处理明确交办的 Issue，在独立分支实现，提交 PR 并附实际验证结果，由项目评审者审核合并。

## 仍需业务确认

| 观察到的情况 | 当前边界 | 需要核对 |
| --- | --- | --- |
| 多单共用一份采购或一笔退税 | 每份采购至多关联一单，每笔实际退税登记在一单 | 是否存在跨单业务，各单份额以什么为准 |
| 到账与应收币种不同，或另扣银行费用 | 收款核销要求同币，付款手续费留在公司层 | 真实回单如何列示币种、汇率和扣费 |
| 单独出运赠品或极小数量 | 整批货值须为正，零货值行不形成应收 | 是否需要单独登记零货值批次 |
| 结算后补款、售后或真的发生退款 | 可另存新版。误录作废仅处理未真实发生的记录 | 实际如何判断一单办完，退款及多收多付如何处理 |
| 员工实际参与审批 | 老板有最高业务权限，本人申请也须明确审批。员工默认无业务权限 | 非采购费用发起、财务利润可见范围和预计毛利的正式经营口径 |

待确认项先用合成数据复现，经业务确认后再纳入 Issue。

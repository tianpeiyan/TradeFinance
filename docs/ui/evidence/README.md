# U1 审查证据

全部为合成样例，日期 2026-12-11；产品代码基线 `22150c496fff0802433570b93ef2186dd0fb24c9`。

- `current/`：52 张产品原始 PNG 和 `observations.json`，来自[第二轮 UI 审查](https://github.com/tianpeiyan/TradeFinance/actions/runs/48749986007)。未裁剪、未修图。该运行已安装 Noto CJK。
- `reference/`：12 张设计参考原始 PNG 和 `reference-observations.json`，来自[等待字体/有限动画结束后的参考截图](https://github.com/tianpeiyan/TradeFinance/actions/runs/48751003786)。参考页是独立合成示例，不是产品改版结果。
- `ux-baseline-ci.log`：新增体验验收首次运行的原始 CI 日志，只去掉每行 GitHub 时间戳及行末空白；[运行链接](https://github.com/tianpeiyan/TradeFinance/actions/runs/48749985827)。保留实际失败位置，不能把它当实现后的验收报告。
- `ux-final-baseline-ci.log`：仅调整U1-01以允许分页/标准虚拟列表后的最终指纹复跑日志；[运行链接](https://github.com/tianpeiyan/TradeFinance/actions/runs/48751784564)。39项集成及原14条E2E通过，新9条仍8失败1通过；同样只去时间戳和行末空白，结论为改版前基线。

完整浏览器 trace、Playwright HTML 报告随以上 Actions artifact 提供，GitHub 配置保留 7 天；本目录保存不会因 artifact 过期而消失的关键原始截图、观察值和日志。可用仓库 `audit/` 脚本重新采集；重采的环境、提交、结果应另记录，不能覆盖此基线后仍沿用本报告数值。

本次 RAF 采样是无头主线程调度诊断，不是实际显示 FPS。完整结论及限制见 [实测记录](../../acceptance/u1-baseline.md)。

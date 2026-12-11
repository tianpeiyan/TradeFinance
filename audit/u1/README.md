# U1 性能复核

用同一应用构建模式、浏览器版本、系统字体、视口和同一份合成备份比较两个产品版本。需要 Node 22、仓库依赖和可用的 Chrome。证据目录可放在开发目录外。生产构建和临时浏览器资料由脚本创建后清理。

```sh
node audit/u1/pressure-fixture.mjs "$before_checkout" "$evidence"
export U1_CHROME_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
node audit/u1/performance.mjs "$before_checkout" "$evidence" "$evidence/before" --headed
node audit/u1/performance.mjs "$after_checkout" "$evidence" "$evidence/after" --headed
python3 audit/u1/analyze-frames.py "$evidence/before"
python3 audit/u1/analyze-frames.py "$evidence/after"
```

压力备份通过公开业务接口创建并导入复核。每条订单有一个客户、一个已确认结汇、一个客户水单和一个实付，各有独立的分配与归集关系。实际收款留下部分待归集余额。脚本校对所有订单级的款项及核销，并核对公司总额。浏览器通过「演示数据」导入同一文件，在销售单、公司流水、结汇详情和原始记录中逐项追溯。

每个版本采用一次预热和三次测量。每轮在订单与公司流水分别以 Chrome 合成滚轮持续滚动至少五秒，保留输入起止 User Timing、浏览器原始 trace 和资金数据摘要。另跑 A 的五个阶段、B 和 FX，记录订单返回、筛选清除、长表单、结算参数和正式保存、十次快速开关、错误修正的正确反馈。`timings.json` 分开记录浏览器事件到正确反馈、Playwright 往返耗时、长任务和布局位移。浏览器反馈耗时不是 INP。

把 `run-*-devtools.json.gz` 加载到 Chrome DevTools Performance 面板。按 `U1:run-N:order-scroll:begin/end` 与 `U1:run-N:funds-scroll:begin/end` 定位，缩小到其中首末滚动输入。分析脚本在渲染进程的 Frames 轨道按帧序号统计完整绘制、部分更新、丢帧和未绘制，并另外保留同一窗口内浏览器原生显示回调与呈现时间。`frames.json` 提供每轮原始计数、重复区间、最长相邻不完整帧、中位与最差值。Chrome 的呈现反馈来自具体平台的合成器，不能替代外部光学测量。[^1] [^2]

`--headed` 有效性依赖活跃的前台窗口与物理显示。实机跑使用 `display-macos.py` 读取 CoreGraphics 显示模式。无界面环境的 trace 只用于诊断。如果单独运行 `--raf-diagnostic`，返回的 RAF 分布也是调度诊断；该模式每帧执行调度观测，不用于实机完整帧判定。

[^1]: [Chrome DevTools Performance 面板与 Frames 轨道](https://developer.chrome.com/docs/devtools/performance/reference#analyze-frames)
[^2]: [Chromium 滚动与动画卡顿追踪](https://chromium.googlesource.com/chromium/src/+/main/docs/speed/debug-janks.md)

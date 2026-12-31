# TradeFinance · 外贸财务工作台

外贸团队用销售订单查账。经办人录入合同、付款申请和凭证，老板审批、核对实际收支并保存出口结算。客户可能先付定金，采购也可能在销售订单确定前就付款。每笔钱都要能追溯到原始凭证。

## 第一次接手

1. 读[项目进度](docs/roadmap.md)，正式版从空账启用，优先支持老板按订单查账、算账。单机版可继续收集反馈，代码已停止维护。正式页面沿用 [Demo 的视觉和交互](docs/product-design.md)。
2. 读[业务需求](docs/requirements.md)和[金额口径](docs/business-model.md)。例如先付采购款 1,000 元，后来关联销售订单。订单已付增加 1,000 元，公司支出保持不变。
3. 核对现有行为可从[回归用例](docs/demo-acceptance.md)找到场景，再查[业务源码](src/)。正式版从[数据库设计总览](docs/database/v1/README.md)进入，按需查具体表和测试。实施范围和验收条件看对应 Issue。

## 正式版登录与人员管理

[#73](https://github.com/tianpeiyan/TradeFinance/issues/73) 开放个人登录、改密和老板的人员管理。财务、采购等岗位可使用通用账号功能。业务员仅保留岗位定义和通用身份能力，无需开通业务员账号。[#74](https://github.com/tianpeiyan/TradeFinance/issues/74) 接入权限管理、客户建档和销售草稿。[#78](https://github.com/tianpeiyan/TradeFinance/issues/78) 在客户管理中维护各类往来单位和收款账户。[#79](https://github.com/tianpeiyan/TradeFinance/issues/79) 接入单位、账户和销售草稿的[私有附件](#私有附件)。审批与资金写入尚未开放。正式发布只取 `dist/`、[server/](server/) 和 [database/](database/)，不携带旧应用、测试、虚拟环境或凭据。

### 准备与启动

1. 按[数据库安装与升级](docs/database/v1/README.md#operations)准备 PostgreSQL 16、数据库名、环境和分角色的凭据文件，迁移至 `0005`。只有四个预置岗位，没有预置人员。旧经办人不会自动得到登录权限。
2. 在仓库根目录用 Node 24 和独立的 Python 3.12 虚拟环境执行以下命令。默认构建以 [web/](web/) 为入口，服务只提供正式构建。使用 Flask 和 Waitress 提供同源页面与接口，复用 psycopg 和数据库启动检查。密码交给 [argon2-cffi](https://argon2-cffi.readthedocs.io/en/stable/api.html) 的 Argon2id 实现处理。

```sh
npm ci
npm run build
python -m pip install -r server/requirements.txt
```

3. 仅首次启用时，由获授权的运维人员在受控终端提供 `tf_migrator` 凭据，运行 `python -B -m server init-owner <账号> <姓名>`。由老板本人交互输入密码。无公开注册接口，已开通后不能重复初始化。非交互调用只接受安全管道输入，密码不得写入命令行、日志或配置。
4. 单独启动服务，数据库凭据只提供 `tf_runtime` 的 `PGPASSFILE`。配置[独立的银行账号密钥](#往来档案与收款账户)和[附件私有目录](#私有附件)。沿用 `TF_DB_HOST`、`TF_DB_PORT`、`TF_DB_ENV`、`TF_DB_NAME`。以下地址仅限本机预发布库，浏览器按相同地址访问。

```sh
export TF_ORIGIN=http://127.0.0.1:8080
python -B -m server serve --port 8080
```

服务只监听本机。生产配置要求 `TF_ORIGIN` 为 HTTPS 站点源，含必要端口，不带路径和尾斜线。前置代理须保留 Host 与 Origin，关闭请求体、Cookie 和敏感参数日志。站点未配置、环境不符、连接验收库、版本不符或正式构建缺失时拒绝启动。本阶段不含线上部署。

### 开通、退出和恢复

- 老板在「系统管理 → 人员管理」中开通账号、选择一个岗位并设置临时密码，通过安全渠道单独交给本人。账号用 3 至 40 位字母、数字或 `._-`，以字母或数字开头，不区分大小写。密码 15 至 128 个字符。临时密码 24 小时有效，登录后只能修改本人密码或退出，改密后重新登录。
- 按姓名或账号搜索，可同时筛选岗位、账号状态。关闭改岗弹窗保留筛选条件和焦点。「改岗」在下一次请求生效。「停用」立即撤销所有设备的会话，重新启用后须重新登录。「记录」可核对经办人、时间及变更前后状态。系统至少保留一位已设置本人密码的在用老板。
- 在「个人中心 → 我的账号」可修改本人密码。忘记密码的员工请老板核实身份并重置临时密码。老板本人失去访问权限时，运维核验本人后在受控终端使用迁移角色运行 `python -B -m server recover-owner <账号>`，由本人输入新密码。只恢复在用老板，不改人员 ID 或岗位。主动改密、重置和恢复都使既有会话失效。
- 同一账号 10 分钟内连续失败 5 次后限制尝试。普通会话最长 8 小时，临时会话最多 15 分钟。浏览器只用 HttpOnly、SameSite=Strict 的会话 Cookie，HTTPS 下强制 Secure。数据库只保存绑定站点和库名的会话摘要。退出删除当前会话，页面后退或切换账号时重新取身份。参见 [OWASP 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。

### 权限与销售草稿

- 只有老板也可使用。在「销售管理 → 客户管理」新增客户，再到「销售订单」选择客户，填写合同日期、币种、汇率和金额，保存草稿。负责人默认是本人，老板可代人录入或单独更改一张未提交草稿的负责人。原经办人和客户归属不变。
- 「系统管理 → 权限管理」按岗位设置默认操作，再按员工选择跟随、单独允许或单独禁止。未设置时默认禁止。单笔授权按员工和操作分别勾选，可只选明确授权的记录，或同时保留本人负责的记录。改岗收回个人允许和单笔授权，保留单独禁止。老板可查变更记录。多人同时保存时如遇冲突，请重新打开核对。
- 员工新增记录只能由本人负责。新增订单须能查看所选客户。编辑和删除须同时能查看该订单。客户资料、合同金额独立判定，修改金额还须有金额查看权。仅无引用、从未提交的草稿可删除，保留原单和操作记录。权限在下一次请求时复核。
- 每单到账份额、公司到账核对、采购产品和交期只接入受限查询。此阶段没有对应的业务录入页面。

### 往来档案与收款账户

- 在「客户管理」用「新增客户」建立客户，或用「新增往来单位」建立供应商、货代和其他单位。负责人默认本人，只有老板可指定他人或更改已有负责人。新增时留空编码会自动生成，手填编码全公司唯一，忽略首尾空白和大小写。按名称、简称、编码、供货类别、联系人或负责人查询，每页最多 20 家。同名单位按编码区分。
- 停用单位退出新单候选，仍可筛选「已停用」查历史。在「权限管理」调整员工的单笔授权时，已授权的停用单位会标明状态并保留勾选。取消勾选并保存后，不能再为该停用单位新增单笔授权。
- 在「管理供货类别」中新增或停用类别。建档或编辑供应商时可多选，取消勾选只解除当前供应商的关联。停用类别保留在原档案中，退出新选择和推荐。
- 点「查看」核对单位资料。可暂不建账户，也可新增多个对公或个人账户。银行账号保留前导零，接受 5 至 128 位数字或字母，去掉分组空格和短横线。设为默认会取消原默认。换号须录入新账号，保存成功才停用原账户。并发修改冲突时重新打开核对，历史单据仍指向原账户。
- 客户与其他单位的查看权分别设置。编辑、停用、选择收款方、维护账户和查看完整账号都须同时能查看该单位，按各自动作和范围授权。选择、维护或查看完整账号的人员可见账户摘要。完整账号仅可逐笔按需查看，每次查看留痕。关闭弹窗或再次请求会清除已显示的完整账号。
- 服务通过 `TF_BANK_KEY_FILE` 读取仓库外的密钥文件绝对路径。首次启用前在受保护目录生成 32 个随机字节的二进制文件，仅服务账号可读，权限 `0600` 或 `0400`。可使用下列命令，路径替换为本机专用位置。独立保管和备份原密钥，恢复数据库时须配套提供。切勿覆盖或随数据库打包。未配置或密钥不符时无法写入或解密银行账号，其他档案功能仍可用。隔离测试自行生成临时密钥。

```sh
export TF_BANK_KEY_FILE=/path/to/private/bank.key
(umask 077 && python -c 'import os, secrets; open(os.environ["TF_BANK_KEY_FILE"], "xb").write(secrets.token_bytes(32))')
```

### 私有附件

- 保存单位后在「查看」里打开「单位证照」「单位银行资料」或「单位授权书」。要归到具体账户，在该账户下点「银行资料」或「授权书」，先核对户名、银行和尾号。换号后旧资料仍在原账户下。停用的单位和账户保留授权查阅，停止新增和修改。
- 保存销售草稿后，在该行点「合同附件」。在附件区拖入文件、粘贴截图或点「选择文件」多选。每个文件单独自动保存，失败时核对提示，只重试失败项。粘贴普通文字不会上传。微信未提供可读文件时请先保存，再选择文件。目标电脑上的微信拖入和截图粘贴待实测。
- 附件保存期间请等待，全部处理完才能关闭窗口或返回单位资料。登录状态或权限变更会中断队列，未发送的文件不会自动续传。看到中断提示后，请重新打开原记录核对，只补传缺少的文件。
- 同名文件分别保存。点「替换」后，可在替换区拖入、粘贴或选择一份新文件，填写原因并点「确认替换」才会保存。取消不会新增文件。解除关联也须填写原因。原件及办理人、时间和原因保留在历史记录中。旧的当前件下载路径随关联解除而失效。原件按需下载，无公开地址或在线预览。已有附件历史的草稿不可删除。
- 多人或多个页签同时办理时，已确认的替换和解除只针对当时选中的原件。若其他人先替换或解除，窗口会提示本次操作未生效。请重新打开附件，核对最新原件和历史记录后再决定是否继续。同名新文件不会自动成为替换或解除的对象。
- 在「权限管理」分别授予单位证照、银行资料及授权书、销售合同的下载和维护权限。下载包含清单、当前及历史原件，维护还须有对应下载权。证照要求能查看该单位。银行资料和授权书还要求能查看该单位的完整银行账号。销售合同要求能查看草稿、金额和相应客户。岗位和个人规则按单位或订单限定范围，上传人不保留额外权限。撤权后下一次请求重新校验，已下载到设备的副本须另行管理。

#### 配置与文件限制

在服务账号下为每个环境单独建立空的私有目录，须在仓库、发布目录和静态目录外，使用支持硬链接和目录同步的本地 POSIX 文件系统。目录由服务账号持有，权限 `0700`。原件按随机键存放，权限 `0600`，由部署方提供磁盘及备份加密。路径示例需替换。下列建目录命令只在首次启用时运行，**不要覆盖现有目录**。

```sh
export TF_ATTACHMENT_DIR=/path/to/private/originals
mkdir -m 700 "$TF_ATTACHMENT_DIR"
export TF_ATTACHMENT_MAX_BYTES=67108864
```

- 单文件默认 64 MiB，可按扫描件样本和容量调整字节上限，重启后生效。支持 DOCX、XLSX、PDF、静态 PNG 和 JPEG。文件名不超过 255 个 UTF-8 字节。图片不超过 5000 万像素。使用未加密、有页面的 PDF 和未加密、无宏的 Office 文件。Office 最多 4096 项，目录最多 2 MiB，展开总计最多 256 MiB，单个受检主文档或关系 XML 最多 8 MiB。格式检查不代替恶意内容扫描，未检查 PDF 内嵌媒体。
- 仅 `POST /api/attachments/…/upload` 使用 `application/octet-stream` 原始文件体。Waitress 在缓冲前按该路由设置上限，Flask 对同一路由再次检查。原 JSON 接口仍使用 Flask 8 KiB 和 Waitress 16 KiB 限制。仓库没有部署反向代理。上线时仅对此上传路由同步代理的请求体限制、超时、临时盘空间和访问控制，其余路径保留原限制。不得把附件目录映射为静态资源，不记录文件体、文件名、原因、Cookie 或请求头。
- [备份与异库恢复](docs/database/v1/README.md#operations)须一起核对数据库和原件，另行保管银行密钥。使用 `python -B -m server verify-files` 检查当前及历史原件与银行密钥。

### 正式版隔离验收

平时按[改动影响与定向命令](docs/delivery-31/contract.md#scope)选最小验证。下面保留完整复验入口。使用非 root 账号、PostgreSQL 16 工具和合成数据，将受信基线导出至仓库外的空临时目录。[database](.github/workflows/database.yml) 完整检查共用一次正式构建，[数据库验收](docs/database/v1/README.md#verification)和服务一组，发布物、Chromium 和[独立回归](docs/delivery-31/contract.md#standalone)一组，两组在独立工作机并行。前端 Lint 沿用 [demo-gate](.github/workflows/demo-ci.yml)。

```sh
npm run lint
npm run build
python -m pip install ruff==0.17.8
ruff check --isolated --select E4,E7,E9,F,I,B server database/manage.py acceptance docs/database/v1/tests scripts/run_acceptance.py scripts/test_standalone.py scripts/ci_scope.py scripts/test_ci_scope.py scripts/reuse_ci.py scripts/test_reuse_ci.py
python -IB scripts/test_ci_scope.py
python -I scripts/test_reuse_ci.py
npm exec -- playwright install chromium
prior=$(mktemp -d)
git archive origin/main database | tar -x -C "$prior"
export TF_BASE_DATABASE="$prior/database"
python -u docs/database/v1/tests/accept.py
python -B -u acceptance/accounts/test_accounts.py
python -IB scripts/test_standalone.py
python -IB -u scripts/run_acceptance.py --base "$(git rev-parse origin/main)"
```

## 单机版历史参考

[运行和备份指引](docs/delivery-31/guide.md) · [业务词典](docs/delivery-37/business-language.md) · [页面取舍](docs/product-design.md) · [界面验收](docs/delivery-37/acceptance.md) · [验收契约](docs/delivery-31/contract.md)

收集试用反馈或对照旧界面时，使用 Node.js 24 和 npm 启动原型。

```sh
npm ci
npm run dev -- --host 127.0.0.1 --port 4173 --strictPort
```

打开 <http://127.0.0.1:4173>。本地记录随浏览器配置和站点地址隔离。演示请用[合成样例](docs/demo-learning-guide.md)。先停止开发服务器，浏览器测试会自行占用 4173 端口。

```sh
python3 -I scripts/check_repo.py --demo
npm run lint
npm run build:demo
node --test acceptance/integration/*.test.mjs
npm exec -- playwright install chromium
npm exec -- playwright test --config=acceptance/playwright.config.cjs
```

## 提交前

公开仓库只使用合成数据。真实订单、回单、截图和备份留在公司私密环境。Git 默认忽略应用导出的文件名。

运行 `python3 .githooks/pre-commit` 检查暂存的账本、备份、凭据和 Markdown 相对链接。CI 同时扫描跟踪文件，无法撤回已经推送的内容。若当前克隆没有自定义钩子，可运行 `git config --local core.hooksPath .githooks` 随提交自动检查。

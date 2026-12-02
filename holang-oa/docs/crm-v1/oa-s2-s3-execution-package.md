# HOLANG OA：S2 + S3 执行包

状态：S1 本地构建与定向回归通过；OA-DB-004 的空库、配置及待办 SQL、三项配置服务、同域离职移交流程已实测。候选锁定及上线门禁仍待验收。

## S1 已验证与待补

- 已核实获批的 11 份文件在本地提交 `87e2ab5`，未推送。S1 新改动未包含在该提交中，不把旧提交当成最终候选。
- 后端 TypeScript 构建及前端 TypeScript/Vite 构建通过，产物分别在 `outputs/s1-backend-build`、`outputs/s1-frontend-build`；前端有旧浏览器数据和包体提示。未装依赖。
- 现有隔离运行器回归含客户/商机 16/16（`export-handoff-suite-nyytuk`）、订单/业绩 17/17（`export-handoff-suite-OG9mtm`）、直属关系 4/4（`export-handoff-suite-rYntNg`）和排行 11/11（`quote-units-Wt6adU`）。证据位于 `outputs/crm-login-flow-WKjYxQ/`，不是全量回归。
- 两个 seed 入口在生产环境即使显式开启本地许可也会非零退出；未建数据库客户端、未执行种子。历史部署脚本只做停用方案：不调用 `deploy/` 下的临时诊断、备份、部署或自托管安装脚本；按用途和引用建立清单，含敏感类别的脚本先按 OA-SEC-007 管理。替换/隔离/删除或历史重写另行批准，本轮不移动任何文件。
- OA-DB-004：独立 PostgreSQL DDL 在 `backend/sql/setup_config_tables.postgresql.sql`；隔离检查在同目录 `config_tables.postgresql.smoke.psql`。现有 SQLite SQL、schema 和源库不动。隔离实例实测结果见下一节。

## 一期 SQLite 备份恢复验收（2026-12-02）

一期按 SQLite 备份恢复验收，PostgreSQL 目标库验收移至二期。 下列 PostgreSQL 实验只作二期证据，不用它阻断一期，也不把它算作 SQLite 通过。

- 本机复跑：从 OA 根运行 `node backend/scripts/sqlite-backup-restore-drill.cjs`（Node 24、已装的 Prisma CLI）。不接受数据库路径，从当前提交的 SQLite 模型新建夹具；备份时源库保持打开并有 WAL 内容。两次由进程内计时器触发，未注册系统任务。
- 本轮证据：`outputs/sqlite-restore-drill-iOuG9t/evidence.json`；两个独立恢复点、37 张表行数、完整性、外键、币种/编码/字段配置均核对。第一点只有内销 CNY（含税 113、未税 100），第二点新增外销 EUR（未税 200）；按订单与客户关联，不跨币种合计。备份和恢复文件 SHA-256 相同；不匹配时拒绝产生恢复文件。
- S3 才做：在明确的预发布实例由系统调度触发在线备份，记录实际触发/完成时间、失败告警、恢复点及耗时；用独立路径恢复且先核验摘要，再由候选后端回读并对账。禁止直接复制打开中的主库文件或覆盖原库。恢复后若少单、跨期串单、金额或摘要不符，停止切换，保留原连接和原数据。未验证备份点之后的写入前，不承诺零丢数。

**候选后端回读（本机，2026-12-02）**：候选后端已只读核对两个 SQLite 恢复点，摘要未变。 两个独立进程各自加载 `outputs/s1-e6bb978-backend/config/database.js`，经实际 Prisma 客户端核对连接的文件、只读标志及客户/订单/订单行关联。第一点仅内销 CNY 113/100（含税/未税）；第二点保留该单并有外销 EUR 200 未税。三个配置表的合成数据也经后端原生 SQL 回读。两次回读前、后的 SHA-256 分别与同一恢复点的 evidence.json 相符。没有启动 HTTP 服务，不能代替 S3 真机业务烟雾。

## OA-DB-004 PostgreSQL 隔离验证（二期）

2026-12-02 运行包验证：默认源码 schema 的 provider 仍是 SQLite，`/health` 只反映进程存活。隔离构建在 `backend/outputs/pg-runtime-probe-TnQxpd` 中由相同业务模型派生 PostgreSQL schema，把 Prisma 客户端生成到独立包根的 `node_modules/@prisma/client`，将后端编译到同包 `dist`。已断言标准模块解析落在该包内；不替换工作区客户端，不注入模拟客户端。用实际编译的 `dist/config/database.js` 从本机恢复库只读事务核对数据库、地址、端口、数据目录，并经订单关联查回合成客户 fixture、TEST-001 和未税 123.45；实例正常关闭。目标系统须按其操作系统生成匹配引擎，并对实际候选运行同等数据库检查；不可直接发布 Windows 隔离产物，不以 HTTP 200 放行。

2026-12-02 客户订单外键回归（仅本机）：在已核实的回环临时实例上，选择独立空库，从 OA 根目录运行 `psql -X -h 127.0.0.1 -p <隔离端口> -U <测试身份> -d oa_db004_test_<runid> -f backend/sql/customer_order_baseline.smoke.psql`。缺少外键与未验证外键必须报指定错误；验证外键后同一检查必须通过。两次预期错误不代表整轮失败，以最终 PASS 标记及零退出码为准。同库复跑两轮，均回滚且无夹具表残留；非空库在建表前拒测。

2026-12-01 完整服务复跑：PostgreSQL 16.16 仅监听本机；空库、原生 SQL 及三个配置服务全部通过。真实同域离职移交服务已核对客户和商机改归属、跟进、停用员工、审计、管理员专属待办与关闭留痕。测试注入独立客户端，同时覆盖自行创建客户端和共享客户端的服务；只用新建空库的模拟数据，实例正常关闭。此次不是目标库恢复演练。

2026-12-01 本机复验：EDB PostgreSQL 16.16 Windows 便携包 SHA-256 `add1de261b150e6923266abee293f05050795e73f5356158aee4221a2170c073` 与发布方一致。独立实例只监听 `127.0.0.1`；空库基线、补充 DDL、配置三表幂等检查、离职待办原生插入及标记完成均通过，测试 schema 回滚后无残留。真实币种、编码规则、字段配置服务读写回查通过，合成记录回滚后无残留。临时实例已正常关闭，未接触 SQLite 源库或腾讯云。首次初始化遇 Windows 中文路径编码问题，便携二进制及数据目录均改用 F 盘 ASCII 路径后通过；没有改变项目路径。

离线基线生成已通过：`node.exe backend/scripts/postgresql-offline-baseline.cjs` 使用当前 SQLite Prisma 模型的独立副本，生成 `outputs/oa-db004-offline-K1RbQ0/baseline.sql`（SHA-256 `6A32B1EF9390950CC504B71BD3A3ABD3DB52AC764CD8E98442D8384CA1E9C08C`）。验证了汇报关系表由主基线创建，配置三表由补充 DDL 创建，两者不重复。未连接数据库，不替代下列实测。

1. 在空白回环测试实例上建专用库，名称为 `oa_db004_test_<runid>`。从锁定版本的 Prisma schema 派生 PostgreSQL 基线，不改 SQLite 源文件，不重放混合方言迁移。
2. 在专用库的 public schema 安装空库基线后，用本机测试身份执行 `psql -X -h 127.0.0.1 -d oa_db004_test_<runid> -f backend/sql/config_tables.postgresql.smoke.psql`。脚本验证三表、SQL 参数读写约定、初始化不覆盖，并用基线 `public.todos` 的表结构验证离职待办原生插入、管理员范围与完成字段。全程使用独立 schema，最后回滚并确认 schema 不残留。不允许指向远端库。
3. 用同一隔离目标验证实际 Prisma 客户端与原生 SQL 服务，包括币种、编号、字段配置、待办和离职交接。记录成功断言、版本和非敏感失败摘要；只有全通过才能关闭兼容门禁。脚本单位探测不能替代服务集成。

三项真实配置服务入口已备：`node.exe backend/scripts/postgresql-offline-baseline.cjs --generate-client` 已离线成功生成独立 PostgreSQL 客户端于 `backend/outputs/oa-db004-offline-zRrzeo`；不覆盖应用客户端。隔离库安装基线和补充 DDL 后，在测试进程设置 `NODE_ENV=test` 并受控注入 `OA_DB004_TEST_URL`，执行 `node.exe backend/node_modules/tsx/dist/cli.mjs backend/scripts/postgresql-config-services-smoke.cjs backend/outputs/oa-db004-offline-zRrzeo`。非回环地址被拒绝（已负测）；写入前检查真实数据库名和回环服务器地址，成功时强制回滚并核对无残留。三项配置服务、待办 SQL 和同域离职移交均已实测。

## S2：固定候选与预发布安全治理

S1 拟审范围（未暂存、非最终候选）：以 `87e2ab5751c69a67dbba14f481834f05f0554a15` 为基线，只审以下七份技术文件和三份记录（OA 接力、发布清单、本执行包）。两个 seed 在非生产且未显式授权时也已验证拒绝运行。

| 技术文件 | 本地 Git 对象指纹 |
|---|---|
| `backend/demo-seed.js` | `421dacf0f26e97e0a3ec95767836a503c667e5ae` |
| `backend/prisma/seed.ts` | `f8f83be53515a381404432fb1158f2ae1d611e5b` |
| `backend/scripts/postgresql-config-services-smoke.cjs` | `856c83235930394cfc04941fd5767d0cd644f8c0` |
| `backend/scripts/postgresql-offboarding-smoke.cjs` | `c41f8d750bcab21adb8a7e58739008f5b215c866` |
| `backend/scripts/postgresql-offline-baseline.cjs` | `0fb06c27252359e12377b504423508aa1a995c1a` |
| `backend/sql/config_tables.postgresql.smoke.psql` | `f6a420bddaadb350ce0204f20a1aa30a26b38e84` |
| `backend/sql/setup_config_tables.postgresql.sql` | `f9c098ec6fb9d5a40e7b965a26202fbac007c9cb` |

保留并排除工作区中并行修改的 `backend/package.json`、`packages/oa/package.json` 和既有敏感治理文档；两处 `outputs/` 及同级项目均不得暂存。正式候选需在批准提交后重新核对实际树、锁文件、构建与测试结果；以上指纹不证明当前工作区构建等同于候选。

2026-12-01 放行前复核：七份技术文件指纹 7/7 一致，暂存区为空。工作区核心回归 48/48，证据目录为 `outputs/crm-login-flow-WKjYxQ/` 下的 `export-handoff-suite-0MiGOq`（16/16）、`export-handoff-suite-y38FRP`（17/17）、`export-handoff-suite-ub4GhC`（4/4）和 `quote-units-7On09B`（11/11）。等批准后先只提交上述 10 份并复核实际提交树，再用该提交的构建与回归证据锁定 SHA。若文件范围、验证结果或目标实例任一不符，停止，不推送、不轮换。

- 放行前：明确目标腾讯云实例与身份，由刘总审批、OA 主线与运维执行，20:00 后安排窗口；当前 OA 子目录未找到引用的采购恢复原单，不能据历史路径推定实例。锁定候选文件、构建/测试结果、候选 SHA，并审核差异，排除既有敏感治理改动及 `outputs/`。
- 获批后：只推核对过的候选到 `origin/system-build`；凭据由指定运维通过受控渠道轮换，逐服务核对新凭据可用和已暴露旧值失效，处理默认管理员。检查仓库与日志脱敏，只记类别、责任人、时间和结果。
- 停止与恢复：新值验证失败或旧值仍可用立即停。用受控的新凭据恢复服务或回到兼容的应用版本，不重新启用已暴露值，不强推。

## S3：腾讯云预发布演练

候选复验对照（S1 本地产物，不是签名或固定 SHA 证明）：两份锁文件 SHA-256 分别为后端 `6FF0C875557D8286EB0C84FEF3BFA37394FF9DB017F856AC2A1CB1BA7DCB9901`、前端 `62A2C20BE9B6862A77A6CDBE3EC9F18C2D563B598033C43B5EFAE7FEC8E0BC10`。后端入口语法通过，SHA-256 `C467625F632B285F70F0DE0674DF501E4898675C1818CDF44DF97D7F099D0A6C`；前端入口 SHA-256 `7FD84C58C70DEBD3C84D4217EBFC1DA93769414E92DF6B135E2CDEA1CF881235`，两份入口引用资源均存在：

+- `assets/index-BTZgoT8-.js`：`78B223BB74DD634028ADEF597ECEB460F941C64E3A8104D06BEF86E67777B076`
- `assets/index-BP8z5NhP.css`：`9B561914275E9607C806CE400D2FACAA94C6FFC962B60F455472AF2F975B78E4`

实际发布以固定 SHA 复建后的完整产物摘要为准；不因入口一致就省略全包核对或启动验证。

- 获批后仅在指定预发布环境，用 OA-REL-010 的 PM2/TAT 参数按固定 SHA 部署。记录稳定版本与构建摘要，确认端口、入口和日志目录，不用 Docker/Compose。
- 演练顺序：发布 → 健康检查 → 告警及轮转 → 应用回滚 → 从备份恢复到独立目标 → 再健康检查。备份先记 SHA-256，恢复后核对关键表记录数、代表性业务数据、备份时点及差异；未验证前不覆盖现有库。
- 失败时中止并保留脱敏证据：把应用切回上一已验版本；恢复目标保留隔离，验证通过前不切换数据连接，不对生产补写。验证后给业务交付预发布网址与测试账号的受控发放方式，核对登录、PI/CI/PL 打印、团队可见范围及首次确认未税原币业绩。

## 切换与回滚计时卡（草案，非放行单）

由运维在 S3 获批的预发布实例按实测规模计时，OA 主线留存脱敏证据；正式环境由刘总另行放行。以下时间是预算，不是已经达到的指标。演练前须有候选及上一稳定版、可验证的只读恢复路径、已验证的停写手段、审批人和执行人。任一缺失，不开切换窗口。

| 窗口 | 运维动作与继续条件 |
|---|---|
| 切换 0–3 分钟 | 暂停入口及后台写入方、排空在途事务，核对最后一笔已提交订单、确认时间、记录数及按原币分别计算的未税汇总。无法证明停写，立即中止。 |
| 3–7 分钟 | 在停写边界生成一致性 SQLite 备份、记 SHA-256 及截止时间；恢复到独立路径，校验完整性、外键和业务锚点。原库不覆盖，旧版本、旧库保持可回退。 |
| 7–12 分钟 | 用 PM2/TAT 启动候选并保持业务写入关闭；验证 SHA、实际连接库、健康端点和候选后端业务回读；核对日志及告警。任何失败直接进入回滚。 |
| 12–15 分钟 | 比对边界记录、分币未税金额和上游等待/重试项，无丢单、无重复，且业务签收有效才开放写入。预计超过预算则停止推进，记录实际用时。 |
| 回滚 0–2 分钟 | 从决定回滚时起独立计时，保持或重新建立写入闸门。确认从备份截止点到当前有无新增或变更。若已有写入，禁止直接倒退数据库；优先验证旧应用兼容当前库，不兼容则保持停写并对账。 |
| 2–5 分钟 | 仅在确认边界后无遗漏时，切回已验证的旧应用和保全的数据；读回健康、连接目标、末笔订单及分币汇总，再恢复服务。超过 5 分钟、锚点不符或增量未核清，一律保持保护状态并通知负责人，不宣称回滚成功。 |

S1 实测齐备并锁定候选后，建议第 1 次批准口令：**批准 S2：推送已核验的 OA 候选 SHA，并仅在已确认的腾讯云预发布环境执行安全轮换及旧值失效验证。** 这不是 S3 部署或生产切换许可。


## 2026-12-02 路线 A 变更：本机独立目录内网试运行（替代腾讯云采购）

- **已拍板口径**：暂不采购腾讯云服务器；以当前本机（Windows + Node v24.21.0）作为 `HOLANG All In One v3.0（一期销售 CRM）` 公司内网试运行服务器。PostgreSQL 迁库与公网企微扫码留作二期上云。
- **独立运行目录**：`F:\HOLANG_OA_RUNTIME\`（包含 `data/holang-crm.db`、`backups/`、`logs/`、`.env`、`FIRST_LOGIN_HANDOFF.txt`、`start-oa.cmd`、`run-backup.cmd`），与仓库历史 `.db` 完全物理隔离。
- **运维脚本（`backend/scripts/`）**：
  - `local-runtime-init.cjs`：生成强随机 `JWT_SECRET` / `EMAIL_CRED_ENCRYPTION_KEY`、初始化全新空 SQLite 库与 `setup_config_tables.sql`、创建首次强制改密管理员并写入本地交接文件（不在 stdout 打印明文）。
  - `local-runtime-backup.cjs`：使用 Node 原生 `node:sqlite` `backup()` 执行在线热备并生成 `.sha256`，支持 `--verify-restore` 核验完整性与外键。
  - `local-runtime-start.cjs`：加载独立目录 `.env` 启动 `backend/dist/index.js`（端口 `3001`，同时托管前端 `packages/oa/dist`）。

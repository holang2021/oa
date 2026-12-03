# HOLANG OA 接力单

- 目标：HOLANG All In One v3.0（一期销售 CRM）本机内网试运行上线（不买云主机、不迁 PG）。
- 业务：U1–U6 隔离签收通过；销售与奖金按订单首次确认未税原币；外销主管看本人及直属下属并负责首次确认。
- 收尾：隐藏 `sales_manager`/`finance` 5 个 `comingSoon` 空壳菜单；前后端 `package.json` 统一 `3.0.0`。
- 本机运行：独立目录 `F:\HOLANG_OA_RUNTIME\`，全新空 SQLite 库 + 配置表 + 强随机 `.env` + 首次强制改密管理员。
- 脚本：`backend/scripts/local-runtime-{init,backup,start}.cjs`（在线热备 + SHA-256 + 恢复校验）。
- 入口：本机 `http://127.0.0.1:3001`，公司局域网 `http://192.168.3.157:3001`；不覆盖仓库历史 `.db`。
- 边界：不触碰真实企微、仓库历史 `.db`、同级系统或 `outputs/`；禁用 Compose；PostgreSQL 与公网企微留二期。
- 最后更新：2026-12-03；启动修复已合并，Windows 本机/局域网验收待完成。

## 2026-12-03 接续点：直接完成本机启动验收

- 启动修复 [PR #2](https://github.com/holang2021/oa/pull/2) 已合入 `system-build`，合并提交 `f1fe35ddf5528088dd43e81ebfdf87b285f2730b`。未配置企微时可启动普通账号登录；缺配置的企微入口返回 503。
- 已完成：Node 24.22.3 下后端编译通过；独立临时 SQLite 的真实入口/HTTP 回归 6 组、配置矩阵 7 个全部通过。相同测试在原始基线准确复现启动失败。
- 合并后的仓库既有自动检查 [run #6](https://github.com/holang2021/oa/actions/runs/47020778884) 成功；这是临时 PostgreSQL schema 检查，不表示已迁移本机数据库。
- 尚未完成：真实 Windows 工作区更新、3001 服务启动、前端资源与公司另一客户端访问验证。云端执行会话没有接上用户 Windows 执行端，不能以隔离测试代替这些验收。

### 本地执行顺序

1. 在 `SYSTEM_BUILD_WORKSPACE.md` 指定的唯一工作区核实 Git 根目录、分支、HEAD 和本地修改；安全获取合并结果，保留用户未提交工作，禁止强制清理或覆盖。
2. 使用 Node 24.x。只核实独立运行目录的配置/数据库存在及数据库路径一致，不输出密钥或首次管理员交接文件。已有运行库不重跑初始化；发现缺失或不完整状态先具体定位。
3. 在 `holang-oa/backend` 执行 `npm run build -- --pretty false`。确认 `holang-oa/packages/oa/dist` 对应当前已验前端；无法确认版本或缺资源时，在 `packages/oa` 执行 `npm run build`。
4. 先识别 3001 的现有监听进程；若已运行，确认属于本 OA 后按其控制方式正常重启，不盲杀端口或全部 Node 进程。使用现有 `F:\\HOLANG_OA_RUNTIME\\start-oa.cmd`，无需另启 Vite。
5. 验证本机 `/health`、登录页及其 JS/CSS、普通账号/首次改密入口；核实当天实际局域网 IP，再由公司另一客户端验证访问。历史地址 `192.168.3.157` 不等于已验证的当前地址。
6. 数据库路径确认后，用既有 `local-runtime-backup.cjs --verify-restore` 做一次备份与独立临时恢复校验，记录结果；不覆盖运行库。完成后把实际版本、地址和验收结果写回本接力单。

本轮不重做 U1–U6，不迁 PostgreSQL，不运行 Compose，不接真实企微，也不顺手执行数据库迁移或 seed。

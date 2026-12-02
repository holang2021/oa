# HOLANG OA 接力单

- 目标：HOLANG All In One v3.0（一期销售 CRM）本机内网试运行上线（不买云主机、不迁 PG）。
- 业务：U1–U6 隔离签收通过；销售与奖金按订单首次确认未税原币；外销主管看本人及直属下属并负责首次确认。
- 收尾：隐藏 `sales_manager`/`finance` 5 个 `comingSoon` 空壳菜单；前后端 `package.json` 统一 `3.0.0`。
- 本机运行：独立目录 `F:\HOLANG_OA_RUNTIME\`，全新空 SQLite 库 + 配置表 + 强随机 `.env` + 首次强制改密管理员。
- 脚本：`backend/scripts/local-runtime-{init,backup,start}.cjs`（在线热备 + SHA-256 + 恢复校验）。
- 入口：本机 `http://127.0.0.1:3001`，公司局域网 `http://192.168.3.157:3001`；不覆盖仓库历史 `.db`。
- 边界：不触碰真实企微、仓库历史 `.db`、同级系统或 `outputs/`；禁用 Compose；PostgreSQL 与公网企微留二期。
- 最后更新：2026-12-02；Antigravity 执行落盘。

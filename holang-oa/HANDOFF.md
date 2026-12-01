# HOLANG OA 接力单

- 目标：CRM 完成隔离业务签收后，按受控门禁进入预发布；当前不等于上线。
- 已拍板：销售、奖金与业绩均按订单首次确认时的未税原币；外销主管可看本人及直属下属记录并负责首次确认。
- 当前：`OA-CRM-002` 本地验收通过；订单确认 12/12、业绩排行 11/11 隔离回归通过；`OA-CRM-002-UAT-001` 签收单已准备，等待管理员、外销主管、销售在隔离环境回填 U1–U6。
- 发布：`OA-REL-010` 被配置漂移阻断；当前 Docker/Compose 不可作为发布路径。
- Git：`system-build@7764c37` 与远端提交一致；85 个 OA 源码/文档候选路径已通过前后端 TypeScript 检查，仍未暂存，禁止擅自提交或推送。
- Git 范围：仓库根是上级“系统建设”；后续仅可按 `holang-oa/` 路径审查，绝不可全仓暂存同级 `design-system/`、`prototypes/` 或 `outputs/`。
- Git 审查：G1 确认业绩、G2 外销建单、G3 汇报关系组已通过定向回归；G4–G5 依 `docs/crm-v1/oa-git-012-change-review-manifest-2026-12-01.md` 逐组复核。
- 下一步：收取并核对 U1–U6 签收；批准前可继续只读核查与文档准备。
- 禁止：不读取真实企微、不迁现有库、不启动 Compose、不改凭据/权限/生产配置、不部署、不提交或推送。
- 证据：`docs/crm-v1/crm-regression-checklist-oa-crm-002-2026-10-26.md`、`docs/crm-v1/oa-crm-002-isolated-business-acceptance-2026-11-27.md`。
- 最后更新：2026-11-30；主线直接维护。

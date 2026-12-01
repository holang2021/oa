# OA-GIT-012：变更审查与候选提交清单

日期：2026-12-01  
状态：审查中；本文件不是暂存、提交或推送授权。

## 固定边界

- Git 根为上级“系统建设”，本清单只覆盖 `holang-oa/`。
- `outputs/` 的隔离库、截图、Chrome 缓存和可再生成报告不进入候选提交；同级 `design-system/`、`prototypes/` 完全排除。
- 当前远端与 `system-build@7764c37` 一致；所有候选仍未暂存。
- 不把业务 UAT 未完成等同于禁止源码审查；但 UAT、真实企微、现有库迁移、预发布和上线仍是独立门禁。

## 审查分组

| 组 | 目标与主要对象 | 当前证据 | 状态 |
|---|---|---|---|
| G1 | 订单首次确认、未税原币、业绩/奖金基数与排行：`backend/src/services/{confirmed-sales,order-net,order-pi-currency}.ts`、订单/看板/目标控制器、审计仓储、个人业绩组件 | 隔离订单确认 **12/12**、业绩排行 **11/11**，网络阻断且未创建业务数据库 | 已审查；待与其他组一并提交审查 |
| G2 | 外销销售从本人商机建待确认订单：订单接口、外销建单页、PI/商机关联、提交幂等回执 | 2026-12-01 刷新外销交接集成 **17/17**，网络阻断、专用 SQLite | 已审查；待与其他组一并提交审查 |
| G3 | 外销主管直属团队范围：汇报关系迁移、企微来源投影、管理员编辑、团队客户/订单页面 | 管理员编辑 **17/17**、主管入口 **12/12**、主管拆单确认 **29/29**；2026-12-01 源码核对通过（`ADMIN` 鉴权、防环、`wecom/override` 隔离、主管只读拦截） | 已审查；待与其他组一并提交审查 |
| G4 | 客户、伙伴、商机、报价、合同、回款及页面一致性调整 | 原任务中有各自隔离证据；2026-12-01 核对 `customer.routes.ts`/`customer.controller.ts`（`EXTERNAL_LEAD` 只读门禁 + `leadCustomers` 团队范围）及 G4 改动统计通过 | 已审查；待与其他组一并提交审查 |
| G5 | 测试、CRM 任务登记、签收单、发布/敏感值门禁与接力单 | TypeScript 前后端无输出；文档差异检查通过；87 项敏感词扫描无硬编码凭据（`Users.tsx:335` 为长度校验提示） | 已审查；待批准后按白名单暂存 |

## 可暂存路径白名单（共 87 项，仅限 `holang-oa/`）

> 排除项：`outputs/`（23 项）及同级 `../design-system/`、`../prototypes/`、`../HANDOFF.md`。

- **G1（11 项）**：`backend/src/services/{confirmed-sales.service.ts,order-net.ts,order-pi-currency.ts}`、`backend/src/controllers/{order.controller.ts,dashboard.controller.ts,target.controller.ts}`、`backend/src/repositories/audit-log.repository.ts`、`packages/oa/src/components/PersonalMonthlySales.tsx`、`packages/oa/src/services/{dashboardService.ts,orderMoney.ts}`、`packages/oa/src/pages/Dashboard.tsx`
- **G2（8 项）**：`backend/src/routes/order.routes.ts`、`packages/oa/src/pages/export/ExportSalesDraft.tsx`、`packages/oa/src/pages/{OrderDetail.tsx,OrderForm.tsx,Orders.tsx}`、`packages/oa/src/services/{orderService.ts,piService.ts,piMoney.ts}`
- **G3（12 项）**：`backend/prisma/schema.prisma`、`backend/prisma/migrations/20261126_employee_reporting_lines/`、`backend/src/controllers/{reporting-line.controller.ts,wecom.controller.ts}`、`backend/src/services/{reporting-line.service.ts,reporting-scope.ts,lead-crm.service.ts,wecom.service.ts}`、`backend/src/routes/user.routes.ts`、`packages/oa/src/components/ReportingLineEditor.tsx`、`packages/oa/src/pages/export/LeadTeamRecords.tsx`、`packages/oa/src/pages/Users.tsx`
- **G4（36 项）**：`backend/src/controllers/{customer.controller.ts,opportunity.controller.ts,partner.controller.ts,payment.controller.ts,quote.controller.ts}`、`backend/src/repositories/{contract.repository.ts,opportunity.repository.ts,quote.repository.ts}`、`backend/src/routes/customer.routes.ts`、`backend/src/services/{contract.service.ts,opportunity.service.ts,quote.service.ts}`、`packages/oa/src/{App.tsx,i18n/I18nContext.tsx,layouts/MainLayout.tsx,services/rbacStore.ts,types/rbac.ts,services/contractService.ts,services/customerService.ts,services/opportunityService.ts,services/paymentService.ts,services/quoteService.ts,services/customerFinance.ts}`、`packages/oa/src/components/{ContractConfirmation.tsx,ContractDraftEntry.tsx,CustomerContracts.tsx}`、`packages/oa/src/pages/{CustomerDetail.tsx,Customers.tsx,OppPool.tsx,OpportunityForm.tsx,Partners.tsx,PaymentDetail.tsx,PaymentForm.tsx,Payments.tsx,QuotationForm.tsx,Quotations.tsx}`
- **G5（20 项）**：`HANDOFF.md`、`backend/scripts/contract-confirmation-sqlite.test.ts`、`backend/src/__tests__/{batch1a.integration.test.ts,batch1b.integration.test.ts,contract-confirmation.test.ts,contract-source.test.ts,dashboard-ranking.test.ts,lead-reporting.integration.test.ts,opportunity.service.test.ts,pi.service.test.ts,quote-draft-discount.test.ts,rbac.integration.test.ts,reporting-scope.test.ts}`、`docs/crm-v1/{crm-regression-checklist-oa-crm-002-2026-10-26.md,oa-crm-002-isolated-business-acceptance-2026-11-27.md,oa-crm-002-uat-guide-2026-12-01.md,oa-git-012-change-review-manifest-2026-12-01.md,oa-mainline-register-and-recovery-2026-10-25.md,preproduction-release-manifest-oa-rel-010-2026-10-26.md,sensitive-configuration-governance-oa-sec-007-2026-10-26.md}`

## 当前结论与后续门禁

1. G1–G5 已全部完成只读审查与敏感词扫描，形成 87 项可暂存路径白名单；不使用全仓命令。
2. 提交与推送须分别获得明确批准；批准后仍按路径白名单执行，并先回读暂存列表、提交 SHA 与远端 SHA。
3. 即使源码提交完成，`OA-CRM-002-UAT-001` 未签收或 `OA-REL-010` 未解除时，也不得宣称预发布或上线。

## 证据入口

- `docs/crm-v1/crm-regression-checklist-oa-crm-002-2026-10-26.md`
- `docs/crm-v1/oa-crm-002-isolated-business-acceptance-2026-11-27.md`
- `docs/crm-v1/oa-crm-002-uat-guide-2026-12-01.md`
- `outputs/crm-login-flow-WKjYxQ/quote-units-ii5hbD/evidence.json`
- `outputs/crm-login-flow-WKjYxQ/quote-units-vwQAPB/evidence.json`

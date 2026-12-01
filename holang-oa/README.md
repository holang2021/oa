# HOLANG销售内部管理系统

工业制氮/制氧/制氢设备制造商的销售CRM系统。

## 功能模块

- 客户/线索管理
- 销售机会/漏斗管理
- 报价/合同管理
- 库存/产品管理
- 通讯录管理（企微同步）
- 销售目标/业绩看板
- 报表管理
- 代理商报备系统
- 伙伴云数据迁移

## 技术栈

- 前端：Vite + React 18 + TypeScript + MUI v5 + Tailwind CSS
- 后端：Node.js + Express + TypeScript + Prisma ORM
- 本地数据库：当前 Prisma 基线使用 SQLite。隔离验收仅使用独立测试库和模拟数据。
- 预发布：PostgreSQL 路径仍待独立验证，当前没有可直接执行的发布步骤。

## 快速启动

### 历史 Docker Compose 示例（本轮禁用）

> 下方命令仅供识别历史流程，不要执行。现有 Compose 启动会推送数据库结构并写入种子数据，不用于本轮预发布、上线或隔离验收。发布状态见 [OA-REL-010 发布清单](docs/crm-v1/preproduction-release-manifest-oa-rel-010-2026-10-26.md)。

```bash
# 1. 克隆项目
cd holang-sales-crm

# 2. 配置环境变量
cp .env.example .env
# 编辑 .env 填写必要配置

# 3. 启动服务
docker compose up -d

# 4. 访问系统
# 前端：http://localhost
# 后端API：http://localhost:3000
```

登录账号由管理员按批准流程提供；文档不提供默认账号或密码。

### 本地开发

> 仅使用独立本地 SQLite。不要复用正式 OA 数据库、凭据或现有环境文件；本节不是人工签收或迁移指令。

```bash
# 后端
cd backend
npm install
cp ../.env.example .env
npx prisma migrate dev
npm run seed
npm run dev

# 前端（新终端）
cd frontend
npm install
npm run dev
```

## 项目结构

```
holang-sales-crm/
├── backend/          # 后端Express + Prisma
├── frontend/         # 前端React + MUI
├── docker-compose.yml
└── README.md
```

## 环境变量说明

| 变量名 | 说明 | 默认值 |
|--------|------|--------|
| DATABASE_URL | 当前本地基线为 SQLite 文件连接；PostgreSQL 发布配置未验收 | - |
| JWT_SECRET | JWT签名密钥 | - |
| JWT_EXPIRES_IN | JWT过期时间 | 7d |
| PORT | 后端端口 | 3000 |
| WECOM_CORPID | 企微CorpID | - |
| WECOM_CORPSECRET | 企微CorpSecret | - |

## 数据迁移

系统支持从伙伴云导出的Excel/CSV批量导入客户和联系人数据。

访问：系统设置 → 数据迁移

## 许可

内部使用

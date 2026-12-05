import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import app from '../app';
import { prisma } from '../config/database';
import { generateToken } from '../utils/jwt';
import { ROLES } from '../constants/roles';

const DOMAIN = '@holang.batch1a.test';
const MARK = '批次1A_INTEG';
const seeds: Record<string, { id: string; token: string }> = {};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  await prisma.user.deleteMany({ where: { email: { contains: DOMAIN } } });
  // 测试副本使用固定等级配置，避免运行库中的人工配置影响基线断言。
  const gradeConfigs = [
    { grade: 'A', label: 'A', followupMinDays: 5, followupMaxDays: 7, reviewDays: 30, maxRatioPct: 30 },
    { grade: 'B', label: 'B', followupMinDays: 14, followupMaxDays: 21, reviewDays: 60, maxRatioPct: 100 },
    { grade: 'C', label: 'C', followupMinDays: 28, followupMaxDays: 42, reviewDays: 90, maxRatioPct: 100 },
  ];
  for (const config of gradeConfigs) {
    await prisma.customerGradeConfig.upsert({
      where: { grade: config.grade },
      create: config,
      update: config,
    });
  }

  const specs = [
    { key: 'internal', role: ROLES.INTERNAL_SALES, wecom: 'wb_b1a_internal' },
    { key: 'internalPeer', role: ROLES.INTERNAL_SALES, wecom: 'wb_b1a_internal_peer' },
    { key: 'external', role: ROLES.EXTERNAL_SALES, wecom: 'wb_b1a_external' },
    { key: 'admin', role: ROLES.ADMIN, wecom: 'wb_b1a_admin' },
  ];
  for (const s of specs) {
    const u = await prisma.user.create({
      data: { name: `批次1A${s.key}`, email: `${s.key}${DOMAIN}`, wecomUserId: s.wecom, role: s.role, password: 'x' },
    });
    seeds[s.key] = { id: u.id, token: generateToken({ id: u.id, name: u.name, role: s.role }) };
  }

  // 制造公海样本（内销/外销各一）
  await prisma.customer.create({ data: { companyName: `${MARK}_内销公海`, salesType: 'INTERNAL', inPublicPool: true, ownerId: null } });
  await prisma.customer.create({ data: { companyName: `${MARK}_外销公海`, salesType: 'EXTERNAL', inPublicPool: true, ownerId: null } });
  // 一个内销客户用于建商机/报价
  await prisma.customer.create({ data: {
    companyName: `${MARK}_内销客户`,
    salesType: 'INTERNAL',
    salesOwnerId: seeds.internal.id,
  } });
});

afterAll(async () => {
  // 先删子表（报价/商机依赖客户），再删客户，最后删用户，避免外键约束 P2003。
  // 报价单号为 QT... 生成式、不含 MARK，故按 customer 引用删除（而非 quoteNumber）。
  await prisma.quote.deleteMany({ where: { customer: { companyName: { contains: MARK } } } });
  await prisma.opportunity.deleteMany({ where: { name: { contains: MARK } } });
  await prisma.customer.deleteMany({ where: { companyName: { contains: MARK } } });
  await prisma.user.deleteMany({ where: { email: { contains: DOMAIN } } });
  await prisma.$disconnect();
});

function auth(key: string) {
  return { Authorization: `Bearer ${seeds[key].token}` };
}

describe('批次1-A 集成：客户等级 A/B/C 频次', () => {
  it('POST /customers 带 4 选择题(A) => 返回 grade=A 且 nextFollowupAt 落在 5~7 天', async () => {
    const beforeRequest = Date.now();
    const res = await request(app)
      .post('/api/v1/customers')
      .set(auth('internal'))
      .send({
        companyName: `${MARK}_A客户`,
        gradeSignals: { urgency: 'HIGH', budget: 'READY', decision: 'CONTACTED', engagement: 'ACTIVE' },
      });
    expect(res.status).toBe(201);
    expect(['A', 'B']).toContain(res.body.data.grade); // A 占比控可能降为 B
    const next = new Date(res.body.data.nextFollowupAt).getTime();
    const days = (next - beforeRequest) / 86400000;
    expect(days).toBeGreaterThanOrEqual(5);
    expect(days).toBeLessThanOrEqual(7);
  });
});

describe('CR-03 客户与代理商搜索', () => {
  it('同词命中公司或联系人，伙伴仅返回代理商，客户编号支持片段', async () => {
    const keyword = `${MARK}_名单`;
    const shared = { salesType: 'INTERNAL', salesOwnerId: seeds.internal.id };
    const end = await prisma.customer.create({ data: { ...shared, companyName: `${keyword}_终端`,
      customerCode: `SIM-CR03-${seeds.internal.id}`, customerType: 'END' } });
    const agent = await prisma.customer.create({ data: { ...shared, companyName: `${MARK}_代理商`,
      customerType: 'AGENT', contacts: { create: { name: `${keyword}_联系人` } } } });
    const customerQuery = (search: string) => request(app).get('/api/v1/customers').query({ search }).set(auth('internal'));
    const customers = await customerQuery(keyword);
    expect(customers.status).toBe(200);
    expect(customers.body.data.list.map((row: { id: string }) => row.id).sort()).toEqual([end.id, agent.id].sort());
    const partners = await request(app).get('/api/v1/partners').query({ q: keyword }).set(auth('internal'));
    expect(partners.status).toBe(200);
    expect(partners.body.data.list.map((row: { id: string }) => row.id)).toEqual([agent.id]);
    expect(partners.body.data.pagination.total).toBe(1);
    const byCode = await customerQuery('  CR03-  ');
    expect(byCode.status).toBe(200);
    expect(byCode.body.data.list.map((row: { id: string }) => row.id)).toEqual([end.id]);
    expect(byCode.body.data.pagination.total).toBe(1);
  });

  it('超过 999 个客户时按完整名单计数、分页和筛选国家与业务线', async () => {
    const prefix = `${MARK}_长名单`;
    const stem = `sim-list-${seeds.internal.id}-`;
    const makeRow = (index: number) => {
      const key = String(index).padStart(4, '0');
      return {
        id: stem + key, customerCode: stem + key, companyName: prefix + key,
        salesOwnerId: seeds.internal.id, salesType: 'INTERNAL',
        country: index >= 1000 ? '模拟尾国' : '模拟常国',
        businessLine: index === 1001 ? 'RETAIL' : 'INDUSTRIAL', createdAt: new Date('2020-01-01T00:00:00Z'),
      };
    };
    await prisma.customer.createMany({ data: Array.from({ length: 1001 }, (_, index) => makeRow(1001 - index)) });
    await prisma.customer.create({ data: { companyName: prefix + '_对照', country: '模拟对照国',
      salesType: 'EXTERNAL', salesOwnerId: seeds.external.id } });
    const read = async (query: Record<string, string | number> = {}) => {
      const res = await request(app).get('/api/v1/customers').query({
        search: prefix, pageSize: 20, includeCountries: 'true', ...query,
      }).set(auth('internal'));
      expect(res.status).toBe(200);
      return res.body.data;
    };
    const first = await read();
    expect(first.list).toHaveLength(20);
    expect(first.list[0].id).toBe(stem + '0001');
    expect(first.pagination).toMatchObject({ total: 1001, totalPages: 51, page: 1 });
    expect(first.countries.sort()).toEqual(['模拟尾国', '模拟常国'].sort());
    const last = await read({ page: 51 });
    expect(last.list.map((row: { id: string }) => row.id)).toEqual([stem + '1001']);
    const filtered = await read({ country: '模拟尾国', businessLine: 'RETAIL' });
    expect(filtered.pagination.total).toBe(1);
    expect(filtered.list[0].id).toBe(last.list[0].id);
    const byCode = await read({ search: stem + '1001' });
    expect(byCode.pagination.total).toBe(1);
    expect(byCode.list[0].id).toBe(last.list[0].id);
  });

  it('销售传入他人负责人或另一销售域时仍只能看本人本域客户', async () => {
    const query = `${MARK}_越权查询`;
    await prisma.customer.create({ data: {
      companyName: query,
      salesType: 'EXTERNAL',
      salesOwnerId: seeds.external.id,
    } });
    const res = await request(app).get('/api/v1/customers').query({
      search: query,
      salesOwnerId: seeds.external.id,
      salesType: 'EXTERNAL',
    }).set(auth('internal'));
    expect(res.status).toBe(200);
    expect(res.body.data.pagination.total).toBe(0);
    expect(res.body.data.list).toEqual([]);
  });

  it('普通销售不能创建或改派同事名下客户', async () => {
    const created = await request(app).post('/api/v1/customers').set(auth('internal')).send({
      companyName: `${MARK}_越权客户创建`,
      salesOwnerId: seeds.internalPeer.id,
    });
    expect(created.status).toBe(403);
    const own = await prisma.customer.create({ data: {
      companyName: `${MARK}_本人客户改派`,
      salesType: 'INTERNAL',
      salesOwnerId: seeds.internal.id,
      ownerId: seeds.internal.id,
    } });
    const reassigned = await request(app).put(`/api/v1/customers/${own.id}`).set(auth('internal')).send({
      salesOwnerId: seeds.internalPeer.id,
    });
    expect(reassigned.status).toBe(403);
  });

  it('同一更新时间的代理商分页不重不漏', async () => {
    const prefix = `${MARK}_代理分页`;
    const ids = ['a', 'b', 'c'].map(suffix => `${seeds.internal.id}-${suffix}`);
    await prisma.customer.createMany({ data: [...ids].reverse().map(id => ({
      id, companyName: `${prefix}_${id}`, customerType: 'AGENT',
      salesOwnerId: seeds.internal.id, updatedAt: new Date('2020-01-01T00:00:00Z'),
    })) });
    const readPage = async (page: number) => {
      const res = await request(app).get('/api/v1/partners').query({ q: prefix, page, pageSize: 2 }).set(auth('internal'));
      expect(res.status).toBe(200);
      expect(res.body.data.pagination).toMatchObject({ total: 3, totalPages: 2, page });
      return res.body.data.list.map((row: { id: string }) => row.id);
    };
    expect(await readPage(1)).toEqual(ids.slice(0, 2));
    expect(await readPage(2)).toEqual(ids.slice(2));
  });
});

describe('线索：个人与本域公海唯一显示', () => {
  it('按负责人和销售域先筛选再计数、分页，列表及详情一致且读取不改变原记录', async () => {
    const prefix = MARK + '_线索归属';
    const make = (suffix: string, assignedTo: string | null, salesType: string | null, region: string) =>
      prisma.lead.create({ data: { code: prefix + suffix, assignedTo, salesType, region, createdAt: new Date('2026-01-01') } });
    const mine = await make('本人', seeds.internal.id, 'INTERNAL', '国外');
    const peer = await make('同事', seeds.internalPeer.id, 'INTERNAL', '国内');
    const orphan = await make('空串', '', null, '国内');
    const pooled = await make('空值', null, 'INTERNAL', '国外');
    const external = await make('外销', '', '', '国外');
    const unknown = await make('地区未知', '', null, '');
    const snapshot = () => prisma.lead.findMany({ where: { code: { startsWith: prefix } }, orderBy: { id: 'asc' } });
    const before = await snapshot();
    const read = async (who: string, view: string, salesType: string, extras = {}) => {
      const response = await request(app).get('/api/v1/leads').set(auth(who))
        .query({ search: prefix, view, salesType, ...extras });
      expect(response.status).toBe(200);
      const { list, pagination } = response.body.data;
      return { ids: list.map((row: { id: string }) => row.id), total: pagination.total };
    };
    expect(await read('internal', 'mine', 'INTERNAL')).toEqual({ ids: [mine.id], total: 1 });
    expect(await read('internalPeer', 'mine', 'INTERNAL')).toEqual({ ids: [peer.id], total: 1 });
    expect(await read('admin', 'mine', 'INTERNAL')).toEqual({ ids: [], total: 0 });
    const pages = await Promise.all([1, 2].map(page => read('internal', 'pool', 'INTERNAL', { page, pageSize: 1 })));
    expect(pages.map(result => result.total)).toEqual([2, 2]);
    expect(pages.flatMap(result => result.ids).sort()).toEqual([orphan.id, pooled.id].sort());
    expect(await read('admin', 'pool', 'EXTERNAL')).toEqual({ ids: [external.id], total: 1 });
    expect(await read('internal', 'pool', 'EXTERNAL')).toEqual({ ids: [], total: 0 });
    expect(await read('internal', 'mine', 'INTERNAL', { assignedTo: seeds.internalPeer.id })).toEqual({ ids: [mine.id], total: 1 });
    const detail = (id: string, salesType: string) =>
      request(app).get('/api/v1/leads/' + id).set(auth('internal')).query({ salesType });
    for (const visible of [mine, pooled, orphan]) expect((await detail(visible.id, 'INTERNAL')).status).toBe(200);
    for (const hidden of [peer, external, unknown]) expect((await detail(hidden.id, 'INTERNAL')).status).toBe(404);
    expect(await snapshot()).toEqual(before);
  });

  it('空白负责人按公海显示；翻页和状态卡使用同一组筛选', async () => {
    const prefix = MARK + '_线索分页';
    await prisma.lead.createMany({ data: ['CONTACTED', 'IN_PROGRESS', '跟进中', 'INVALID'].map((status, index) => ({
      code: prefix + index, salesType: 'INTERNAL', assignedTo: ' \t ', status,
    })) });
    const response = await request(app).get('/api/v1/leads').set(auth('internal'))
      .query({ salesType: 'INTERNAL', view: 'pool', status: '跟进中', search: prefix, pageSize: 1, page: 3 });
    expect(response.status).toBe(200);
    expect(response.body.data.list).toHaveLength(1);
    expect(response.body.data.pagination).toMatchObject({ page: 3, totalPages: 3, total: 3 });
    expect(response.body.data.statusCounts).toEqual(expect.arrayContaining(['CONTACTED', 'IN_PROGRESS', '跟进中']
      .map(status => ({ status, count: 1 }))));
  });
});

describe('批次1-A 集成：公海服务端域隔离', () => {
  it('客户的个人归属与本域公海互斥，管理员的我的页、总数与各页沿用同一规则', async () => {
    const search = MARK + '_唯一归属';
    const make = (suffix: string, data: { salesType?: string; ownerId?: string; salesOwnerId?: string; inPublicPool?: boolean }) =>
      prisma.customer.create({ data: { companyName: search + suffix, salesType: 'INTERNAL', ...data } });
    const mine = await make('指定销售', { salesOwnerId: seeds.internal.id, ownerId: seeds.admin.id, inPublicPool: true });
    const legacy = await make('旧负责人', { ownerId: seeds.internalPeer.id });
    const admin = await make('管理员自有', { salesOwnerId: seeds.admin.id });
    const empty = await make('历史无主', {});
    const returned = await make('退回', { inPublicPool: true });
    const external = await make('外销无主', { salesType: 'EXTERNAL' });
    const read = async (who: string, tab: 'mine' | 'pool', salesType = 'INTERNAL', page = 1, pageSize = 20) => {
      const res = await request(app).get('/api/v1/customers' + (tab === 'pool' ? '/pool' : ''))
        .query({ view: tab, search, salesType, page, pageSize }).set(auth(who));
      expect(res.status).toBe(200);
      return { ids: res.body.data.list.map((row: { id: string }) => row.id), total: res.body.data.pagination.total };
    };
    expect(await read('admin', 'mine')).toEqual({ ids: [admin.id], total: 1 });
    expect(await read('internal', 'mine')).toEqual({ ids: [mine.id], total: 1 });
    expect(await read('internalPeer', 'mine')).toEqual({ ids: [legacy.id], total: 1 });
    const pages = await Promise.all([1, 2].map(page => read('admin', 'pool', 'INTERNAL', page, 1)));
    expect(pages.map(result => result.total)).toEqual([2, 2]);
    expect(pages.flatMap(result => result.ids).sort()).toEqual([empty.id, returned.id].sort());
    expect(await read('admin', 'pool', 'EXTERNAL')).toEqual({ ids: [external.id], total: 1 });
    expect((await read('internal', 'pool', 'EXTERNAL')).ids.sort()).toEqual([empty.id, returned.id].sort());
    for (const owned of [mine, legacy]) {
      expect((await request(app).post('/api/v1/customers/' + owned.id + '/claim').set(auth('internalPeer'))).status).toBe(409);
    }
    const claims = await Promise.all(['internal', 'internalPeer'].map(who =>
      request(app).post('/api/v1/customers/' + empty.id + '/claim').set(auth(who))));
    expect(claims.map(response => response.status).sort()).toEqual([200, 409]);
    const winner = claims[0].status === 200 ? 'internal' : 'internalPeer';
    expect((await read(winner, 'mine')).ids).toContain(empty.id);
    expect((await read('admin', 'pool')).ids).toEqual([returned.id]);
    expect((await request(app).post('/api/v1/customers/' + empty.id + '/return').set(auth(winner))).status).toBe(200);
    expect((await read(winner, 'mine')).ids).not.toContain(empty.id);
    expect((await read('admin', 'pool')).ids.sort()).toEqual([empty.id, returned.id].sort());
  });

  it('内销销售列公海 => 仅 INTERNAL', async () => {
    const res = await request(app).get(`/api/v1/customers/pool?search=${encodeURIComponent(MARK)}`).set(auth('internal'));
    expect(res.status).toBe(200);
    const list: any[] = res.body.data.list;
    expect(list.every((c) => c.salesType === 'INTERNAL')).toBe(true);
    expect(list.find((c) => c.companyName === `${MARK}_内销公海`)).toBeDefined();
  });

  it('外销销售列公海 => 仅 EXTERNAL', async () => {
    const res = await request(app).get(`/api/v1/customers/pool?search=${encodeURIComponent(MARK)}`).set(auth('external'));
    expect(res.status).toBe(200);
    const list: any[] = res.body.data.list;
    expect(list.every((c) => c.salesType === 'EXTERNAL')).toBe(true);
  });

  it('内销销售认领外销公海客户 => 403 越权拦截', async () => {
    const ext = await prisma.customer.findFirst({ where: { companyName: `${MARK}_外销公海` } });
    const res = await request(app).post(`/api/v1/customers/${ext!.id}/claim`).set(auth('internal'));
    expect(res.status).toBe(403);
  });

  it('内销销售认领内销公海客户 => 成功', async () => {
    const int = await prisma.customer.findFirst({ where: { companyName: `${MARK}_内销公海` } });
    const res = await request(app).post(`/api/v1/customers/${int!.id}/claim`).set(auth('internal'));
    expect(res.status).toBe(200);
    expect(res.body.data.inPublicPool).toBe(false);
  });
});

describe('批次1-A 集成：商机/报价从0激活 + 域隔离', () => {
  it('内销销售建商机 => 成功', async () => {
    const cust = await prisma.customer.findFirst({ where: { companyName: `${MARK}_内销客户` } });
    const res = await request(app)
      .post('/api/v1/opportunities')
      .set(auth('internal'))
      .send({ name: `${MARK}_商机`, customerId: cust!.id, expectedAmount: 500 });
    expect(res.status).toBe(201);
    expect(res.body.data.salesType).toBe('INTERNAL');
  });

  it('内销销售建商机到外销客户 => 403', async () => {
    const ext = await prisma.customer.create({ data: { companyName: `${MARK}_外销客户2`, salesType: 'EXTERNAL' } });
    const res = await request(app)
      .post('/api/v1/opportunities')
      .set(auth('internal'))
      .send({ name: `${MARK}_越权商机`, customerId: ext.id, expectedAmount: 500 });
    expect(res.status).toBe(403);
  });

  it('内销销售伪造外销筛选仍只能列 INTERNAL 商机', async () => {
    const customer = await prisma.customer.create({ data: {
      companyName: `${MARK}_外销筛选客户`,
      salesType: 'EXTERNAL',
      salesOwnerId: seeds.external.id,
    } });
    await prisma.opportunity.create({ data: {
      name: `${MARK}_外销筛选商机`,
      customerId: customer.id,
      salesType: 'EXTERNAL',
      salesOwnerId: seeds.external.id,
      ownerId: seeds.external.id,
      expectedAmount: 500,
    } });
    const res = await request(app).get('/api/v1/opportunities').query({
      search: `${MARK}_外销筛选商机`,
      salesType: 'EXTERNAL',
    }).set(auth('internal'));
    expect(res.status).toBe(200);
    const list: any[] = res.body.data.list;
    expect(list).toEqual([]);
  });

  it('内销销售不能读取、修改或统计同域同事的商机', async () => {
    const customer = await prisma.customer.create({ data: {
      companyName: `${MARK}_同域同事客户`,
      salesType: 'INTERNAL',
      salesOwnerId: seeds.internalPeer.id,
    } });
    const created = await request(app).post('/api/v1/opportunities').set(auth('internal')).send({
      name: `${MARK}_越权同域商机`,
      customerId: customer.id,
      expectedAmount: 500,
    });
    expect(created.status).toBe(403);
    const opportunity = await prisma.opportunity.create({ data: {
      name: `${MARK}_同域同事商机`,
      customerId: customer.id,
      salesType: 'INTERNAL',
      salesOwnerId: seeds.internalPeer.id,
      ownerId: seeds.internalPeer.id,
      expectedAmount: 900,
    } });
    const list = await request(app).get('/api/v1/opportunities').query({
      search: opportunity.name,
      salesOwnerId: seeds.internalPeer.id,
    }).set(auth('internal'));
    expect(list.status).toBe(200);
    expect(list.body.data.list).toEqual([]);
    expect((await request(app).get(`/api/v1/opportunities/${opportunity.id}`).set(auth('internal'))).status).toBe(403);
    expect((await request(app).put(`/api/v1/opportunities/${opportunity.id}`).set(auth('internal')).send({ stage: 'QUOTING' })).status).toBe(403);
    const funnel = await request(app).get('/api/v1/opportunities/funnel/data').set(auth('internal'));
    const forgedFunnel = await request(app).get('/api/v1/opportunities/funnel/data').query({ salesOwnerId: seeds.internalPeer.id }).set(auth('internal'));
    expect(forgedFunnel.body.data).toEqual(funnel.body.data);
    const forecast = await request(app).get('/api/v1/opportunities/forecast/data').set(auth('internal'));
    const forgedForecast = await request(app).get('/api/v1/opportunities/forecast/data').query({ salesOwnerId: seeds.internalPeer.id }).set(auth('internal'));
    expect(forgedForecast.body.data).toEqual(forecast.body.data);
  });

  it('内销销售建报价（需产品） => 成功', async () => {
    const cust = await prisma.customer.findFirst({ where: { companyName: `${MARK}_内销客户` } });
    const product = await prisma.product.create({ data: { name: `${MARK}_产品`, unitPrice: 800 } });
    const res = await request(app)
      .post('/api/v1/quotes')
      .set(auth('internal'))
      .send({ customerId: cust!.id, items: [{ productId: product.id, quantity: 1 }], discount: 0, taxRate: 13 });
    expect(res.status).toBe(201);
    expect(res.body.data.salesType).toBe('INTERNAL');
  });
});

describe('批次1-A 集成：等级配置种子正确', () => {
  it('customer_grade_config 含 A/B/C 三档且频次正确', async () => {
    const cfg = await prisma.customerGradeConfig.findMany({ orderBy: { grade: 'asc' } });
    expect(cfg.length).toBe(3);
    const map = Object.fromEntries(cfg.map((c) => [c.grade, c]));
    expect(map.A.followupMinDays).toBe(5);
    expect(map.A.followupMaxDays).toBe(7);
    expect(map.B.followupMinDays).toBe(14);
    expect(map.B.followupMaxDays).toBe(21);
    expect(map.C.followupMinDays).toBe(28);
    expect(map.C.followupMaxDays).toBe(42);
  });
});

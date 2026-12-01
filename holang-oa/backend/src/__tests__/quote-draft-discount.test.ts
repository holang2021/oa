import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQuote, updateQuote } from '../services/quote.service';
import type { ServiceContext } from '../services/types';

const mocks = vi.hoisted(() => ({
  find: vi.fn(), save: vi.fn(), audit: vi.fn(), product: vi.fn(), customer: vi.fn(), number: vi.fn(), create: vi.fn(),
}));
vi.mock('../repositories/quote.repository', () => ({
  findQuoteById: mocks.find, updateQuoteFields: mocks.save, nextQuoteNumber: mocks.number, createQuote: mocks.create,
}));
vi.mock('../repositories/product.repository', () => ({ findProductById: mocks.product }));
vi.mock('../repositories/customer.repository', () => ({ findCustomerById: mocks.customer }));
vi.mock('../repositories/audit-log.repository', () => ({ createAuditLog: mocks.audit }));

const ctx: ServiceContext = { userId: 'seller', role: 'INTERNAL_SALES', scope: 'INTERNAL' };
const first = { id: 'line-1', productId: 'same-product', unitPrice: 1130, quantity: 2, discount: 0, subtotal: 2260 };
const second = { ...first, id: 'line-2', quantity: 1, discount: 50, subtotal: 565 };
const base = { id: 'draft', status: 'DRAFT', salesType: 'INTERNAL', taxRate: 13, discount: 10,
  updatedAt: new Date('2026-01-01T00:00:00Z'), items: [first, second] };

describe('新建目录产品报价时核对单价', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.customer.mockResolvedValue({ id: 'customer', salesType: 'INTERNAL' });
    mocks.number.mockResolvedValue('TEST-DRAFT');
    mocks.create.mockResolvedValue({ id: 'draft', salesType: 'INTERNAL' });
  });

  it.each([
    ['未提交单价', undefined, 1130], ['与目录价一致', 1130, 1130], ['零价匹配', 0, 0],
  ] as const)('%s：仍按目录价保存', async (_label, unitPrice, catalogPrice) => {
    mocks.product.mockResolvedValue({ unitPrice: catalogPrice });
    await createQuote({ customerId: 'customer', items: [{ productId: 'product', quantity: 1, unitPrice }] }, ctx);
    expect(mocks.create).toHaveBeenCalledWith(expect.objectContaining({
      totalAmount: catalogPrice, items: [expect.objectContaining({ unitPrice: catalogPrice, subtotal: catalogPrice })],
    }));
  });

  it.each([undefined, 0, -1, 1.5])('第二行数量 %s 无效，不创建草稿或成功审计', async quantity => {
    mocks.product.mockResolvedValue({ unitPrice: 1130 });
    await expect(createQuote({ customerId: 'customer', items: [
      { productId: 'first', quantity: 1 }, { productId: 'second', quantity },
    ] }, ctx)).rejects.toMatchObject({ statusCode: 400, message: expect.stringContaining('第 2 行数量') });
    expect(mocks.number).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([1017, 0, 1200])('第二行单价 %s 与目录价不同，不创建部分草稿或成功审计', async unitPrice => {
    mocks.product.mockResolvedValue({ unitPrice: 1130 });
    await expect(createQuote({ customerId: 'customer', items: [
      { productId: 'first', quantity: 1, unitPrice: 1130 }, { productId: 'second', quantity: 1, unitPrice },
    ] }, ctx)).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining('第 2 行') });
    expect(mocks.number).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe('原草稿目录行折扣', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.find.mockResolvedValue(base);
    mocks.save.mockResolvedValue(base);
  });

  it('同一产品出现两次，按明细 ID 更新，保留另一行及历史单价', async () => {
    await updateQuote(base.id, { items: [second, { ...first, discount: 12.34 }] }, ctx);
    expect(mocks.save).toHaveBeenCalledWith(base.id, { status: 'DRAFT', updatedAt: base.updatedAt },
      expect.objectContaining({ totalAmount: 2291.51, amountWithoutTax: 2027.88 }),
      [{ id: first.id, discount: 12.34, subtotal: 1981.12 }]);
  });

  it('行优惠可清零，不把零当作缺失', async () => {
    await updateQuote(base.id, { items: [first, { ...second, discount: 0 }] }, ctx);
    expect(mocks.save).toHaveBeenCalledWith(base.id, expect.anything(),
      expect.objectContaining({ totalAmount: 3051, amountWithoutTax: 2700 }),
      [{ id: second.id, discount: 0, subtotal: 1130 }]);
  });

  it.each([
    ['重复行', [first, first]], ['缺行', [second]], ['未知行', [second, { ...first, id: 'unknown' }]],
    ['单价变动', [second, { ...first, unitPrice: 100 }]], ['数量变动', [second, { ...first, quantity: 3 }]],
  ] as const)('%s拒绝整次写入', async (_label, items) => {
    await expect(updateQuote(base.id, { items: [...items] }, ctx)).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.save).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it('非草稿不改价', async () => {
    mocks.find.mockResolvedValue({ ...base, status: 'ACCEPTED' });
    await expect(updateQuote(base.id, { items: [first, second] }, ctx)).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('旧页面不能覆盖新版本', async () => {
    await expect(updateQuote(base.id, { expectedUpdatedAt: '2025-12-01T00:00:00Z', items: [first, second] }, ctx)).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.save).not.toHaveBeenCalled();
  });

  it('写入时版本不再匹配，不记成功审计', async () => {
    mocks.save.mockResolvedValue(null);
    await expect(updateQuote(base.id, { items: [first, second] }, ctx)).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

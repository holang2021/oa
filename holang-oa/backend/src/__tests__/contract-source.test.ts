import { beforeEach, describe, expect, it, vi } from 'vitest';
import { confirmContract, createContract, updateContract } from '../services/contract.service';
import type { ServiceContext } from '../services/types';

const mocks = vi.hoisted(() => ({
  customer: vi.fn(), quote: vi.fn(), number: vi.fn(), existing: vi.fn(), create: vi.fn(), audit: vi.fn(),
  find: vi.fn(), update: vi.fn(), confirm: vi.fn(),
}));
vi.mock('../repositories/customer.repository', () => ({ findCustomerById: mocks.customer }));
vi.mock('../repositories/quote.repository', () => ({ findQuoteById: mocks.quote }));
vi.mock('../repositories/contract.repository', () => ({
  nextContractNumber: mocks.number, findContractByNumber: mocks.existing, createContract: mocks.create,
  findContractById: mocks.find, updateContractFields: mocks.update, confirmContract: mocks.confirm,
}));
vi.mock('../repositories/audit-log.repository', () => ({ createAuditLog: mocks.audit }));

const context: ServiceContext = { userId: 'seller', role: 'INTERNAL_SALES', scope: 'INTERNAL' };
const input = { customerId: 'customer-a', quoteRef: 'source-quote' };
const quote = { id: input.quoteRef, customerId: input.customerId, salesType: 'INTERNAL', status: 'ACCEPTED', totalAmount: 2034 };

describe('内销合同草稿的报价来源', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.customer.mockResolvedValue({ id: input.customerId, salesType: 'INTERNAL' });
    mocks.quote.mockResolvedValue(quote);
    mocks.number.mockResolvedValue('TEST-CONTRACT');
    mocks.existing.mockResolvedValue(null);
    mocks.create.mockImplementation(async data => ({ id: 'draft', ...data }));
  });

  it('同一客户的已接受报价：沿用原报价、客户和默认草稿状态', async () => {
    const draft = await createContract(input, context);
    expect(mocks.quote).toHaveBeenCalledWith(input.quoteRef);
    expect(draft).toMatchObject({ ...input, status: 'DRAFT', signedAt: null, salesType: 'INTERNAL' });
  });

  it('显式草稿与省略状态一致，不产生签署时间', async () => {
    await expect(createContract({ ...input, status: 'DRAFT' }, context))
      .resolves.toMatchObject({ ...input, status: 'DRAFT', signedAt: null });
    expect(mocks.confirm).not.toHaveBeenCalled();
  });

  it.each([{ status: 'CONFIRMED' }, { status: 'ACTIVE' }, { status: 'UNKNOWN' }, { signedAt: '2026-01-01T00:00:00Z' }])(
    '非未签署草稿 %j：整次拒绝，不取号、不记成功审计', async fields => {
      await expect(createContract({ ...input, ...fields }, context)).rejects.toMatchObject({ statusCode: 409 });
      expect(mocks.number).not.toHaveBeenCalled();
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.audit).not.toHaveBeenCalled();
    });

  it.each([
    ['不同客户的已接受报价', 'customer-b', 'ACCEPTED', 400],
    ['已审核但未接受的同客户报价', input.customerId, 'APPROVED', 409],
  ] as const)('%s：不分配合同编号、不创建、不记成功审计', async (_label, customerId, status, statusCode) => {
    mocks.quote.mockResolvedValue({ ...quote, customerId, status });
    await expect(createContract(input, context)).rejects.toMatchObject({ statusCode });
    expect(mocks.number).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

describe('合同普通编辑与正式确认分开', () => {
  const draft = { id: 'draft', salesType: 'INTERNAL', status: 'DRAFT', signedAt: null };
  const signed = { ...draft, status: 'CONFIRMED', signedAt: new Date('2026-01-01T00:00:00Z') };
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.find.mockResolvedValue(draft);
  });

  it.each([
    ['DRAFT', { status: 'CONFIRMED' }], ['DRAFT', { status: 'ACTIVE' }], ['CONFIRMED', { status: 'DRAFT' }],
    ['DRAFT', { signedAt: '2026-01-01T00:00:00Z' }], ['CONFIRMED', { signedAt: null }],
  ] as const)('普通编辑 %s / %j：包括备注在内均不写入', async (initial, fields) => {
    mocks.find.mockResolvedValue(initial === 'DRAFT' ? draft : signed);
    await expect(updateContract(draft.id, { ...fields, notes: '备注' }, context)).rejects.toMatchObject({ statusCode: 409 });
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.audit).not.toHaveBeenCalled();
  });

  it.each([draft, signed])('编辑 $status 备注时不回写原状态，不清除日期', async record => {
    mocks.find.mockResolvedValue(record);
    await updateContract(record.id, { notes: '备注', status: record.status }, context);
    const [id, fields] = mocks.update.mock.calls[0];
    expect(id).toBe(record.id);
    expect(fields.notes).toBe('备注');
    for (const field of ['status', 'signedAt', 'expiresAt']) expect(fields).not.toHaveProperty(field);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(mocks.audit).toHaveBeenCalledWith(expect.objectContaining({ detail: { op: 'update' } }));
  });

  it('仍可单独修改有效期，不写签署日期', async () => {
    const expiry = '2026-12-31T00:00:00Z';
    await updateContract(draft.id, { expiresAt: expiry }, context);
    const [, fields] = mocks.update.mock.calls[0];
    expect(fields.expiresAt).toEqual(new Date(expiry));
    expect(fields).not.toHaveProperty('signedAt');
  });

  it('独立确认只交给仓储一次，已确认再次调用不重复写入', async () => {
    const lead: ServiceContext = { ...context, userId: 'lead', role: 'INTERNAL_LEAD' };
    mocks.confirm.mockResolvedValue(signed);
    await expect(confirmContract(draft.id, lead)).resolves.toEqual(signed);
    mocks.find.mockResolvedValue(signed);
    await expect(confirmContract(draft.id, lead)).resolves.toEqual(signed);
    expect(mocks.confirm).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.confirm).toHaveBeenCalledWith(draft.id, draft.salesType, expect.objectContaining({ userId: lead.userId }));
    expect(mocks.audit).not.toHaveBeenCalled();
  });
});

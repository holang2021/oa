import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockUserFindUnique, mockUserCreate, mockUserUpdate, mockGetDepartments } = vi.hoisted(() => ({
  mockUserFindUnique: vi.fn(),
  mockUserCreate: vi.fn(),
  mockUserUpdate: vi.fn(),
  mockGetDepartments: vi.fn(),
}));

vi.mock('@prisma/client', () => {
  return {
    PrismaClient: vi.fn().mockImplementation(() => ({
      user: {
        findUnique: mockUserFindUnique,
        create: mockUserCreate,
        update: mockUserUpdate,
      },
    })),
  };
});

vi.mock('../services/wecom.service', () => ({
  getDepartments: mockGetDepartments,
}));

import { loginWithWecom } from '../services/wecom-oauth.service';

function mockWecomFetch(detailOverride: Record<string, any> = {}) {
  const fetchMock = vi.fn().mockImplementation(async (url: string) => {
    if (url.includes('/gettoken')) {
      return { json: async () => ({ errcode: 0, access_token: 'mock_token', expires_in: 7200 }) };
    }
    if (url.includes('/user/getuserinfo')) {
      return { json: async () => ({ errcode: 0, UserId: 'wecom_u1' }) };
    }
    if (url.includes('/user/get?')) {
      return {
        json: async () => ({
          errcode: 0,
          userid: 'wecom_u1',
          name: 'Test User',
          department: [10],
          position: '',
          mobile: '',
          email: 'u1@example.com',
          avatar: '',
          telephone: '',
          alias: '',
          status: 1,
          ...detailOverride,
        }),
      };
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
}

describe('wecom-oauth.service loginWithWecom', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.WECOM_CORPID = 'corp_test';
    process.env.WECOM_OAUTH_SECRET = 'secret_test';
    process.env.JWT_SECRET = 'jwt_secret_test';
    mockGetDepartments.mockResolvedValue([
      { id: 10, name: '外销部' },
      { id: 20, name: '未知部门' },
    ]);
  });

  it('assigns EXTERNAL_SALES via RBAC mapping for new external-sales user', async () => {
    mockWecomFetch({ department: [10], position: '' });
    mockUserFindUnique.mockResolvedValue(null);
    mockUserCreate.mockImplementation(async ({ data }: any) => ({ id: 'u-1', ...data }));

    const result = await loginWithWecom('code_1');

    expect(mockUserCreate).toHaveBeenCalledTimes(1);
    const createdData = mockUserCreate.mock.calls[0][0].data;
    expect(createdData.role).toBe('EXTERNAL_SALES');
    expect(createdData.role).not.toBe('SALES');
    expect(createdData.departments).toBe(JSON.stringify(['外销部']));
    expect(result.user.role).toBe('EXTERNAL_SALES');
    expect(result.user.isNew).toBe(true);
    expect(result.token).toBeTruthy();
  });

  it('falls back to INTERNAL_SALES (never SALES) for new user with unknown department', async () => {
    mockWecomFetch({ department: [20], position: '' });
    mockUserFindUnique.mockResolvedValue(null);
    mockUserCreate.mockImplementation(async ({ data }: any) => ({ id: 'u-2', ...data }));

    const result = await loginWithWecom('code_2');

    const createdData = mockUserCreate.mock.calls[0][0].data;
    expect(createdData.role).toBe('INTERNAL_SALES');
    expect(createdData.role).not.toBe('SALES');
    expect(result.user.role).toBe('INTERNAL_SALES');
  });

  it('preserves existing active user OA role (SoR=OA) and updates profile', async () => {
    mockWecomFetch({ department: [10], name: 'Updated Name' });
    mockUserFindUnique.mockResolvedValue({
      id: 'u-3',
      name: 'Old Name',
      email: 'old@example.com',
      role: 'EXTERNAL_LEAD',
      department: '外销部',
      departments: JSON.stringify(['外销部']),
      wecomUserId: 'wecom_u1',
      isActive: true,
    });
    mockUserUpdate.mockResolvedValue({});

    const result = await loginWithWecom('code_3');

    expect(mockUserCreate).not.toHaveBeenCalled();
    expect(mockUserUpdate).toHaveBeenCalledTimes(1);
    expect(mockUserUpdate.mock.calls[0][0].data.role).toBeUndefined();
    expect(result.user.role).toBe('EXTERNAL_LEAD');
    expect(result.user.isNew).toBe(false);
  });

  it('rejects existing inactive user without issuing JWT', async () => {
    mockWecomFetch({ department: [10] });
    mockUserFindUnique.mockResolvedValue({
      id: 'u-4',
      name: 'Disabled User',
      role: 'INTERNAL_SALES',
      isActive: false,
      wecomUserId: 'wecom_u1',
    });

    await expect(loginWithWecom('code_4')).rejects.toThrow('账号已停用');
    expect(mockUserUpdate).not.toHaveBeenCalled();
  });

  it('rejects new WeCom-disabled user (status=2) without creating account', async () => {
    mockWecomFetch({ department: [10], status: 2 });
    mockUserFindUnique.mockResolvedValue(null);

    await expect(loginWithWecom('code_5')).rejects.toThrow('账号已在企业微信禁用');
    expect(mockUserCreate).not.toHaveBeenCalled();
  });
});

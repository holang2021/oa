import { describe, expect, it } from 'vitest';
import { directOwnerIds, editReportingLine, effectiveManager, hasReportingCycle, singleDirectoryManager, type ReportingLine } from '../services/reporting-scope';

const row = (employeeId: string, wecomManagerId: string | null, overrideActive = false, overrideManagerId: string | null = null): ReportingLine =>
  ({ employeeId, wecomManagerId, overrideActive, overrideManagerId });
const index = (...lines: ReportingLine[]) => new Map(lines.map(line => [line.employeeId, line]));

describe('直属汇报关系', () => {
  it('只接受无歧义的企微上级 ID，不推断部门或同名人员', () => {
    for (const value of [undefined, [], '主管', ['one', 'two'], ['one', null]]) expect(singleDirectoryManager(value)).toBeNull();
    expect(singleDirectoryManager([' manager ', 'manager'])).toBe('manager');
  });
  it('显式 OA 覆盖优先；恢复跟随后取最新企微值', () => {
    const changed = row('rep', 'wecom-new', true, 'oa-manager');
    expect(effectiveManager(changed)).toBe('oa-manager');
    expect(effectiveManager({ ...changed, overrideManagerId: null })).toBeNull();
    expect(effectiveManager({ ...changed, overrideActive: false })).toBe('wecom-new');
  });
  it('只包含本人及有效直属，不含同部门无关系、间接下属或已转出的员工', () => {
    const active = new Set(['lead', 'rep', 'peer', 'indirect', 'transferred']);
    const lines = index(row('rep','lead'), row('indirect','rep'), row('inactive','lead'), row('transferred','lead',true,'other'));
    expect(directOwnerIds('lead',active,lines)).toEqual(['lead','rep']);
    expect(directOwnerIds('inactive',active,lines)).toEqual([]);
  });
  it('自指和循环均不授予团队访问权', () => {
    expect(hasReportingCycle('lead', index(row('lead','lead')))).toBe(true);
    const cycle = index(row('rep','lead'),row('lead','other'),row('other','lead'));
    expect(directOwnerIds('lead',new Set(['lead','rep','other']),cycle)).toEqual(['lead']);
  });
  it('改上级、企微再同步、恢复跟随只切换有效主管，不让两个主管同时取得权限', () => {
    const accounts = new Set(['rep','first','local','latest']);
    const managers = (line: ReportingLine) => ['first','local','latest'].filter(manager =>
      directOwnerIds(manager, accounts, index(line)).includes('rep'));
    expect(managers(row('rep','first'))).toEqual(['first']);
    expect(managers(row('rep','first',true,'local'))).toEqual(['local']);
    expect(managers(row('rep','latest',true,'local'))).toEqual(['local']);
    expect(managers(row('rep','latest'))).toEqual(['latest']);
  });
  it('只准启用的管理员修改，拒绝无效上级及循环，恢复跟随保留来源', () => {
    const active = new Set(['admin','rep','lead','new']);
    const admin = { id: 'admin', role: 'ADMIN' };
    const lines = index(row('rep','lead'), row('lead',null));
    expect(() => editReportingLine({ id: 'rep', role: 'EXTERNAL_SALES' },'rep',{mode:'OA_OVERRIDE',managerId:'new'},active,lines)).toThrow();
    expect(() => editReportingLine({ id: 'disabled', role:'ADMIN' },'rep',{mode:'FOLLOW_WECOM'},active,lines)).toThrow();
    for (const id of ['rep','absent']) expect(() => editReportingLine(admin,'rep',{mode:'OA_OVERRIDE',managerId:id},active,lines)).toThrow();
    expect(() => editReportingLine(admin,'lead',{mode:'OA_OVERRIDE',managerId:'rep'},active,lines)).toThrow();
    const changed = editReportingLine(admin,'rep',{mode:'OA_OVERRIDE', managerId:'new'},active,lines);
    expect(changed).toMatchObject({ wecomManagerId: 'lead', overrideActive: true, overrideManagerId: 'new' });
    expect(effectiveManager(editReportingLine(admin,'rep',{mode:'FOLLOW_WECOM'},active,index(changed)))).toBe('lead');
  });
});

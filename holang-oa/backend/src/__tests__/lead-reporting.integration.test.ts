import { beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '../config/database';
import { readReportingLine, saveReportingLine, syncDirectoryReporting } from '../services/reporting-line.service';
import { firstConfirmTeamOrder, leadCustomers, leadOrders } from '../services/lead-crm.service';

describe('OA 直属关系持久化与外销主管边界', () => {
  const lead = { id: 'fixture-lead', role: 'EXTERNAL_LEAD' }, second = { id: 'fixture-second', role: 'EXTERNAL_LEAD' };
  const admin = { id: 'fixture-admin', role: 'ADMIN' }, rep = { id: 'fixture-rep', role: 'EXTERNAL_SALES' };
  const peer = { id: 'fixture-peer', role: 'EXTERNAL_SALES' }, junior = { id: 'fixture-junior', role: 'EXTERNAL_SALES' };
  const staff = [lead,second,admin,rep,peer,junior];
  const directory = (manager: string) => staff.map(person => ({ userid: 'wx-'+person.id,
    direct_leader: person === rep ? ['wx-'+manager] : person === junior ? ['wx-'+rep.id] : [] }));
  const customerId = (id: string) => 'cust-'+id;
  const orderId = (id: string) => 'ord-'+id;

  beforeAll(async () => {
    if (!(process.env.DATABASE_URL ?? '').replaceAll('\\','/').includes('/export-handoff-suite-')) throw new Error('仅可在专用空测试库运行');
    for (const person of staff) {
      await prisma.user.create({ data: { ...person, name: person.id, department: '合成同部门', wecomUserId: 'wx-'+person.id } });
      const customer = await prisma.customer.create({ data: { id: customerId(person.id), companyName: person.id, salesOwnerId: person.id, salesType: 'EXTERNAL' } });
      const pi = await prisma.pi.create({ data: { customerId: customer.id, piNo: 'pi-'+person.id, currency: 'EUR', amount: 300, status: 'CONFIRMED', salesType: 'EXTERNAL' } });
      await prisma.order.create({ data: { id: orderId(person.id), customerId: customer.id, salesOwnerId: person.id,
        piId: pi.id, salesType: 'EXTERNAL', amount: 300, amountWithoutTax: 300, status: person === lead ? 'confirmed' : 'pending' } });
    }
    await syncDirectoryReporting(directory(lead.id));
  });

  it('本人及直属的全部状态可见，同部门非直属、跨域、无归属都不计', async () => {
    const cust = customerId(rep.id);
    await prisma.order.create({ data: { customerId: cust, salesType: 'INTERNAL', salesOwnerId: rep.id } });
    await prisma.order.create({ data: { customerId: cust, salesType: 'EXTERNAL' } });
    expect((await leadCustomers(lead,{})).list.map(item=>item.id).sort()).toEqual([customerId(lead.id),cust].sort());
    expect((await leadCustomers(lead,{ view: 'mine' })).list.map(item=>item.id)).toEqual([customerId(lead.id)]);
    expect((await leadOrders(lead,{})).list.map(item=>item.id).sort()).toEqual([orderId(lead.id),orderId(rep.id)].sort());
    await expect(leadCustomers(lead,{},customerId(peer.id))).rejects.toMatchObject({ statusCode:404 });
    await expect(leadOrders(lead,{},orderId(junior.id))).rejects.toMatchObject({ statusCode:404 });
    await expect(firstConfirmTeamOrder(lead,orderId(peer.id))).rejects.toMatchObject({ statusCode:404 });
  });

  it('显式覆盖持续到恢复跟随；逐次从库回读，保留审计', async () => {
    await expect(saveReportingLine(rep,rep.id,{mode:'OA_OVERRIDE',managerId:second.id})).rejects.toMatchObject({statusCode:403});
    await saveReportingLine(admin,rep.id,{mode:'OA_OVERRIDE',managerId:second.id});
    await syncDirectoryReporting(directory(lead.id));
    expect(await readReportingLine(rep.id)).toMatchObject({wecomManagerId:lead.id,effectiveManagerId:second.id,overrideActive:true});
    await expect(firstConfirmTeamOrder(lead,orderId(rep.id))).rejects.toMatchObject({statusCode:404});
    expect((await leadCustomers(second,{},customerId(rep.id))).list[0].id).toBe(customerId(rep.id));
    await saveReportingLine(admin,rep.id,{mode:'FOLLOW_WECOM'});
    expect((await readReportingLine(rep.id)).effectiveManagerId).toBe(lead.id);
    await expect(leadOrders(second,{},orderId(rep.id))).rejects.toMatchObject({statusCode:404});
    expect(await prisma.auditLog.count({where:{entity:'employee_reporting',entityId:rep.id,userId:admin.id}})).toBe(2);
  });

  it('主管仅首次确认，不重记业绩；变更直属关系不改历史归属', async () => {
    const id = orderId(rep.id);
    expect(await firstConfirmTeamOrder(lead,id)).toMatchObject({id,currency:'EUR',net:300,status:'confirmed'});
    await expect(firstConfirmTeamOrder(lead,id)).rejects.toMatchObject({statusCode:409});
    await syncDirectoryReporting(directory(second.id));
    await expect(leadOrders(lead,{},id)).rejects.toMatchObject({statusCode:404});
    expect((await leadOrders(second,{},id)).list[0].status).toBe('confirmed');
    const records = await prisma.auditLog.findMany({where:{entity:'order_confirmation',entityId:id}});
    expect(records).toHaveLength(1);
    expect(records[0].userId).toBe(lead.id);
    expect(JSON.parse(records[0].detail!)).toMatchObject({salesOwnerId:rep.id,netAmount:300,currency:'EUR'});
  });

  it('ADMIN 仅可首次确认本人及直属外销待确认订单', async () => {
    await syncDirectoryReporting(directory(admin.id));
    const id = orderId(admin.id);
    expect(await firstConfirmTeamOrder(admin,id)).toMatchObject({id,currency:'EUR',net:300,status:'confirmed'});
    await expect(firstConfirmTeamOrder(admin,id)).rejects.toMatchObject({statusCode:409});
    await expect(firstConfirmTeamOrder(admin,orderId(peer.id))).rejects.toMatchObject({statusCode:404});
  });

  it('完整快照中找不到所指上级时，不沿用历史账号授予团队可见权', async () => {
    await syncDirectoryReporting(directory(lead.id).filter(member => member.userid !== 'wx-'+lead.id));
    expect(await readReportingLine(rep.id)).toMatchObject({ wecomManagerId:null, effectiveManagerId:null });
    await expect(leadCustomers(lead,{},customerId(rep.id))).rejects.toMatchObject({statusCode:404});
  });
});

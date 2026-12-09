import { Prisma } from '@prisma/client';
import { prisma } from '../config/database';
import { createAuditLog } from '../repositories/audit-log.repository';
import { AppError } from '../middleware/errorHandler';
import { directOwnerIds, editReportingLine, effectiveManager, singleDirectoryManager, type ReportingEdit, type ReportingLine } from './reporting-scope';

type DirectoryMember = { userid: string; direct_leader?: unknown };
type Reader = Pick<Prisma.TransactionClient, '$queryRaw' | 'user'>;
type Actor = { id: string; role: string };

async function loadLines(db: Reader) {
  const rows = await db.$queryRaw<ReportingLine[]>`SELECT employee_id AS "employeeId", wecom_manager_id AS "wecomManagerId",
    override_active AS "overrideActive", override_manager_id AS "overrideManagerId" FROM employee_reporting_lines`;
  return new Map(rows.map(row => [row.employeeId, { ...row, overrideActive: Boolean(row.overrideActive) }]));
}

export async function leadOwnerIds(db: Reader, actor: Actor) {
  if (actor.role !== 'EXTERNAL_LEAD') throw new AppError('仅外销主管可访问', 403);
  const users = await db.user.findMany({ where: { isActive: true }, select: { id: true } });
  return directOwnerIds(actor.id, new Set(users.map(user => user.id)), await loadLines(db));
}

export async function firstConfirmOwnerIds(db: Reader, actor: Actor) {
  if (!['EXTERNAL_LEAD', 'ADMIN'].includes(actor.role)) throw new AppError('仅外销主管或直属管理员可首次确认', 403);
  const users = await db.user.findMany({ where: { isActive: true }, select: { id: true } });
  return directOwnerIds(actor.id, new Set(users.map(user => user.id)), await loadLines(db));
}

export async function syncDirectoryReporting(members: DirectoryMember[]) {
  await prisma.$transaction(async tx => {
    const users = await tx.user.findMany({ where: { wecomUserId: { not: null } }, select: { id: true, wecomUserId: true, isActive: true } });
    const byWecom = new Map(users.map(user => [user.wecomUserId!, user]));
    const supervisors = new Map<string, string | null>();
    for (const member of members) supervisors.set(member.userid, supervisors.has(member.userid) ? null : singleDirectoryManager(member.direct_leader));
    const old = await loadLines(tx);
    for (const user of users) {
      const managerId = supervisors.get(user.wecomUserId!);
      const manager = managerId && supervisors.has(managerId) ? byWecom.get(managerId) : undefined;
      const next = manager?.isActive && user.isActive && manager.id !== user.id ? manager.id : null;
      if ((old.get(user.id)?.wecomManagerId ?? null) === next) continue;
      await tx.$executeRaw`INSERT INTO employee_reporting_lines (employee_id, wecom_manager_id) VALUES (${user.id}, ${next})
        ON CONFLICT(employee_id) DO UPDATE SET wecom_manager_id=excluded.wecom_manager_id`;
    }
  });
}

export async function readReportingLine(employeeId: string) {
  const user = await prisma.user.findUnique({ where: { id: employeeId }, select: { id: true } });
  if (!user) throw new AppError('员工不存在', 404);
  const line = (await loadLines(prisma)).get(employeeId);
  return { employeeId, wecomManagerId: line?.wecomManagerId ?? null, overrideActive: line?.overrideActive ?? false,
    overrideManagerId: line?.overrideManagerId ?? null, effectiveManagerId: effectiveManager(line) };
}

export async function saveReportingLine(actor: Actor, employeeId: string, edit: ReportingEdit) {
  return prisma.$transaction(async tx => {
    const [lines, users] = await Promise.all([loadLines(tx), tx.user.findMany({ where: { isActive: true }, select: { id: true } })]);
    const previous = lines.get(employeeId);
    const next = editReportingLine(actor, employeeId, edit, new Set(users.map(user => user.id)), lines);
    if (next.overrideActive !== (previous?.overrideActive ?? false) || next.overrideManagerId !== (previous?.overrideManagerId ?? null)) {
      await tx.$executeRaw`INSERT INTO employee_reporting_lines (employee_id, override_active, override_manager_id)
        VALUES (${employeeId}, ${next.overrideActive}, ${next.overrideManagerId})
        ON CONFLICT(employee_id) DO UPDATE SET override_active=excluded.override_active, override_manager_id=excluded.override_manager_id`;
      await createAuditLog({ userId: actor.id, action: 'WRITE', entity: 'employee_reporting', entityId: employeeId,
        result: 'SUCCESS', detail: { mode: edit.mode, before: effectiveManager(previous), after: effectiveManager(next) } }, tx);
    }
    return { ...next, effectiveManagerId: effectiveManager(next) };
  });
}

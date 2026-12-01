import { AppError } from '../middleware/errorHandler';

export interface ReportingLine {
  employeeId: string;
  wecomManagerId: string | null;
  overrideActive: boolean;
  overrideManagerId: string | null;
}

export function effectiveManager(line?: ReportingLine) {
  return line ? (line.overrideActive ? line.overrideManagerId : line.wecomManagerId) : null;
}

export function singleDirectoryManager(value: unknown): string | null {
  if (!Array.isArray(value) || !value.length || value.some(id => typeof id !== 'string' || !id.trim())) return null;
  const distinct = new Set<string>(value.map(id => id.trim()));
  return distinct.size === 1 ? [...distinct][0] : null;
}

export function hasReportingCycle(start: string, lines: ReadonlyMap<string, ReportingLine>) {
  const visited = new Set<string>();
  let current: string | null = start;
  while (current) {
    if (visited.has(current)) return true;
    visited.add(current);
    current = effectiveManager(lines.get(current));
  }
  return false;
}

export function directOwnerIds(leadId: string, activeIds: ReadonlySet<string>, lines: ReadonlyMap<string, ReportingLine>) {
  if (!activeIds.has(leadId)) return [];
  const owners = [leadId];
  if (hasReportingCycle(leadId, lines)) return owners;
  for (const line of lines.values()) {
    if (line.employeeId !== leadId && activeIds.has(line.employeeId) && effectiveManager(line) === leadId) owners.push(line.employeeId);
  }
  return owners;
}

export type ReportingEdit = { mode: 'FOLLOW_WECOM' } | { mode: 'OA_OVERRIDE'; managerId: string | null };

export function editReportingLine(actor: { id: string; role: string }, employeeId: string, edit: ReportingEdit,
  activeIds: ReadonlySet<string>, lines: ReadonlyMap<string, ReportingLine>): ReportingLine {
  if (actor.role !== 'ADMIN' || !activeIds.has(actor.id)) throw new AppError('仅启用的 OA 管理员可修改直属上级', 403);
  if (!activeIds.has(employeeId)) throw new AppError('员工不可用', 404);
  if (edit.mode === 'OA_OVERRIDE' && edit.managerId !== null && !activeIds.has(edit.managerId)) throw new AppError('上级不可用', 400);
  const next = { employeeId, wecomManagerId: lines.get(employeeId)?.wecomManagerId ?? null,
    overrideActive: edit.mode === 'OA_OVERRIDE', overrideManagerId: edit.mode === 'OA_OVERRIDE' ? edit.managerId : null };
  if (hasReportingCycle(employeeId, new Map(lines).set(employeeId, next))) throw new AppError('汇报关系不能自指或形成循环', 409);
  return next;
}

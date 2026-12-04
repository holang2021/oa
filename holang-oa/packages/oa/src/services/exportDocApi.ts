import api from './api'
import type { ExportDoc } from './exportDocStore'

const base = '/export-docs'
async function unwrap<T>(pending: Promise<{ code: number; message: string; data: T }>) {
  const result = await pending
  if (result.code !== 0 || result.data == null) throw new Error(result.message || '单据请求失败')
  return result.data
}
export const listDocs = () => unwrap(api.get<ExportDoc[]>(base))
export const loadDoc = (id: string) => unwrap(api.get<ExportDoc>(base + '/' + encodeURIComponent(id)))
export const saveDoc = (doc: ExportDoc, id?: string) => unwrap(id
  ? api.put<ExportDoc>(base + '/' + encodeURIComponent(id), doc) : api.post<ExportDoc>(base, doc))
export const deleteDoc = (id: string) => unwrap(api.delete<{ id: string }>(base + '/' + encodeURIComponent(id)))

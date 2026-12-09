/**
 * aiHistory.js — AI 分析歷史清單的合併（純函式）
 *
 * 歷史有兩個來源：資料庫（ai_analysis_records，登入後跨裝置）與這台裝置的 localStorage（最多 30 筆）。
 * 清單以資料庫的記錄為主；本機只補上「沒有存進資料庫」的那些。
 * 資料庫的記錄沒有「補充要求」這個欄位，所以用同一個 id 從本機記錄把它補回來——
 * 否則登入的使用者只要重新開啟面板，清單換成資料庫的版本，剛才寫的補充要求就看不到了。
 */
export function mergeAnalysisHistory(dbRecords, localEntries) {
  const db = Array.isArray(dbRecords) ? dbRecords : []
  const local = Array.isArray(localEntries) ? localEntries : []
  const extraById = new Map()
  for (const r of local) {
    if (r && typeof r.extra === 'string' && r.extra) extraById.set(String(r.id), r.extra)
  }
  const dbIds = new Set(db.map(r => String(r.id)))
  const merged = db.map(r => (extraById.has(String(r.id)) ? { ...r, extra: extraById.get(String(r.id)) } : r))
  const localOnly = local.filter(r => r && !r.fromDb && !dbIds.has(String(r.id)))
  return [...merged, ...localOnly]
}

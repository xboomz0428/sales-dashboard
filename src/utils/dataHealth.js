/**
 * dataHealth.js — 資料健檢（資料庫函式 get_data_health 的回傳）整理成畫面要顯示的項目，
 * 以及「立即整理」（資料庫函式 sales_housekeeping）的分次呼叫。純函式，不相依 React／環境變數。
 *
 * 健檢只「回報」：發票與費用的疑似重複不會被自動刪除，要由人到對應的頁面確認。
 * 自動整理只刪「登記為作廢」批次的銷售資料列，以及把中斷超過 6 小時的匯入作廢。
 */

export const STATUS_LABEL = { pending: '寫入中', retired: '已作廢', orphan: '來路不明' }
export const STALE_PENDING_HOURS = 6

const arr = (v) => (Array.isArray(v) ? v : [])
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

/** 殘留批次的說明：這一批會不會被自動整理處理 */
export function leftoverNote(item, now = Date.now()) {
  if (item.status === 'retired') return '每晚自動整理會刪除，也可以按「立即整理」'
  if (item.status === 'orphan') return '不會自動刪除；請在上方清單對這個檔案按「清理」或「刪除」'
  if (item.status === 'pending') {
    const t = new Date(item.created_at).getTime()
    const stale = Number.isFinite(t) && now - t > STALE_PENDING_HOURS * 3600 * 1000
    return stale
      ? `中斷超過 ${STALE_PENDING_HOURS} 小時的匯入，下次整理會作廢並刪除`
      : `可能有匯入正在進行；若是中斷的匯入，滿 ${STALE_PENDING_HOURS} 小時後會自動作廢並刪除`
  }
  return ''
}

/**
 * @param raw get_data_health() 的回傳
 * @returns null（格式不對）或整理後的物件；issues＝需要留意的項目數
 */
export function summarizeHealth(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object' || !raw.sales || typeof raw.sales !== 'object') return null
  const active = arr(raw.sales.active).map(a => ({ source_file: String(a.source_file ?? ''), rows: num(a.rows) }))
  const leftover = arr(raw.sales.leftover).map(l => {
    const item = {
      source_file: String(l.source_file ?? ''), import_batch: l.import_batch,
      status: String(l.status ?? ''), created_at: l.created_at ?? null, rows: num(l.rows),
    }
    return { ...item, label: STATUS_LABEL[item.status] || item.status, note: leftoverNote(item, now) }
  })
  const storage = raw.storage && typeof raw.storage === 'object' ? raw.storage : {}
  const invoices = raw.invoices && typeof raw.invoices === 'object' ? raw.invoices : {}
  const expenses = raw.expenses && typeof raw.expenses === 'object' ? raw.expenses : {}
  const hk = raw.housekeeping && typeof raw.housekeeping === 'object' ? raw.housekeeping : {}
  const out = {
    sales: {
      files: active.length,
      rows: active.reduce((s, a) => s + a.rows, 0),
      active, leftover,
      leftoverRows: leftover.reduce((s, l) => s + l.rows, 0),
      needsReconcile: raw.sales.needs_reconcile === true,
    },
    storage: {
      files: arr(storage.files).map(String),
      activeWithoutBackup: arr(storage.active_without_backup).map(String),
      backupWithoutActive: arr(storage.backup_without_active).map(String),
    },
    invoices: {
      sameInvoiceNo: arr(invoices.same_invoice_no),
      sameMonthPartyAmount: arr(invoices.same_month_party_amount),
    },
    expenses: { sameMonthItemAmount: arr(expenses.same_month_item_amount) },
    housekeeping: {
      scheduled: hk.scheduled === true,
      last: hk.last && typeof hk.last === 'object' ? hk.last : null,
      lastCron: hk.last_cron && typeof hk.last_cron === 'object' ? hk.last_cron : null,
    },
  }
  out.issues = out.sales.leftover.length + (out.sales.needsReconcile ? 1 : 0)
    + out.storage.activeWithoutBackup.length + out.storage.backupWithoutActive.length
    + out.invoices.sameInvoiceNo.length + out.invoices.sameMonthPartyAmount.length
    + out.expenses.sameMonthItemAmount.length
    + (out.housekeeping.scheduled ? 0 : 1)
  return out
}

/** 一次整理結果的一句話摘要（details＝sales_housekeeping 的回傳） */
export function describeHousekeeping(details) {
  if (!details || typeof details !== 'object') return '沒有結果'
  const parts = []
  if (num(details.stale_pending_retired)) parts.push(`作廢中斷的匯入 ${num(details.stale_pending_retired)} 批`)
  if (num(details.deleted_rows)) parts.push(`刪除作廢批次的資料列 ${num(details.deleted_rows).toLocaleString()} 筆`)
  if (num(details.registrations_removed)) parts.push(`移除空的登記 ${num(details.registrations_removed)} 筆`)
  if (num(details.retired_rows_left)) parts.push(`還有 ${num(details.retired_rows_left).toLocaleString()} 筆作廢資料列待刪`)
  return parts.length ? parts.join('、') : '沒有需要整理的資料'
}

/**
 * 立即整理：分次呼叫 sales_housekeeping，每次最多刪 chunk 筆，直到作廢批次的資料列刪完、
 * 某一次沒有刪到任何列（避免空轉）、或達到次數上限。任何一次失敗就丟出錯誤（已刪的部分不受影響）。
 * @returns {{ rounds, deleted_rows, stale_pending_retired, registrations_removed, retired_rows_left }}
 */
export async function runHousekeeping(client, { chunk = 10000, maxRounds = 40, onRound } = {}) {
  const total = { rounds: 0, deleted_rows: 0, stale_pending_retired: 0, registrations_removed: 0, retired_rows_left: 0 }
  for (let i = 0; i < maxRounds; i++) {
    const { data, error } = await client.rpc('sales_housekeeping', { p_max_rows: chunk, p_source: 'manual' })
    if (error) throw new Error(error.message || '整理失敗')
    if (!data || typeof data !== 'object') throw new Error('整理沒有回傳結果')
    total.rounds++
    total.deleted_rows += num(data.deleted_rows)
    total.stale_pending_retired += num(data.stale_pending_retired)
    total.registrations_removed += num(data.registrations_removed)
    total.retired_rows_left = num(data.retired_rows_left)
    onRound?.({ ...total })
    if (total.retired_rows_left <= 0 || num(data.deleted_rows) <= 0) break
  }
  return total
}

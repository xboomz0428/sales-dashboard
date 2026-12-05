/**
 * salesBatches.js — 以「生效批次」為單位讀取銷售資料的純邏輯（不碰 Supabase / IndexedDB，方便測試）
 *
 * 資料庫的 sales_batches 登記每個 (檔名, 批次) 的狀態；儀表板只讀「生效」批次。
 * 讀取流程：get_sales_manifest() 拿到生效批次清單 → 每個批次各自快取 →
 * 清單沒變的批次直接用快取，只重抓有變的批次（歷年檔不會再變，通常只需重抓當年那個檔）。
 */

export const SLICE_ROWS = 10000                      // 每個請求目標列數（太大容易撞到語句逾時）
export const MANIFEST_CACHE_KEY = 'sales_manifest_v2' // 上次成功讀到的清單（連不上資料庫時靠它組出快取）
export const BATCH_CACHE_PREFIX = 'sales_batch_v2|'
export const LEGACY_CACHE_KEY = 'sales_rows_v1'       // v0.0.157 以前的整份快取

export const batchCacheKey = (b) => `${BATCH_CACHE_PREFIX}${b.source_file}|${b.import_batch}`

const isPosInt = (v) => Number.isSafeInteger(v) && v > 0

/**
 * 整理 get_sales_manifest() 的回應。格式不對（或任何一個批次的欄位不合理）就回 null——
 * 寧可當成「這次讀不到」，也不要拿殘缺的清單去決定要顯示哪些資料。
 */
export function normalizeManifest(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.batches)) return null
  const batches = []
  const seenFiles = new Set()
  for (const b of raw.batches) {
    const item = {
      source_file: typeof b?.source_file === 'string' ? b.source_file : '',
      import_batch: Number(b?.import_batch),
      row_count: Number(b?.row_count),
      min_id: Number(b?.min_id),
      max_id: Number(b?.max_id),
    }
    if (!item.source_file || seenFiles.has(item.source_file)) return null
    if (!isPosInt(item.import_batch) || !isPosInt(item.row_count)) return null
    if (!isPosInt(item.min_id) || !isPosInt(item.max_id) || item.max_id < item.min_id) return null
    seenFiles.add(item.source_file)
    batches.push(item)
  }
  batches.sort((a, b) => (a.source_file < b.source_file ? -1 : a.source_file > b.source_file ? 1 : 0))
  return {
    batches,
    pending: Number(raw.pending) || 0,       // 寫入中的批次數（有匯入正在進行，或中斷後尚未清理）
    retired: Number(raw.retired) || 0,       // 已作廢、資料列還沒刪完的批次數
    orphan: Number(raw.orphan) || 0,         // 不是經由登記流程寫入、尚未被採用的批次數
    tableHasRows: raw.table_has_rows === true || raw.tableHasRows === true,
    // 登記與資料表實況可能不符（舊版程式寫入或刪除過）：先請資料庫對帳再重讀清單
    needsReconcile: raw.needs_reconcile === true || raw.needsReconcile === true,
  }
}

/** 所有生效批次的總筆數 */
export function manifestRowCount(m) {
  return (m?.batches || []).reduce((n, b) => n + b.row_count, 0)
}

/** 兩份清單的批次內容是否相同（相同＝本機快取就是最新資料） */
export function manifestSignature(m) {
  if (!m?.batches) return ''
  return m.batches
    .map(b => `${b.source_file}|${b.import_batch}|${b.row_count}|${b.min_id}|${b.max_id}`)
    .sort()
    .join('\n')
}

/** 把一個批次的 id 範圍切成數段，每段大約 targetRows 列；回傳 [[fromExclusive, toInclusive], …] */
export function planSlices(b, targetRows = SLICE_ROWS) {
  if (!b || !isPosInt(b.row_count) || !isPosInt(b.min_id) || !isPosInt(b.max_id) || b.max_id < b.min_id) return []
  const lo = b.min_id - 1
  const hi = b.max_id
  const pieces = Math.max(1, Math.ceil(b.row_count / Math.max(1, targetRows)))
  const step = Math.max(1, Math.ceil((hi - lo) / pieces))
  const ranges = []
  for (let s = lo; s < hi; s += step) ranges.push([s, Math.min(s + step, hi)])
  return ranges
}

/** 把一段範圍對半；窄到不能再切時回 null */
export function splitRange([from, to]) {
  if (to - from <= 1) return null
  const mid = from + Math.floor((to - from) / 2)
  return [[from, mid], [mid, to]]
}

/**
 * 抓一個批次的全部資料列（陣列的陣列，依 id 排序）。
 * fetchSlice(batch, fromId, toId) 由呼叫端提供，失敗請丟錯。
 * 某一段失敗（多半是資料庫正忙、該段逾時）就把那一段對半再試，最多切 maxDepth 層；仍失敗才整體丟錯。
 */
export async function fetchBatchArrays(b, fetchSlice, { concurrency = 3, maxDepth = 3, sliceRows = SLICE_ROWS, onSlice } = {}) {
  const ranges = planSlices(b, sliceRows)
  const results = new Array(ranges.length)
  let next = 0
  let failed = null

  async function fetchRange(range, depth) {
    try {
      const data = await fetchSlice(b, range[0], range[1])
      if (!Array.isArray(data)) throw new Error('資料庫回傳的格式不是陣列')
      return data
    } catch (e) {
      const halves = depth < maxDepth ? splitRange(range) : null
      if (!halves) throw e
      const left = await fetchRange(halves[0], depth + 1)
      const right = await fetchRange(halves[1], depth + 1)
      return left.concat(right)
    }
  }

  async function worker() {
    while (failed == null) {
      const i = next++
      if (i >= ranges.length) break
      try {
        results[i] = await fetchRange(ranges[i], 0)
        onSlice?.()
      } catch (e) { failed = e; break }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, ranges.length) }, () => worker()))
  if (failed) throw failed
  return results.flat()
}

const TEXT_COLS = ['channel', 'channelType', 'brand', 'agentType', 'product', 'orderId', 'customer']
const NUM_COLS = ['quantity', 'subtotal', 'total', 'discountRate']
const SLICE_COLS = ['date', ...TEXT_COLS, ...NUM_COLS]

/**
 * 把資料庫回傳的陣列列轉成前端資料列。
 * 資料庫不回傳 _key 與年月欄位（省傳輸量）：年月由 date 導出；_key 只用來在前端區分每一列，
 * 以「批次編號.該批次內的序號」結尾，保證跨批次、跨次載入都不重複。
 */
export function decodeBatchRows(arrays, b) {
  return arrays.map((a, i) => {
    const r = {}
    SLICE_COLS.forEach((k, c) => { r[k] = a[c] })
    for (const k of TEXT_COLS) r[k] = r[k] ?? ''
    for (const k of NUM_COLS) r[k] = r[k] ?? 0
    const d = r.date || ''
    r.yearMonth = d.slice(0, 7)
    r.year = d.slice(0, 4)
    r.month = d.slice(5, 7)
    r._key = `id:${r.orderId}|prod:${r.product}|sub:${r.subtotal}|qty:${r.quantity}#${b.import_batch}.${i + 1}`
    return r
  })
}

/** 各批次的資料列合併，依日期排序（同日期維持批次內原順序） */
export function combineRows(parts) {
  const all = parts.flat()
  all.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
  return all
}

/** 本機快取裡已經用不到的鍵：不在目前清單內的批次快取，以及舊版的整份快取 */
export function staleCacheKeys(allKeys, manifest) {
  const keep = new Set((manifest?.batches || []).map(batchCacheKey))
  return (allKeys || []).filter(k =>
    k === LEGACY_CACHE_KEY || (typeof k === 'string' && k.startsWith(BATCH_CACHE_PREFIX) && !keep.has(k)))
}

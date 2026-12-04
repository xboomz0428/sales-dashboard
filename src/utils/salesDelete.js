/**
 * salesDelete.js — 分段刪除 sales_data（前端匯入、資料庫管理頁、ERP 匯入腳本共用）。
 * 單一 DELETE 一次刪太多列會撞到資料庫的語句逾時；逾時後整個流程中斷，就會留下
 * 「新批次已寫入、舊批次沒刪掉」的重複資料。所以每次只刪一小段 id 區間，逾時就把區間減半重試。
 * 純函式，不相依 React／環境變數。
 */

const START_WINDOW = 5000
const MIN_WINDOW = 250
const MAX_SHRINKS = 12

const isTimeout = (err) => err?.code === '57014' || /timeout|timed out|canceling statement/i.test(String(err?.message || ''))

/**
 * @param client      supabase client
 * @param sourceFile  檔名；傳 null 表示不限檔案（搭配 neqBatch 清掉所有其他批次）
 * @param opts.eqBatch    只刪這個批次（null＝只刪未標記批次的列）
 * @param opts.neqBatch   刪這個批次以外的列（不含未標記批次的列）
 * @param opts.keepBatch  只保留這個批次，其餘（含未標記批次）全刪
 * @returns 執行成功的 DELETE 次數
 */
export async function deleteSalesChunked(client, sourceFile, { eqBatch, neqBatch, keepBatch, table = 'sales_data', onProgress } = {}) {
  if (eqBatch === undefined && neqBatch === undefined && keepBatch == null && sourceFile == null) {
    throw new Error('deleteSalesChunked：未指定任何條件，拒絕刪除整張表')
  }
  // keepBatch 必須是實際存在的批次編號（正整數）；0／負數／非整數會讓條件變成「刪掉全部」或送出無效查詢
  if (keepBatch != null && !(typeof keepBatch !== 'boolean' && Number.isInteger(Number(keepBatch)) && Number(keepBatch) > 0)) {
    throw new Error('deleteSalesChunked：keepBatch 不是有效的批次編號，拒絕刪除')
  }
  const apply = (q) => {
    if (sourceFile != null) q = q.eq('source_file', sourceFile)
    if (eqBatch !== undefined) q = eqBatch === null ? q.is('import_batch', null) : q.eq('import_batch', eqBatch)
    if (neqBatch !== undefined) q = q.neq('import_batch', neqBatch)
    if (keepBatch != null) q = q.or(`import_batch.is.null,import_batch.neq.${keepBatch}`)
    return q
  }
  let size = START_WINDOW
  let statements = 0
  let shrinks = 0
  let lastDeletedFrom = null
  while (true) {
    const { data, error } = await apply(client.from(table).select('id').order('id', { ascending: true }).limit(1))
    if (error) throw error
    if (!data?.length) break
    const startId = Number(data[0].id)
    // 上一刀回報成功，但同一筆資料還在 → 刪除其實沒生效（例如沒有刪除權限），停下來避免無限迴圈
    if (startId === lastDeletedFrom) {
      throw new Error('刪除沒有生效（資料仍在），可能沒有刪除權限，已停止')
    }
    const { error: dErr } = await apply(client.from(table).delete().gte('id', startId).lt('id', startId + size))
    if (dErr) {
      if (isTimeout(dErr) && size > MIN_WINDOW && shrinks < MAX_SHRINKS) {
        size = Math.max(MIN_WINDOW, Math.floor(size / 2))
        shrinks++
        continue
      }
      throw dErr
    }
    lastDeletedFrom = startId
    statements++
    onProgress?.(statements)
  }
  return statements
}

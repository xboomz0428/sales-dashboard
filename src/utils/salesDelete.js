/**
 * salesDelete.js — 分段刪除 sales_data（前端匯入、資料庫管理頁、ERP 匯入腳本共用）。
 * 單一 DELETE 一次刪太多列會撞到資料庫的語句逾時；逾時後整個流程中斷，就會留下
 * 「新批次已寫入、舊批次沒刪掉」的重複資料。所以每次只刪一小段 id 區間，逾時就把區間減半重試。
 * 純函式，不相依 React／環境變數。
 */

/**
 * 依登記表（sales_batches）的狀態刪除批次的資料列：只刪「當下登記為 statuses 之一」的批次，一批一批指名刪。
 * 匯入後清舊資料、整檔刪除、資料庫管理頁的「清理」都走這裡，不用「除了某一批以外全部刪」——
 * 那種刪法在別的分頁／腳本同時匯入時，會把對方剛寫入、甚至已經生效的批次一起刪掉。
 * 作廢（retired）的批次不會再被採用，所以「先查狀態、再刪」之間不會有批次從可刪變成不可刪。
 *
 * @param opts.sourceFile  只處理這個檔案；null 表示所有檔案
 * @param opts.statuses    要刪的狀態，預設只刪作廢
 * @returns 處理的批次數
 */
export async function deleteBatchRowsByStatus(client, { sourceFile = null, statuses = ['retired'], onBatch } = {}) {
  let q = client.from('sales_batches').select('source_file,import_batch,status').in('status', statuses)
  if (sourceFile != null) q = q.eq('source_file', sourceFile)
  const { data, error } = await q
  if (error) throw new Error(error.message || '讀取批次登記失敗')
  let n = 0
  for (const b of data || []) {
    if (!statuses.includes(b.status)) continue   // 只信任資料庫回傳的狀態，不信任篩選條件一定有生效
    const batch = Number(b.import_batch)
    if (!b.source_file || !Number.isInteger(batch) || batch <= 0) continue
    await deleteSalesChunked(client, b.source_file, { eqBatch: batch })
    n++
    onBatch?.(b)
  }
  return n
}

/**
 * 整檔刪除（資料庫管理頁的「刪除」與上傳記錄的「刪除」共用）：
 *   ① 先在登記表作廢這個檔案的所有批次——這一步成功，儀表板就不會再讀到它；失敗就整個中止，什麼都不刪
 *   ② 刪這個檔案「登記為作廢」的批次與未標記批次的資料列（沒刪完不算失敗，回傳 leftover=true；
 *      每晚的自動整理或再按一次刪除會清掉）
 *   ③ 刪雲端備份檔（Storage 的原始檔與 .rows.json）
 * @param opts.storageClient  有 .storage 的 supabase client；不傳就不刪備份檔
 * @returns {{ retired: number, leftover: boolean, storageError: string|null }}
 */
export async function deleteSalesFile(client, fileName, { storageClient = null, bucket = 'sales-files', prefix = 'shared/' } = {}) {
  if (!fileName || typeof fileName !== 'string') throw new Error('deleteSalesFile：沒有指定檔名')
  const { data: retired, error: retireErr } = await client.rpc('sales_file_retire', { p_file: fileName })
  if (retireErr) throw new Error(retireErr.message || '作廢失敗')
  let leftover = false
  try {
    await deleteBatchRowsByStatus(client, { sourceFile: fileName, statuses: ['retired'] })
    await deleteSalesChunked(client, fileName, { eqBatch: null })
    await client.rpc('sales_batches_prune')   // 登記表沒整理到不影響結果，之後的對帳或自動整理會處理
  } catch { leftover = true }
  let storageError = null
  if (storageClient) {
    try {
      const { error } = await storageClient.storage.from(bucket).remove([`${prefix}${fileName}`, `${prefix}${fileName}.rows.json`])
      if (error) storageError = error.message || '刪除備份檔失敗'
    } catch (e) { storageError = e?.message || '刪除備份檔失敗' }
  }
  return { retired: Number(retired) || 0, leftover, storageError }
}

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

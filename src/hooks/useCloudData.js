/**
 * useCloudData  ─  Supabase 版
 * ─────────────────────────────────────────────────────────────────────────────
 * 雲端資料同步：
 *   • 銷售資料   → Supabase DB 資料表: sales_data（主要儲存）
 *   • 銷售 Excel → Supabase Storage bucket: sales-files（備份）
 *   • 產品成本   → Supabase DB 資料表: user_costs
 *
 * 登入後優先從 sales_data 資料表讀取，無需重新解析 Excel 檔案。
 * 資料庫的 sales_batches 登記每個（檔名, 批次）的狀態，只讀「生效」批次；
 * 上傳新檔＝寫入新批次 → 資料庫驗證筆數 → 同一個交易內切換生效批次（見 importRowsToDb）。
 */
import { useState, useEffect, useCallback, useRef } from 'react'
import { supabase, supabaseAdmin, supabaseReady } from '../config/supabase'
import { processExcelFile } from '../utils/dataProcessor'
import { cacheGet, cacheSet, cacheDel, cacheKeys } from '../utils/salesCache'
import {
  MANIFEST_CACHE_KEY, batchCacheKey, normalizeManifest, manifestSignature, planSlices,
  fetchBatchArrays, decodeBatchRows, combineRows, staleCacheKeys,
} from '../utils/salesBatches'
import { deleteSalesChunked, deleteBatchRowsByStatus, deleteSalesFile } from '../utils/salesDelete'
import { shouldSyncStorageToDb } from '../utils/salesSync'

const storageReader  = supabaseAdmin || supabase
const STORAGE_BUCKET = 'sales-files'
const SHARED_FOLDER  = 'shared'
const LS_COSTS       = 'product_costs'
const DB_TABLE       = 'sales_data'

const sharedPath = (filename) =>
  filename ? `${SHARED_FOLDER}/${filename}` : SHARED_FOLDER

// ─── 資料列欄位轉換（camelCase ↔ snake_case）───────────────────────────────
function rowToDb(r, sourceFile, batch) {
  return {
    _key:          r._key,
    date:          r.date,
    year_month:    r.yearMonth,
    year:          r.year,
    month:         r.month,
    channel:       r.channel       ?? '',
    channel_type:  r.channelType   ?? '',
    brand:         r.brand         ?? '',
    agent_type:    r.agentType     ?? '',
    product:       r.product       ?? '',
    order_id:      r.orderId       ?? '',
    customer:      r.customer      ?? '',
    quantity:      r.quantity      ?? 0,
    subtotal:      r.subtotal      ?? 0,
    total:         r.total         ?? 0,
    discount_rate: r.discountRate  ?? 0,
    source_file:   sourceFile      ?? null,
    import_batch:  batch           ?? null,
  }
}

// ─── 具逾時的查詢包裝：supabase-js 本身無逾時，連線僵死會讓頁面永遠轉圈 ──────
async function withTimeout(builder, ms = 20000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  try {
    return await builder.abortSignal(ctrl.signal)
  } catch (e) {
    return { data: null, error: { message: e?.message || '連線逾時（' + ms / 1000 + 's）' } }
  } finally { clearTimeout(t) }
}

// ─── 生效批次清單（get_sales_manifest）──────────────────────────────────────────
// 資料庫的 sales_batches 登記每個（檔名, 批次）是寫入中／生效／作廢；儀表板只讀生效批次。
// 一個請求就知道現在該讀哪些批次、各有幾筆、id 範圍在哪——同時用來判斷本機快取是否還是最新。
const dbClient = () => supabaseAdmin || supabase

async function fetchManifest() {
  try {
    const { data, error } = await withTimeout(dbClient().rpc('get_sales_manifest'), 15000)
    if (error) throw new Error(error.message)
    return normalizeManifest(data)
  } catch { return null }
}

// 對帳：請資料庫依資料表實況把登記表對回來（舊版程式寫入或刪除過資料時才需要）
async function reconcileBatches() {
  try {
    const { error } = await withTimeout(dbClient().rpc('sales_batches_reconcile'), 20000)
    return !error
  } catch { return false }
}

// 讀清單；資料庫表示登記與實況可能不符時，先對帳再重讀一次
async function fetchManifestReconciled() {
  const first = await fetchManifest()
  if (!first?.needsReconcile) return first
  await reconcileBatches()
  return (await fetchManifest()) || first
}

async function fetchSlice(b, fromId, toId) {
  const { data, error } = await withTimeout(dbClient().rpc('get_sales_batch_slice', {
    p_file: b.source_file, p_batch: b.import_batch, p_from_id: fromId, p_to_id: toId,
  }), 20000)
  if (error) throw new Error(error.message)
  return data || []
}

// 上次的清單所列的批次若本機都有完整快取，就先組出來顯示（秒開）；缺任何一個就回 null
async function loadCachedByManifest(manifest) {
  if (!manifest?.batches?.length) return null
  const parts = await Promise.all(manifest.batches.map(b => cacheGet(batchCacheKey(b))))
  const complete = parts.every((p, i) => Array.isArray(p?.rows) && p.rows.length === manifest.batches[i].row_count)
  return complete ? combineRows(parts.map(p => p.rows)) : null
}

/**
 * 依清單取得所有生效批次的資料列：本機快取筆數與清單相符的批次直接用，其餘才向資料庫抓。
 * 抓回的筆數與清單登記的不同時不寫入快取，並回報在 mismatched（由呼叫端決定怎麼處理）。
 */
async function loadRowsByManifest(manifest, onProgress) {
  const parts = new Array(manifest.batches.length)
  const need = []
  await Promise.all(manifest.batches.map(async (b, i) => {
    const c = await cacheGet(batchCacheKey(b))
    if (Array.isArray(c?.rows) && c.rows.length === b.row_count) parts[i] = c.rows
    else need.push(i)
  }))
  need.sort((a, b) => a - b)
  const totalSlices = need.reduce((n, i) => n + planSlices(manifest.batches[i]).length, 0)
  let done = 0
  const mismatched = []
  // 批次之間循序、批次內併發 3：小型主機同時處理太多請求會互相拖慢
  for (const i of need) {
    const b = manifest.batches[i]
    const arrays = await fetchBatchArrays(b, fetchSlice, { onSlice: () => { done++; onProgress?.(done, totalSlices) } })
    const rows = decodeBatchRows(arrays, b)
    parts[i] = rows
    if (rows.length === b.row_count) cacheSet(batchCacheKey(b), { rows, savedAt: Date.now() })
    else mismatched.push({ source_file: b.source_file, expected: b.row_count, got: rows.length })
  }
  return { rows: combineRows(parts), mismatched, fetchedBatches: need.length }
}

// 清掉本機已經用不到的快取（不在清單裡的批次、舊版的整份快取）
async function dropStaleCache(manifest) {
  for (const k of staleCacheKeys(await cacheKeys(), manifest)) await cacheDel(k)
}

const mismatchText = (list) => list
  .map(m => `「${m.source_file}」登記 ${m.expected.toLocaleString()} 筆、讀到 ${m.got.toLocaleString()} 筆`)
  .join('；')

// ─── 匯入單一檔案的資料列至 DB（登記批次 → 寫入 → 資料庫驗證並原子切換）────────
//
//   1. sales_batch_begin：把這次的批次登記為「寫入中」（讀取不採用）
//   2. 以新的 import_batch 整批插入該檔案的所有資料列
//   3. sales_batch_commit：資料庫點實際筆數，等於送出筆數才在同一個交易內
//      把同檔案原本生效的批次設為作廢、這一批設為生效
//   4. 之後才刪除作廢批次的資料列——刪得慢或刪到一半失敗都不影響儀表板（作廢的批次不會被讀到）
// 任何一步失敗，原本生效的批次都維持原狀；這次寫入的資料只在確定「沒有生效」時才刪。
// 分段刪除：大量刪除單一語句會逾時，改成「找最小 id → 刪一段 id 區間」循環（見 utils/salesDelete.js）。
async function deleteBatchChunked(client, sourceFile, { eqBatch } = {}) {
  await deleteSalesChunked(client, sourceFile, { eqBatch, table: DB_TABLE })
}

async function importRowsToDb(rows, sourceFile, onProgress) {
  if (!rows?.length) return { inserted: 0, verified: 0 }
  if (!sourceFile) throw new Error('缺少來源檔名，無法安全寫入資料庫')
  const client = dbClient()
  const batch = Date.now()

  const { error: beginErr } = await client.rpc('sales_batch_begin', { p_file: sourceFile, p_batch: batch })
  if (beginErr) throw new Error(`無法開始匯入：${beginErr.message}`)

  // 放棄這個批次。只有資料庫確認它是從「寫入中」被作廢，才刪它的資料列——
  // 已經生效的批次絕不能刪（例如驗證其實成功、只是回應沒收到）。
  // 沒刪完也無妨：作廢的批次不會被讀到。
  const abandon = async () => {
    try {
      const { data: aborted, error } = await client.rpc('sales_batch_abort', { p_file: sourceFile, p_batch: batch })
      if (error || aborted !== true) return
      await deleteBatchChunked(client, sourceFile, { eqBatch: batch })
      await client.rpc('sales_batches_prune')
    } catch { /* 殘留的資料列不會被採用 */ }
  }

  // 並行寫入（4 路 × 1000 筆），比逐批循序快數倍
  const INSERT_CHUNK = 1000
  const CONCURRENCY = 4
  const chunks = []
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    chunks.push(rows.slice(i, i + INSERT_CHUNK).map(r => rowToDb(r, sourceFile, batch)))
  }
  let done = 0, nextIdx = 0, failed = null
  async function worker() {
    while (failed == null) {
      const idx = nextIdx++
      if (idx >= chunks.length) break
      const { error } = await client.from(DB_TABLE).insert(chunks[idx])
      if (error) { failed = error; break }
      done++
      onProgress?.(Math.round(done / chunks.length * 100))
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, chunks.length) }, () => worker()))
  if (failed) {
    await abandon()
    throw new Error(`寫入資料庫失敗：${failed.message}（這次的資料沒有被採用，請重新上傳）`)
  }

  // 驗證筆數並生效（資料庫端在同一個交易內完成新舊批次的切換）
  onProgress?.(100, '驗證並啟用新資料…')
  const { error: commitErr } = await client.rpc('sales_batch_commit', {
    p_file: sourceFile, p_batch: batch, p_expected_rows: rows.length,
  })
  if (commitErr) {
    // 可能是驗證沒過，也可能是其實成功了、只是回應沒收到：先查這個批次實際的狀態再決定
    const { data: reg, error: regErr } = await client.from('sales_batches').select('status')
      .eq('source_file', sourceFile).eq('import_batch', batch).maybeSingle()
    if (regErr) {
      throw new Error(`無法確認匯入結果（${commitErr.message}）。請重新整理頁面看資料是否已更新，確認前先不要重傳。`)
    }
    if (reg?.status !== 'active') {
      await abandon()
      throw new Error(`${commitErr.message}（這次的資料沒有被採用，請重新上傳）`)
    }
  }

  // 新批次已生效。刪掉這個檔案「登記為作廢」的批次的資料列；沒清完只是多佔空間，不會被讀到。
  // 不可以用「除了我這一批以外全部刪」：別的分頁或腳本可能正在匯入同一個檔，
  // 它的批次可能還在寫入、甚至已經取代我成為生效批次，那樣刪會把對方的資料刪光。
  onProgress?.(100, '清除舊批次…')
  let cleanupPending = false
  try {
    await deleteBatchRowsByStatus(client, { sourceFile, statuses: ['retired'] })
    await client.rpc('sales_batches_prune')
  } catch { cleanupPending = true }

  // 跨檔名重疊偵測：不同檔名涵蓋同一段日期（例如 new6月 與 znew6月）會重複計算
  let overlapFiles = []
  try {
    const dates = rows.map(r => r.date).sort()
    const { data: ov } = await client
      .from(DB_TABLE)
      .select('source_file')
      .neq('source_file', sourceFile)
      .gte('date', dates[0])
      .lte('date', dates[dates.length - 1])
      .limit(5000)
    overlapFiles = [...new Set((ov || []).map(r => r.source_file))]
  } catch { /* 偵測失敗不影響匯入 */ }

  return { inserted: rows.length, verified: rows.length, overlapFiles, cleanupPending, batch }
}

// ─── Hook ────────────────────────────────────────────────────────────────────
export function useCloudData(user, onDataLoaded, onCostsLoaded) {
  const [syncing,      setSyncing]      = useState(false)
  const [syncStatus,   setSyncStatus]   = useState('')
  const [uploadErrors, setUploadErrors] = useState([])
  const [cloudFiles,   setCloudFiles]   = useState([])

  const onDataLoadedRef  = useRef(onDataLoaded)
  const onCostsLoadedRef = useRef(onCostsLoaded)
  useEffect(() => { onDataLoadedRef.current  = onDataLoaded  }, [onDataLoaded])
  useEffect(() => { onCostsLoadedRef.current = onCostsLoaded }, [onCostsLoaded])

  // 載入的先後順序：每次「從資料庫讀畫面」（開啟時的載入、上傳後的重讀）都取一個新號碼，
  // 較早開始、較晚才完成的那一次不可以把畫面與快取蓋回舊資料。
  const loadSeqRef = useRef(0)

  // ── 登入後初始化 ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!user) return
    if (supabaseReady) {
      loadCloudFiles()
      loadCosts(user.id)
    }
  }, [user?.id])

  const jsonCacheName = (fileName) => fileName + '.rows.json'

  // ── 主要資料載入：優先從 DB，再 fallback Storage ─────────────────────────
  async function loadCloudFiles() {
    const seq = ++loadSeqRef.current
    const live = () => seq === loadSeqRef.current   // false＝之後又有新的載入開始了，這一次的結果作廢
    const emit = (rows, names, opts) => { if (live()) onDataLoadedRef.current?.(rows, names, opts) }
    try {
      setSyncing(true)
      let dbManifest = null   // 生效批次清單；連不上資料庫時維持 null（決定後備載入後要不要寫回資料庫）

      // ① 從 DB 讀取：本地快取先顯示 → 向資料庫要生效批次清單 → 只抓有變的批次
      if (supabaseReady) {
        setSyncStatus('讀取本地快取…')
        const lastManifest = normalizeManifest(await cacheGet(MANIFEST_CACHE_KEY))
        const cachedRows = await loadCachedByManifest(lastManifest)
        if (cachedRows) {
          emit(cachedRows, [], { replace: true })
          setSyncStatus('已載入快取，正在確認資料是否為最新…')
        } else {
          setSyncStatus('從資料庫讀取銷售資料…')
        }

        let manifest = await fetchManifestReconciled()
        if (!live()) return
        dbManifest = manifest

        // 連不上資料庫（或清單讀不到）但有快取 → 先用快取撐著並提示
        if (!manifest && cachedRows) {
          setSyncStatus('⚠️ 無法連線資料庫，目前顯示的是本地快取資料')
          setTimeout(() => setSyncStatus(''), 8000)
          setSyncing(false)
          return
        }

        // 清單與上次相同 → 快取就是最新資料，結束
        if (manifest && cachedRows && manifestSignature(manifest) === manifestSignature(lastManifest)) {
          setSyncStatus(`✓ 已載入 ${cachedRows.length.toLocaleString()} 筆（本地快取，資料為最新）`)
          setTimeout(() => setSyncStatus(''), 4000)
          setSyncing(false)
          return
        }

        if (manifest && manifest.batches.length > 0) {
          try {
            const progress = (d, t) => setSyncStatus(`從資料庫讀取銷售資料…（${d}/${t}）`)
            let res = await loadRowsByManifest(manifest, progress)
            if (res.mismatched.length) {
              // 讀到的筆數與登記不符（多半是舊版程式正在刪資料或剛匯入）：請資料庫對帳，再照新的清單讀一次
              await reconcileBatches()
              const again = await fetchManifest()
              if (again?.batches.length) {
                manifest = again
                dbManifest = again
                res = await loadRowsByManifest(again, progress)
              }
            }
            if (!live()) return
            emit(res.rows, [], { replace: true })
            if (res.mismatched.length) {
              // 不記住這份清單：下次開啟會重新向資料庫確認
              cacheDel(MANIFEST_CACHE_KEY)
              setSyncStatus(`⚠️ 資料庫裡的資料與登記不符（${mismatchText(res.mismatched)}），可能有匯入或刪除正在進行。目前顯示的是實際讀到的資料，請稍後重新整理；若持續出現，請到「工具 → 資料庫管理」檢查。`)
              setTimeout(() => setSyncStatus(''), 15000)
            } else {
              cacheSet(MANIFEST_CACHE_KEY, manifest)
              dropStaleCache(manifest)
              setSyncStatus(res.fetchedBatches
                ? `✓ 已從資料庫載入 ${res.rows.length.toLocaleString()} 筆資料`
                : `✓ 已載入 ${res.rows.length.toLocaleString()} 筆（本地快取，資料為最新）`)
              setTimeout(() => setSyncStatus(''), 4000)
            }
            setSyncing(false)
            return
          } catch (dbErr) {
            console.warn('[loadCloudFiles] DB 讀取失敗:', dbErr.message)
            if (cachedRows) {
              // 已顯示快取，不再走 Storage 蓋掉
              setSyncStatus('⚠️ 資料庫同步失敗，目前顯示的是本地快取資料')
              setTimeout(() => setSyncStatus(''), 8000)
              setSyncing(false)
              return
            }
          }
        } else if (manifest && (manifest.tableHasRows || manifest.pending || manifest.orphan)) {
          // 資料庫有資料，但沒有任何生效的批次（匯入進行中、或等待資料庫確認採用）。
          // 不能當成「沒有資料」：有快取就維持顯示並提示；沒有快取才往下讀雲端檔案（只顯示、不寫回）。
          if (cachedRows) {
            setSyncStatus('⚠️ 資料庫的資料正在更新中，目前顯示的是本地快取資料；請稍後重新整理')
            setTimeout(() => setSyncStatus(''), 10000)
            setSyncing(false)
            return
          }
        } else if (manifest && cachedRows) {
          // 資料庫確定是空的，本機卻還有快取：資料已被刪除，畫面與快取一併清掉
          emit([], [], { replace: true })
          cacheDel(MANIFEST_CACHE_KEY)
          dropStaleCache(manifest)
        }
      }

      // ② fallback：從 Storage 載入（並在成功後將資料同步至 DB）
      setSyncStatus('讀取雲端檔案清單…')

      const { data: files, error } = await storageReader.storage
        .from(STORAGE_BUCKET)
        .list(SHARED_FOLDER, { limit: 200, sortBy: { column: 'created_at', order: 'asc' } })

      if (error) throw error

      const validFiles = (files || []).filter(
        f => f.name && f.name !== '.emptyFolderPlaceholder' && !f.name.endsWith('/')
      )

      if (!validFiles.length) {
        setSyncing(false); setSyncStatus(''); return
      }

      const jsonCacheSet = new Set(
        validFiles.filter(f => f.name.endsWith('.rows.json')).map(f => f.name)
      )
      const excelFiles = validFiles.filter(f => !f.name.endsWith('.rows.json'))

      setCloudFiles(excelFiles.map(f => ({ name: f.name, path: sharedPath(f.name) })))

      let storageFallbackOnly = false   // 後備載入但沒有寫回資料庫（資料庫有資料、只是這次讀不到）
      const allRows = []
      const perFile = []            // 每個檔案各自的資料列，供背景同步至 DB（依 source_file 冪等）
      const failedFiles = []
      const loadedFileNames = []

      for (let i = 0; i < excelFiles.length; i++) {
        const f = excelFiles[i]
        setSyncStatus(`載入 ${f.name}（${i + 1}/${excelFiles.length}）…`)
        try {
          const cacheFile = jsonCacheName(f.name)

          if (jsonCacheSet.has(cacheFile)) {
            const { data: blob, error: dlErr } = await storageReader.storage
              .from(STORAGE_BUCKET).download(sharedPath(cacheFile))
            if (dlErr) throw new Error(dlErr.message)
            const rows = JSON.parse(await blob.text())
            if (!rows?.length) throw new Error('快取資料為空')
            for (const r of rows) allRows.push(r)
            perFile.push({ name: f.name, rows })
            loadedFileNames.push(f.name)
          } else {
            const { data: blob, error: dlErr } = await storageReader.storage
              .from(STORAGE_BUCKET).download(sharedPath(f.name))
            if (dlErr) throw new Error(dlErr.message || '下載失敗')
            if (!blob) throw new Error('下載內容為空')

            const file = new File([blob], f.name)
            const result = await processExcelFile(file)
            if (!result?.rows?.length) throw new Error('檔案無可解析的資料列')
            for (const r of result.rows) allRows.push(r)
            perFile.push({ name: f.name, rows: result.rows })
            loadedFileNames.push(f.name)
          }
        } catch (e) {
          failedFiles.push({ name: f.name, reason: e.message })
        }
      }

      if (!live()) return
      if (allRows.length) {
        emit(allRows, loadedFileNames)

        // 將 Storage 資料同步至 DB（背景執行，不阻塞 UI），每個檔案各自冪等匯入。
        // 只在資料庫確定是空的時候做；資料庫有資料但這次讀取失敗時不可重匯（見 utils/salesSync.js）
        if (shouldSyncStorageToDb(dbManifest)) {
          ;(async () => {
            for (const pf of perFile) {
              try { await importRowsToDb(pf.rows, pf.name) }
              catch (e) { console.warn(`[loadCloudFiles] 同步 ${pf.name} 至 DB 失敗:`, e.message) }
            }
          })()
        } else {
          storageFallbackOnly = true
        }
      }

      if (failedFiles.length) {
        const failMsg = failedFiles.map(f => `${f.name}（${f.reason}）`).join('、')
        setSyncStatus(`⚠️ ${failedFiles.length} 個檔案載入失敗：${failMsg}`)
        setTimeout(() => setSyncStatus(''), 10000)
      } else if (allRows.length && storageFallbackOnly) {
        setSyncStatus(`⚠️ 資料庫暫時讀不到，目前顯示雲端檔案的 ${allRows.length.toLocaleString()} 筆資料（未寫回資料庫）；稍後重新整理即可`)
        setTimeout(() => setSyncStatus(''), 10000)
      } else if (allRows.length) {
        setSyncStatus(`✓ 已從雲端載入 ${allRows.length.toLocaleString()} 筆資料`)
        setTimeout(() => setSyncStatus(''), 4000)
      } else {
        setSyncStatus('⚠️ 雲端有檔案但全部無法解析，請重新上傳')
        setTimeout(() => setSyncStatus(''), 8000)
      }
    } catch (e) {
      if (!live()) return
      setSyncStatus(`⚠️ 資料載入失敗：${e.message || '請確認網路連線'}`)
      setTimeout(() => setSyncStatus(''), 6000)
    } finally {
      if (live()) setSyncing(false)
    }
  }

  // ── 以資料庫目前的生效批次重讀畫面（匯入後用；只抓本機沒有的批次）──────────
  // 讀不到（或資料庫沒有任何生效批次）就維持原畫面，回傳 false；成功回傳當時的生效批次清單。
  // keepHistory：不清掉「上傳記錄」清單。
  // allowEmpty（整檔刪除後用）：資料庫回報「沒有任何生效批次」時把畫面清空並回傳清單，而不是維持原畫面。
  async function refreshFromDb({ allowEmpty = false } = {}) {
    const seq = ++loadSeqRef.current   // 這之前開始、還沒跑完的載入一律作廢
    try {
      const manifest = await fetchManifestReconciled()
      if (!manifest) return false
      if (!manifest.batches.length) {
        if (!allowEmpty) return false
        if (seq !== loadSeqRef.current) return manifest
        onDataLoadedRef.current?.([], [], { replace: true, keepHistory: true })
        cacheDel(MANIFEST_CACHE_KEY)
        dropStaleCache(manifest)
        return manifest
      }
      const res = await loadRowsByManifest(manifest)
      if (seq !== loadSeqRef.current) return manifest   // 又有更新的載入開始了，畫面交給它
      onDataLoadedRef.current?.(res.rows, [], { replace: true, keepHistory: true })
      if (res.mismatched.length) cacheDel(MANIFEST_CACHE_KEY)
      else { cacheSet(MANIFEST_CACHE_KEY, manifest); dropStaleCache(manifest) }
      return manifest
    } catch { return false }
  }

  // ── 載入成本 ─────────────────────────────────────────────────────────────
  async function loadCosts(uid) {
    try {
      const { data, error } = await supabase
        .from('user_costs')
        .select('costs')
        .eq('user_id', uid)
        .maybeSingle()

      if (error) throw error
      if (data?.costs && Object.keys(data.costs).length > 0) {
        localStorage.setItem(LS_COSTS, JSON.stringify(data.costs))
        onCostsLoadedRef.current?.(data.costs)
      }
    } catch { /* 靜默失敗，保留本地成本 */ }
  }

  // ── 上傳銷售 Excel：Storage + DB 同時寫入 ───────────────────────────────
  const uploadSalesFile = useCallback(async (file, rows) => {
    if (!user) return

    if (!supabaseReady) {
      setSyncStatus('✓ 示範模式：資料已載入（未同步雲端）')
      setTimeout(() => setSyncStatus(''), 3000)
      return
    }

    setUploadErrors(prev => prev.filter(e => e.name !== file.name))

    try {
      setSyncing(true)
      setSyncStatus(`正在上傳 ${file.name}…`)

      // ① 寫入 DB（主要儲存）─ 檔案層級冪等 + 寫入後驗證筆數
      //    DB 是主要資料來源，寫入失敗必須「明確報錯並中止」，不可假裝成功後
      //    留下殘缺資料（這正是先前金額憑空消失的根源）。
      let dbMsg = ''
      let overlapWarn = null
      let dbChanged = false
      let myBatch = null
      if (rows?.length) {
        setSyncStatus(`寫入資料庫（${rows.length.toLocaleString()} 筆）…`)
        const { verified, overlapFiles, cleanupPending, batch } = await importRowsToDb(rows, file.name,
          (pct, note) => setSyncStatus(note ? `寫入完成，${note}` : `寫入資料庫 ${pct}%（${rows.length.toLocaleString()} 筆）…`)
        )   // 失敗會 throw → 進 catch 明確報錯
        dbMsg = `DB ✓ ${verified.toLocaleString()} 筆${cleanupPending ? '；舊批次的資料列還沒刪完（不會被讀到）' : ''}`
        dbChanged = true
        myBatch = batch
        if (overlapFiles?.length) {
          overlapWarn = `⚠️ 「${file.name}」與既有檔案日期重疊：${overlapFiles.join('、')}——同期間會重複計算！若新檔已涵蓋舊檔內容，請到檔案管理刪除舊檔。`
        }
      }

      // ② 上傳至 Storage（備份）
      const path = sharedPath(file.name)
      const { error: storageErr } = await storageReader.storage
        .from(STORAGE_BUCKET)
        .upload(path, file, { upsert: true })

      if (!storageErr) {
        setCloudFiles(prev => {
          const filtered = prev.filter(f => f.name !== file.name)
          return [...filtered, { name: file.name, path }]
        })

        // 同時存 JSON 快取
        if (rows?.length) {
          try {
            const jsonBlob = new Blob([JSON.stringify(rows)], { type: 'application/json' })
            await storageReader.storage
              .from(STORAGE_BUCKET)
              .upload(sharedPath(jsonCacheName(file.name)), jsonBlob, { upsert: true })
          } catch { /* JSON 快取失敗不影響主流程 */ }
        }
      }

      // 畫面改以資料庫為準：上傳當下畫面是「原有資料＋新檔」合併出來的，重傳同一個檔時會暫時多算一份
      const refreshed = dbChanged ? await refreshFromDb() : true
      const staleNote = refreshed ? '' : '。畫面還沒依資料庫更新，數字可能暫時多算，請重新整理頁面'

      // 同一時間有另一個上傳（別的分頁、裝置或腳本）也匯入了這個檔名，而且比這次晚生效：
      // 資料庫採用的是對方那一批，這次寫入的資料已被取代。畫面顯示的是目前生效的資料。
      const nowActive = refreshed && refreshed !== true ? refreshed.batches.find(b => b.source_file === file.name) : null
      if (myBatch != null && nowActive && nowActive.import_batch !== myBatch) {
        setSyncStatus(`⚠️ ${file.name} 已寫入，但同一時間另一個上傳也匯入了這個檔名並取代了它；畫面顯示的是目前生效的那一份（${nowActive.row_count.toLocaleString()} 筆）`)
        setTimeout(() => setSyncStatus(''), 12000)
      } else if (overlapWarn) {
        setUploadErrors(prev => [...prev.filter(x => x.name !== file.name + '_overlap'), { name: file.name + '_overlap', reason: overlapWarn }])
        setSyncStatus(`✓ ${file.name} 已同步（${dbMsg}），但偵測到日期重疊，請看警告${staleNote}`)
        setTimeout(() => setSyncStatus(''), 10000)
      } else {
        setSyncStatus(`✓ ${file.name} 已同步（${dbMsg}）${staleNote}`)
        setTimeout(() => setSyncStatus(''), refreshed ? 3000 : 10000)
      }
    } catch (e) {
      const rawMsg = e.message || '請確認網路連線'
      const errMsg = rawMsg.includes('Bucket not found') || rawMsg.includes('bucket')
        ? 'BUCKET_NOT_FOUND'
        : rawMsg
      setUploadErrors(prev => [...prev.filter(x => x.name !== file.name), { name: file.name, reason: errMsg }])
      // 上傳沒有成功：畫面上已經併入的新檔資料並不在資料庫裡，改回資料庫實際的內容
      const refreshed = await refreshFromDb()
      setSyncStatus(refreshed
        ? `⚠️ ${file.name} 上傳失敗（畫面已改回資料庫實際的內容）`
        : `⚠️ ${file.name} 上傳失敗。畫面上仍包含這個檔案尚未存進資料庫的資料，請重新整理頁面`)
      setTimeout(() => setSyncStatus(''), refreshed ? 5000 : 12000)
    } finally {
      setSyncing(false)
    }
  }, [user])

  // ── 刪除雲端檔案：資料庫裡這個檔案的銷售資料＋Storage 備份檔一起刪（與資料庫管理頁的「刪除」同一套）──
  // 回傳 { leftover, storageError, refreshed }；作廢這一步失敗會 throw（什麼都沒刪）。
  const deleteCloudFile = useCallback(async (fileName) => {
    if (!user || !supabaseReady) return null
    const res = await deleteSalesFile(dbClient(), fileName, { storageClient: storageReader, bucket: STORAGE_BUCKET })
    if (!res.storageError) setCloudFiles(prev => prev.filter(f => f.name !== fileName))
    await cacheDel(MANIFEST_CACHE_KEY)
    const refreshed = await refreshFromDb({ allowEmpty: true })
    return { ...res, refreshed: !!refreshed }
  }, [user])

  // ── 儲存成本 ─────────────────────────────────────────────────────────────
  const saveCosts = useCallback(async (costs) => {
    localStorage.setItem(LS_COSTS, JSON.stringify(costs))
    if (!user || !supabaseReady) return
    try {
      await supabase
        .from('user_costs')
        .upsert(
          { user_id: user.id, costs, updated_at: new Date().toISOString() },
          { onConflict: 'user_id' }
        )
    } catch { /* 靜默失敗 */ }
  }, [user])

  // ── 依指定路徑還原（備份還原用） ─────────────────────────────────────────
  const loadSpecificFiles = useCallback(async (filePaths) => {
    if (!filePaths?.length || !supabaseReady) return { rows: [], fileNames: [] }

    cacheDel(MANIFEST_CACHE_KEY)   // 還原後畫面不是資料庫的內容；下次開啟重新向資料庫確認，不直接秒開快取
    setSyncing(true)
    setSyncStatus(`正在還原 ${filePaths.length} 個檔案…`)

    const allRows = []
    const fileNames = []

    for (const path of filePaths) {
      try {
        const { data: blob, error } = await storageReader.storage
          .from(STORAGE_BUCKET)
          .download(path)
        if (error || !blob) continue

        const fileName = path.split('/').pop()
        const file = new File([blob], fileName)
        const result = await processExcelFile(file)
        if (result?.rows?.length) {
          for (const r of result.rows) allRows.push(r)
          fileNames.push(fileName)
        }
      } catch { /* 單一檔案失敗不影響其他 */ }
    }

    setSyncStatus(allRows.length
      ? `✓ 已還原 ${allRows.length.toLocaleString()} 筆資料`
      : '還原完成（無可讀取的資料）')
    setTimeout(() => setSyncStatus(''), 4000)
    setSyncing(false)

    return { rows: allRows, fileNames }
  }, [])

  return {
    syncing,
    syncStatus,
    uploadErrors,
    cloudFiles,
    uploadSalesFile,
    deleteCloudFile,
    saveCosts,
    loadSpecificFiles,
  }
}

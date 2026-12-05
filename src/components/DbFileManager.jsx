import { useState, useEffect, useCallback } from 'react'
import { supabase, supabaseAdmin } from '../config/supabase'
import { cacheDel } from '../utils/salesCache'
import { MANIFEST_CACHE_KEY } from '../utils/salesBatches'
import { deleteSalesChunked, deleteBatchRowsByStatus, deleteSalesFile } from '../utils/salesDelete'
import DataHealthPanel from './DataHealthPanel'

/**
 * 資料庫資料管理 — 顯示 sales_data 實際內容（依檔案分組），可刪除；下方附「資料健檢」區塊
 * ・每列：檔名、筆數、日期範圍、金額、批次數
 * ・儀表板只讀每個檔案「生效」的那一個批次（資料庫 sales_batches 登記）；批次數 > 1 代表還有
 *   沒刪掉的其他批次資料列（上傳中斷、舊批次沒清完）→「清理」保留生效批次、刪除其餘
 * ・整檔刪除：先在登記表作廢（儀表板立刻不再讀到），再分段刪資料列（id 區間循環，逾時自動縮小區間重試）
 * ・新增資料＝上方「＋新增檔案」上傳（上傳會自動寫入資料庫）
 */
const fmtW = v => {
  if (v == null) return '—'
  if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 億'
  if (v >= 1e4) return (v / 1e4).toFixed(0) + ' 萬'
  return Math.round(v).toLocaleString()
}
const STORAGE_BUCKET = 'sales-files'

const batchDetail = (f) => (Array.isArray(f.batch_detail) ? f.batch_detail : [])
const batchRowsLabel = (b) => `${Number(b.rows).toLocaleString()} 筆${Number(b.batch) > 0 ? '' : '（未標記批次）'}　${b.min_date} ~ ${b.max_date}`
const STALE_PENDING_MS = 60 * 60 * 1000   // 「寫入中」超過這麼久的批次視為中斷的匯入

/**
 * 清理計畫：依登記表「當下」的狀態決定每個批次的去留（reg＝這個檔案在 sales_batches 的所有登記列）。
 *   生效 → 保留；作廢、來路不明 → 刪除；寫入中超過 1 小時 → 視為中斷的匯入，刪除；
 *   寫入中不到 1 小時 → 可能有人正在匯入，略過；未標記批次（沒有批次編號的舊資料）→ 刪除。
 * 沒有生效批次就不清理（valid=false）：那代表匯入進行中、或資料庫還在確認要採用哪一批。
 */
export function cleanupPlan(f, reg, now = Date.now()) {
  const detail = batchDetail(f)
  const rowsOf = (batch) => detail.find(b => Number(b.batch) === Number(batch))
  const items = (reg || []).map(r => {
    const d = rowsOf(r.import_batch)
    const stale = r.status === 'pending' && now - new Date(r.created_at).getTime() > STALE_PENDING_MS
    const action = r.status === 'active' ? 'keep'
      : r.status === 'retired' || r.status === 'orphan' ? 'delete'
      : stale ? 'abort' : 'skip'
    return { batch: Number(r.import_batch), status: r.status, action, rows: d ? Number(d.rows) : Number(r.row_count) || 0, min_date: d?.min_date, max_date: d?.max_date }
  })
  const unmarked = rowsOf(0)
  if (unmarked) items.push({ batch: 0, status: 'unmarked', action: 'delete', rows: Number(unmarked.rows), min_date: unmarked.min_date, max_date: unmarked.max_date })
  const kept = items.find(i => i.action === 'keep')
  const removing = items.filter(i => i.action === 'delete' || i.action === 'abort')
  return { items, valid: !!kept, kept, removing, removeRows: removing.reduce((n, i) => n + i.rows, 0) }
}
const ACTION_LABEL = { keep: '✔ 保留（生效中）', delete: '✖ 刪除', abort: '✖ 刪除（中斷超過 1 小時的匯入）', skip: '－ 略過（可能正在匯入）' }
const planLine = (i) => `${ACTION_LABEL[i.action]}　${i.rows.toLocaleString()} 筆${i.status === 'unmarked' ? '（未標記批次）' : ''}${i.min_date ? `　${i.min_date} ~ ${i.max_date}` : ''}`

export default function DbFileManager({ canManage = true, client: clientProp = null }) {
  const [files, setFiles] = useState(null)   // null = 載入中
  const [busy, setBusy] = useState(null)     // 檔名 = 該列操作中
  const [msg, setMsg] = useState(null)
  const [loadFailed, setLoadFailed] = useState(false)   // 清單讀取失敗：資料庫內容不明，不可顯示成「沒有資料」
  const [activeByFile, setActiveByFile] = useState({})  // 檔名 → 生效批次編號（讀不到登記表時為空物件）
  const [healthVer, setHealthVer] = useState(0)         // 遞增 → 下方健檢區塊重新檢查
  const client = clientProp || supabaseAdmin || supabase

  const load = useCallback(async () => {
    if (!client) { setFiles([]); return }
    const { data, error } = await client.rpc('get_sales_files')
    if (error) {
      const busyDb = /timeout|timed out|canceling statement/i.test(String(error.message || ''))
      setMsg({ ok: false, text: '讀取失敗：' + error.message + (busyDb ? '（資料庫正忙，請稍等幾秒再按「重新整理清單」）' : '') })
      setLoadFailed(true)
      setFiles([]); return
    }
    // 先請資料庫把登記表對回實況（舊版程式寫入或刪除過資料時才會有變動），再讀各檔案的生效批次
    let active = {}
    try {
      await client.rpc('sales_batches_reconcile')
      const { data: reg, error: regErr } = await client.from('sales_batches').select('source_file,import_batch').eq('status', 'active')
      if (!regErr) active = Object.fromEntries((reg || []).map(r => [r.source_file, r.import_batch]))
    } catch { /* 讀不到登記表：清理功能會拒絕執行 */ }
    setActiveByFile(active)
    setLoadFailed(false)
    setMsg(m => (m && !m.ok ? null : m))
    setFiles(data || [])
  }, [client])

  useEffect(() => { load() }, [load])

  const afterChange = async () => {
    await cacheDel(MANIFEST_CACHE_KEY)   // 下次開啟不直接秒開快取，先向資料庫確認
    await load()
    setHealthVer(v => v + 1)
  }
  const reloadAll = async () => { await load(); setHealthVer(v => v + 1) }
  // 健檢區塊按「立即整理」之後：清單重讀（健檢區塊自己會重新檢查）
  const afterHousekeeping = async () => { await cacheDel(MANIFEST_CACHE_KEY); await load() }

  // 刪除整個檔案的資料庫資料（＋順手刪 Storage 同名檔與快取）
  const handleDelete = async (f) => {
    if (!window.confirm(`確定從資料庫刪除「${f.source_file}」的 ${Number(f.rows).toLocaleString()} 筆資料？\n（無法復原；雲端同名備份檔也會一併刪除）`)) return
    if (!window.confirm(`再次確認：真的要刪除「${f.source_file}」？`)) return
    setBusy(f.source_file); setMsg(null)
    try {
      // 先作廢（這一步成功，儀表板就不會再讀到這個檔案；之後資料列刪得慢或沒刪完都不影響畫面），
      // 再刪「登記為作廢」的批次與未標記的舊資料列（不整檔一刀刪：作廢之後若別的裝置剛好匯入了同名檔案，
      // 那個新批次不該被這裡刪掉），最後刪雲端備份檔。與上傳記錄的「刪除」是同一個函式。
      const { leftover, storageError } = await deleteSalesFile(client, f.source_file, { storageClient: client, bucket: STORAGE_BUCKET })
      await afterChange()
      const backupNote = storageError ? `雲端備份檔沒刪掉（${storageError}），可再按一次「刪除」。` : ''
      setMsg(leftover
        ? { ok: true, text: `「${f.source_file}」已從儀表板移除。資料庫裡還有一部分資料列沒刪完（不會再被讀到），每晚的自動整理會清掉，也可以按下方的「立即整理」。${backupNote}` }
        : { ok: true, text: `已刪除「${f.source_file}」。重新整理頁面後圖表就會更新。${backupNote}` })
    } catch (e) {
      setMsg({ ok: false, text: `刪除失敗：${e.message}` })
    } finally { setBusy(null) }
  }

  // 清理：保留生效批次（儀表板正在讀的那一批），刪除作廢／來路不明／中斷的批次與未標記的資料列。
  // 哪一批生效、哪些可以刪，一律在按下的當下向資料庫確認——畫面上的清單可能是幾分鐘前讀的，
  // 這段時間別的裝置可能已經匯入了新批次。刪除時也是指名刪「登記為可刪」的批次，不用「保留某一批、其餘全刪」。
  const handleDedup = async (f) => {
    setBusy(f.source_file); setMsg(null)
    try {
      try { await client.rpc('sales_batches_reconcile') } catch { /* 對帳失敗就以登記表現況為準 */ }
      const { data: reg, error: regErr } = await client.from('sales_batches')
        .select('import_batch,status,row_count,created_at').eq('source_file', f.source_file)
      if (regErr) throw new Error(regErr.message)
      // 各批次的筆數與日期範圍也重讀一次，確認框才會列出畫面載入之後才出現的批次；讀不到就用畫面上的
      let current = f
      try {
        const { data: latest, error: listErr } = await client.rpc('get_sales_files')
        if (!listErr) current = (latest || []).find(x => x.source_file === f.source_file) || f
      } catch { /* 用畫面上的清單 */ }
      const plan = cleanupPlan(current, reg)
      if (!plan.valid) {
        setMsg({ ok: false, text: `「${f.source_file}」目前沒有生效的批次（可能有匯入正在進行，或資料庫還在確認要採用哪一批：${batchDetail(f).map(batchRowsLabel).join('；') || '無明細'}），沒有執行清理。請稍後按「重新整理清單」再試。` })
        return
      }
      if (!plan.removing.length) {
        await load()
        setMsg({ ok: true, text: `「${f.source_file}」沒有可以清理的資料${plan.items.some(i => i.action === 'skip') ? '（有一個批次可能正在匯入，先不動）' : ''}。` })
        return
      }
      const lines = plan.items.map(planLine).join('\n')
      if (!window.confirm(`「${f.source_file}」的清理內容（依資料庫目前的登記）：\n\n${lines}\n\n共刪 ${plan.removeRows.toLocaleString()} 筆，生效中的批次不受影響。確定執行？`)) return
      // 中斷的匯入：資料庫確認它是從「寫入中」被作廢，才會進到下面的刪除
      for (const i of plan.items.filter(x => x.action === 'abort')) {
        await client.rpc('sales_batch_abort', { p_file: f.source_file, p_batch: i.batch })
      }
      await deleteBatchRowsByStatus(client, { sourceFile: f.source_file, statuses: ['retired', 'orphan'] })
      if (plan.items.some(i => i.status === 'unmarked')) await deleteSalesChunked(client, f.source_file, { eqBatch: null })
      try { await client.rpc('sales_batches_prune') } catch { /* 登記表稍後會自動整理 */ }
      await afterChange()
      setMsg({ ok: true, text: `已清理「${f.source_file}」生效批次以外的資料。` })
    } catch (e) {
      try { await load() } catch { /* 清單重讀失敗不影響訊息 */ }
      setMsg({ ok: false, text: `清理失敗：${e.message}（已刪除的部分不影響生效中的批次，可再按一次繼續）` })
    } finally { setBusy(null) }
  }

  const totalRows = (files || []).reduce((s, f) => s + Number(f.rows), 0)
  const hasDup = (files || []).some(f => Number(f.batches) > 1)

  return (
    <>
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5 mb-5">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
        <div>
          <h3 className="text-base font-bold text-gray-800 dark:text-gray-100">🗃️ 資料庫資料管理（sales_data）</h3>
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
            資料庫實際儲存的銷售資料，{loadFailed ? '筆數讀取失敗（不是 0 筆）' : `共 ${totalRows.toLocaleString()} 筆`}。新增資料請用上方「＋新增檔案」上傳（會自動寫入資料庫）
          </p>
        </div>
        <button onClick={reloadAll}
          className="text-xs px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700">
          🔄 重新整理清單
        </button>
      </div>

      {msg && (
        <div className={`mt-2 px-3 py-2 rounded-xl text-sm border ${msg.ok
          ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-700 text-green-700 dark:text-green-400'
          : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700 text-red-600 dark:text-red-400'}`}>
          {msg.ok ? '✓ ' : '✕ '}{msg.text}
        </div>
      )}
      {hasDup && (
        <div className="mt-2 px-3 py-2 rounded-xl text-sm bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700 text-red-600 dark:text-red-400 font-semibold">
          ⚠️ 有檔案留著生效批次以外的資料列。儀表板、「AI 直查明細」、月報與週報都只讀生效批次，金額不受影響；這些資料列只是佔空間——可按該列的「清理」，作廢批次的部分每晚也會自動刪除
        </div>
      )}

      <div className="overflow-x-auto mt-3">
        {files == null ? (
          <p className="text-sm text-gray-400 py-6 text-center">載入中…</p>
        ) : loadFailed ? (
          <p className="text-sm text-amber-600 dark:text-amber-400 py-6 text-center font-semibold">清單讀取失敗，資料庫裡的資料都還在。請不要重新上傳檔案，稍等幾秒後按「重新整理清單」。</p>
        ) : !files.length ? (
          <p className="text-sm text-gray-400 py-6 text-center">資料庫目前沒有銷售資料，請上傳檔案</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-gray-400 dark:text-gray-500 uppercase border-b border-gray-100 dark:border-gray-700">
                <th className="text-left  py-2 pr-2">檔案</th>
                <th className="text-right py-2 px-2">筆數</th>
                <th className="text-center py-2 px-2">日期範圍</th>
                <th className="text-right py-2 px-2">金額(小計)</th>
                <th className="text-center py-2 px-2">批次</th>
                {canManage && <th className="text-right py-2 pl-2">操作</th>}
              </tr>
            </thead>
            <tbody>
              {files.map(f => {
                const dup = Number(f.batches) > 1
                const working = busy === f.source_file
                return (
                  <tr key={f.source_file} className={`border-b border-gray-50 dark:border-gray-700/50 ${dup ? 'bg-red-50/50 dark:bg-red-900/10' : ''}`}>
                    <td className="py-2.5 pr-2 font-semibold text-gray-700 dark:text-gray-200 max-w-[240px] break-words" title={f.source_file}>{f.source_file}</td>
                    <td className="py-2.5 px-2 text-right font-mono text-gray-600 dark:text-gray-300">{Number(f.rows).toLocaleString()}</td>
                    <td className="py-2.5 px-2 text-center text-xs text-gray-500 dark:text-gray-400">{f.min_date} ~ {f.max_date}</td>
                    <td className="py-2.5 px-2 text-right font-mono text-gray-600 dark:text-gray-300">{fmtW(Number(f.subtotal))}</td>
                    <td className="py-2.5 px-2 text-center">
                      {dup
                        ? <span className="text-xs px-2 py-0.5 rounded-full font-bold bg-red-100 text-red-600 dark:bg-red-900/40 dark:text-red-400"
                            title={batchDetail(f).map(b => `${Number(b.batch) === Number(activeByFile[f.source_file]) ? '生效中 ' : ''}${batchRowsLabel(b)}`).join('｜')}>⚠️ {f.batches} 份</span>
                        : <span className="text-xs text-gray-400">1</span>}
                    </td>
                    {canManage && (
                      <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                        {dup && (
                          <button onClick={() => handleDedup(f)} disabled={working}
                            className="text-xs px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-bold mr-1.5">
                            {working ? '處理中…' : '🧹 清理'}
                          </button>
                        )}
                        <button onClick={() => handleDelete(f)} disabled={working}
                          className="text-xs px-2.5 py-1 rounded-lg border border-red-200 dark:border-red-700/50 text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 disabled:opacity-50">
                          {working ? '…' : '🗑 刪除'}
                        </button>
                      </td>
                    )}
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>
      <p className="text-xs text-gray-400 dark:text-gray-500 mt-2">
        刪除/清理後，<span className="font-semibold">重新整理頁面</span>即可看到更新後的圖表（本地快取會自動作廢）。
      </p>
    </div>
    <DataHealthPanel client={client} canManage={canManage} version={healthVer} onCleaned={afterHousekeeping} />
    </>
  )
}

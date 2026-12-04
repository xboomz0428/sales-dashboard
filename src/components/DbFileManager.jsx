import { useState, useEffect, useCallback } from 'react'
import { supabase, supabaseAdmin } from '../config/supabase'
import { cacheDel, SALES_CACHE_KEY } from '../utils/salesCache'
import { deleteSalesChunked } from '../utils/salesDelete'

/**
 * 資料庫資料管理 — 顯示 sales_data 實際內容（依檔案分組），可刪除
 * ・每列：檔名、筆數、日期範圍、金額、批次數
 * ・批次數 > 1 = 上傳中斷留下的重複資料 → 紅色警示＋「清理重複」保留筆數最多的批次（同筆數取最新）
 *   不保留「最新批次」：中斷留下的最新批次可能是殘缺的，保留它會刪掉完整的那批
 * ・刪除採分段刪（id 區間循環，逾時自動縮小區間重試）
 * ・新增資料＝上方「＋新增檔案」上傳（上傳會自動寫入資料庫）
 */
const fmtW = v => {
  if (v == null) return '—'
  if (v >= 1e8) return (v / 1e8).toFixed(2) + ' 億'
  if (v >= 1e4) return (v / 1e4).toFixed(0) + ' 萬'
  return Math.round(v).toLocaleString()
}
const STORAGE_BUCKET = 'sales-files'

/**
 * 清理重複時要保留的批次與各批次明細。
 * 函式有回 keep_batch 欄位就以它為準——null 代表資料庫端判斷不出哪一批才完整（例如未標記批次的列比任何批次都多），不可自動清理；
 * 只有舊版函式（沒有 keep_batch 欄位）才退回 latest_batch。批次 0＝未標記批次，不是可保留的對象。
 */
function dedupPlan(f) {
  const keep = 'keep_batch' in f ? f.keep_batch : f.latest_batch
  const valid = keep != null && Number(keep) > 0
  const detail = Array.isArray(f.batch_detail) ? f.batch_detail : []
  const kept = valid ? detail.find(b => Number(b.batch) === Number(keep)) : null
  const removeRows = valid ? detail.filter(b => Number(b.batch) !== Number(keep)).reduce((n, b) => n + Number(b.rows), 0) : 0
  // 保留的批次若沒涵蓋全部日期範圍，代表被刪的批次裡有它沒有的資料
  const gap = !!kept && (String(kept.min_date) > String(f.min_date) || String(kept.max_date) < String(f.max_date))
  return { keep, valid, detail, kept, removeRows, gap }
}
const batchRowsLabel = (b) => `${Number(b.rows).toLocaleString()} 筆${Number(b.batch) > 0 ? '' : '（未標記批次）'}　${b.min_date} ~ ${b.max_date}`

export default function DbFileManager({ canManage = true, client: clientProp = null }) {
  const [files, setFiles] = useState(null)   // null = 載入中
  const [busy, setBusy] = useState(null)     // 檔名 = 該列操作中
  const [msg, setMsg] = useState(null)
  const [loadFailed, setLoadFailed] = useState(false)   // 清單讀取失敗：資料庫內容不明，不可顯示成「沒有資料」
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
    setLoadFailed(false)
    setMsg(m => (m && !m.ok ? null : m))
    setFiles(data || [])
  }, [client])

  useEffect(() => { load() }, [load])

  const afterChange = async () => {
    await cacheDel(SALES_CACHE_KEY)
    await load()
  }

  // 刪除整個檔案的資料庫資料（＋順手刪 Storage 同名檔與快取）
  const handleDelete = async (f) => {
    if (!window.confirm(`確定從資料庫刪除「${f.source_file}」的 ${Number(f.rows).toLocaleString()} 筆資料？\n（無法復原；雲端同名備份檔也會一併刪除）`)) return
    if (!window.confirm(`再次確認：真的要刪除「${f.source_file}」？`)) return
    setBusy(f.source_file); setMsg(null)
    try {
      await deleteSalesChunked(client, f.source_file, {})
      try {
        await client.storage.from(STORAGE_BUCKET).remove([
          `shared/${f.source_file}`, `shared/${f.source_file}.rows.json`,
        ])
      } catch { /* Storage 沒有同名檔就算了 */ }
      await afterChange()
      setMsg({ ok: true, text: `已刪除「${f.source_file}」。重新整理頁面後圖表就會更新。` })
    } catch (e) {
      setMsg({ ok: false, text: `刪除失敗：${e.message}` })
    } finally { setBusy(null) }
  }

  // 清理重複批次：保留筆數最多的批次（同筆數取最新），其餘刪除
  const handleDedup = async (f) => {
    const { keep, valid, detail, removeRows, gap } = dedupPlan(f)
    if (!valid) {
      setMsg({ ok: false, text: `「${f.source_file}」無法自動判斷要保留哪個批次（含未標記批次的資料：${detail.map(batchRowsLabel).join('；') || '無明細'}），沒有執行清理。請先確認哪一批才是完整資料。` })
      return
    }
    const lines = detail.map(b => `${Number(b.batch) === Number(keep) ? '✔ 保留' : '✖ 刪除'}　${batchRowsLabel(b)}`).join('\n')
    const warn = gap ? '\n\n⚠ 保留的批次沒有涵蓋全部日期範圍，被刪除的批次裡可能有它沒有的資料。請先確認再執行。' : ''
    if (!window.confirm(`「${f.source_file}」有 ${f.batches} 個批次（重複資料）。\n清理後保留筆數最多的一批（同筆數取最新），其餘刪除${removeRows ? `，共刪 ${removeRows.toLocaleString()} 筆` : ''}：\n\n${lines}${warn}\n\n確定執行？`)) return
    setBusy(f.source_file); setMsg(null)
    try {
      await deleteSalesChunked(client, f.source_file, { keepBatch: keep })
      await afterChange()
      setMsg({ ok: true, text: `已清理「${f.source_file}」的重複批次。重新整理頁面後圖表就會更新。` })
    } catch (e) {
      try { await load() } catch { /* 清單重讀失敗不影響訊息 */ }
      setMsg({ ok: false, text: `清理失敗：${e.message}（已刪除的部分不影響保留的批次，可再按一次繼續）` })
    } finally { setBusy(null) }
  }

  const totalRows = (files || []).reduce((s, f) => s + Number(f.rows), 0)
  const hasDup = (files || []).some(f => Number(f.batches) > 1)

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5 mb-5">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
        <div>
          <h3 className="text-base font-bold text-gray-800 dark:text-gray-100">🗃️ 資料庫資料管理（sales_data）</h3>
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
            資料庫實際儲存的銷售資料，{loadFailed ? '筆數讀取失敗（不是 0 筆）' : `共 ${totalRows.toLocaleString()} 筆`}。新增資料請用上方「＋新增檔案」上傳（會自動寫入資料庫）
          </p>
        </div>
        <button onClick={load}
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
          ⚠️ 偵測到重複批次（同檔案存了多份，金額會灌水）——請按該列的「清理重複」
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
                            title={dedupPlan(f).detail.map(batchRowsLabel).join('｜')}>⚠️ {f.batches} 份</span>
                        : <span className="text-xs text-gray-400">1</span>}
                    </td>
                    {canManage && (
                      <td className="py-2.5 pl-2 text-right whitespace-nowrap">
                        {dup && (
                          <button onClick={() => handleDedup(f)} disabled={working}
                            className="text-xs px-2.5 py-1 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-bold mr-1.5">
                            {working ? '處理中…' : '🧹 清理重複'}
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
  )
}

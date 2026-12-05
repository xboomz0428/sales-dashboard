import { useState, useEffect, useCallback } from 'react'
import { summarizeHealth, describeHousekeeping, runHousekeeping } from '../utils/dataHealth'

/**
 * 資料健檢 — 資料庫管理頁的區塊（資料來自資料庫函式 get_data_health，只讀）
 * ・銷售資料：生效的檔案與筆數、生效批次以外還留著的資料列
 * ・雲端備份檔：與資料庫生效檔案對不上的
 * ・發票、費用：疑似重複（只列出來，不會自動刪除）
 * ・自動整理：每晚排程是否啟用、上次執行結果；「立即整理」＝現在就跑一次同樣的整理
 */
const fmtTime = (v) => {
  const d = new Date(v)
  return Number.isFinite(d.getTime()) ? d.toLocaleString('zh-TW', { hour12: false }) : '—'
}
const fmtAmt = (v) => (v == null || v === '' ? '—' : Number(v).toLocaleString())
const uniq = (a) => [...new Set((Array.isArray(a) ? a : []).filter(x => x != null && x !== ''))]
const SHOW_MAX = 8

function Section({ title, ok, children }) {
  return (
    <div className="py-2.5 border-b border-gray-50 dark:border-gray-700/50 last:border-b-0">
      <div className="flex items-start gap-2">
        <span className={`mt-0.5 text-xs px-1.5 py-0.5 rounded-full font-bold shrink-0 ${ok
          ? 'bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-400'
          : 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-400'}`}>{ok ? '正常' : '留意'}</span>
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold text-gray-700 dark:text-gray-200">{title}</div>
          <div className="text-xs text-gray-500 dark:text-gray-400 mt-0.5 space-y-0.5 break-words">{children}</div>
        </div>
      </div>
    </div>
  )
}

function More({ items, render }) {
  const shown = items.slice(0, SHOW_MAX)
  return (
    <>
      {shown.map((it, i) => <div key={i}>・{render(it)}</div>)}
      {items.length > SHOW_MAX && <div>…另有 {items.length - SHOW_MAX} 組</div>}
    </>
  )
}

export default function DataHealthPanel({ client, canManage = false, version = 0, onCleaned }) {
  const [state, setState] = useState({ status: 'loading' })
  const [running, setRunning] = useState(false)
  const [msg, setMsg] = useState(null)

  const load = useCallback(async () => {
    if (!client) { setState({ status: 'error', text: '尚未連線到資料庫' }); return }
    try {
      const { data, error } = await client.rpc('get_data_health')
      if (error) {
        const denied = error.code === '42501'
        setState({ status: denied ? 'denied' : 'error', text: error.message || '讀取失敗' })
        return
      }
      const h = summarizeHealth(data)
      setState(h ? { status: 'ready', h } : { status: 'error', text: '回傳的格式不對' })
    } catch (e) {
      setState({ status: 'error', text: e?.message || '讀取失敗' })
    }
  }, [client])

  useEffect(() => { load() }, [load, version])
  useEffect(() => { setMsg(null) }, [version])   // 上方清單有刪除／清理／重新整理時，舊的整理訊息不再留著

  const handleRun = async () => {
    setRunning(true); setMsg(null)
    try {
      const total = await runHousekeeping(client, {
        onRound: t => setMsg({ ok: true, text: `整理中…已刪除 ${t.deleted_rows.toLocaleString()} 筆` }),
      })
      setMsg({ ok: true, text: `整理完成：${describeHousekeeping(total)}。` })
      try { await onCleaned?.() } catch { /* 清單重讀失敗不影響整理結果 */ }
    } catch (e) {
      setMsg({ ok: false, text: `整理失敗：${e.message}（已刪除的部分不影響生效中的資料，可再按一次繼續）` })
    } finally {
      setRunning(false)
      await load()
    }
  }

  const h = state.status === 'ready' ? state.h : null

  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5 mb-5">
      <div className="flex items-center justify-between flex-wrap gap-2 mb-1">
        <div>
          <h3 className="text-base font-bold text-gray-800 dark:text-gray-100">🩺 資料健檢</h3>
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
            {h ? (h.issues ? `有 ${h.issues} 項需要留意` : '沒有發現需要處理的項目') : '檢查銷售資料、雲端備份檔、發票與費用有沒有殘留或疑似重複'}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          {canManage && h && (
            <button onClick={handleRun} disabled={running}
              className="text-xs px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-600 disabled:opacity-50 text-white font-bold">
              {running ? '整理中…' : '🧹 立即整理'}
            </button>
          )}
          <button onClick={load} disabled={running}
            className="text-xs px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50">
            🔄 重新檢查
          </button>
        </div>
      </div>

      {msg && (
        <div className={`mt-2 px-3 py-2 rounded-xl text-sm border ${msg.ok
          ? 'bg-green-50 dark:bg-green-900/20 border-green-200 dark:border-green-700 text-green-700 dark:text-green-400'
          : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700 text-red-600 dark:text-red-400'}`}>
          {msg.ok ? '✓ ' : '✕ '}{msg.text}
        </div>
      )}

      {state.status === 'loading' && <p className="text-sm text-gray-400 py-4 text-center">檢查中…</p>}
      {state.status === 'denied' && <p className="text-sm text-gray-400 py-4 text-center">健檢需要管理員或主管權限。</p>}
      {state.status === 'error' && (
        <p className="text-sm text-amber-600 dark:text-amber-400 py-4 text-center font-semibold">
          健檢讀取失敗：{state.text}。這不代表資料有問題，請稍後按「重新檢查」。
        </p>
      )}

      {h && (
        <div className="mt-2">
          <Section title="銷售資料" ok={!h.sales.leftover.length && !h.sales.needsReconcile}>
            <div>生效中：{h.sales.files} 個檔案、共 {h.sales.rows.toLocaleString()} 筆（儀表板、AI 直查明細、月報與週報讀的都是這些）</div>
            {h.sales.leftover.length === 0
              ? <div>生效批次以外沒有留著的資料列</div>
              : <More items={h.sales.leftover} render={l => (
                  <>「{l.source_file}」{l.label}的批次，{l.rows.toLocaleString()} 筆（{fmtTime(l.created_at)} 建立）——{l.note}</>
                )} />}
            {h.sales.needsReconcile && <div>登記表與資料表有出入，重新整理清單時會自動對帳</div>}
          </Section>

          <Section title="雲端備份檔" ok={!h.storage.activeWithoutBackup.length && !h.storage.backupWithoutActive.length}>
            {!h.storage.activeWithoutBackup.length && !h.storage.backupWithoutActive.length && (
              <div>{h.storage.files.length} 個備份檔，與資料庫生效的檔案一致</div>
            )}
            {h.storage.activeWithoutBackup.length > 0 && (
              <div>資料庫有資料、但雲端沒有備份檔：{h.storage.activeWithoutBackup.join('、')}（不影響儀表板；要備份請重新上傳該檔）</div>
            )}
            {h.storage.backupWithoutActive.length > 0 && (
              <div>有備份檔、但資料庫沒有這個檔案的生效資料：{h.storage.backupWithoutActive.join('、')}（儀表板不會讀到它；要用這份資料請重新上傳該檔）</div>
            )}
          </Section>

          <Section title="發票" ok={!h.invoices.sameInvoiceNo.length && !h.invoices.sameMonthPartyAmount.length}>
            {!h.invoices.sameInvoiceNo.length && !h.invoices.sameMonthPartyAmount.length && <div>沒有發現疑似重複的發票</div>}
            {h.invoices.sameInvoiceNo.length > 0 && (
              <>
                <div>同一個發票號碼出現不只一筆（{h.invoices.sameInvoiceNo.length} 組）：</div>
                <More items={h.invoices.sameInvoiceNo} render={r => (
                  <>{r.invoice_no}　{r.n} 筆　{uniq(r.months).join('、')}　{uniq(r.stores).join('、')}　金額 {uniq(r.amounts).map(fmtAmt).join('、')}</>
                )} />
              </>
            )}
            {h.invoices.sameMonthPartyAmount.length > 0 && (
              <>
                <div>沒有發票號碼、同月份同對象同金額不只一筆（{h.invoices.sameMonthPartyAmount.length} 組）：</div>
                <More items={h.invoices.sameMonthPartyAmount} render={r => (
                  <>{r.month}　{r.store || r.party}　金額 {fmtAmt(r.amount)}　{r.n} 筆</>
                )} />
              </>
            )}
            {(h.invoices.sameInvoiceNo.length > 0 || h.invoices.sameMonthPartyAmount.length > 0) && (
              <div>這裡只列出來，不會自動刪除；請到「發票對帳」確認是不是真的重複。</div>
            )}
          </Section>

          <Section title="月費用" ok={!h.expenses.sameMonthItemAmount.length}>
            {!h.expenses.sameMonthItemAmount.length
              ? <div>沒有發現疑似重複的費用</div>
              : (
                <>
                  <div>同月份、同類別、同項目、同金額、同備註不只一筆（{h.expenses.sameMonthItemAmount.length} 組）：</div>
                  <More items={h.expenses.sameMonthItemAmount} render={r => (
                    <>{r.month}　{r.category}／{r.label}　金額 {fmtAmt(r.amount)}　{r.n} 筆</>
                  )} />
                  <div>這裡只列出來，不會自動刪除；請到「月費用」確認是不是真的重複。</div>
                </>
              )}
          </Section>

          <Section title="自動整理" ok={h.housekeeping.scheduled}>
            <div>{h.housekeeping.scheduled
              ? '每天凌晨 3:00（台灣時間）自動執行：刪除作廢批次留下的資料列、把中斷超過 6 小時的匯入作廢。生效中的資料不會被動到。'
              : `每晚的自動整理排程沒有啟用${canManage ? '（可以按「立即整理」手動執行）' : ''}。`}</div>
            <div>上次排程執行：{h.housekeeping.lastCron
              ? `${fmtTime(h.housekeeping.lastCron.ran_at)}——${describeHousekeeping(h.housekeeping.lastCron.details)}`
              : '還沒有紀錄'}</div>
            {h.housekeeping.last && h.housekeeping.last.source !== 'cron' && (
              <div>上次手動整理：{fmtTime(h.housekeeping.last.ran_at)}——{describeHousekeeping(h.housekeeping.last.details)}</div>
            )}
          </Section>
        </div>
      )}
    </div>
  )
}

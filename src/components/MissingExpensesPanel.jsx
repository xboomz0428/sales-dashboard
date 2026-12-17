import { useMemo, useState } from 'react'
import { checkMonth, monthsWithMissing, REF_LABEL, REF_MONTHS } from '../utils/expenseMissing'

/**
 * 還沒上傳的費用 — 月費用頁的區塊
 * 參考 2026 上半年有過的費用項目，列出目前選的月份還沒有的。比對規則在 utils/expenseMissing.js。
 * statementOf(label)：這一項是從哪一種對帳單匯入的（有的話提示用匯入，不提供手動填入，避免跟匯入的重複）。
 */
const money = (v) => '$' + Math.round(v).toLocaleString()

export default function MissingExpensesPanel({ expenses, month, currentYM, getColor, onFill, onGoMonth, statementOf = () => '' }) {
  const [open, setOpen] = useState(true)
  const r = useMemo(() => checkMonth(expenses, month), [expenses, month])
  const others = useMemo(() => monthsWithMissing(expenses, currentYM).filter(o => o.month !== month), [expenses, currentYM, month])

  // 參考期間沒有資料、或選的月份在參考期間結束以前：沒有比較的意義
  // （參考期間跟自己比，會把當時還沒開始的項目說成沒上傳，例如 3 月才有的費用在 1 月）
  if (!r.regularCount || month <= REF_MONTHS[REF_MONTHS.length - 1]) return null

  const done = r.missing.length === 0
  const [y, m] = month.split('-')
  return (
    <div data-testid="missing-expenses" className={`rounded-2xl border overflow-hidden ${done
      ? 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/50 dark:bg-emerald-900/10'
      : 'border-amber-200 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-900/10'}`}>
      <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open}
        className="w-full px-4 sm:px-5 py-3 flex items-center justify-between gap-3 flex-wrap text-left">
        <span className="font-bold text-base text-gray-700 dark:text-gray-200">
          {done ? '✅' : '📌'} {y} 年 {Number(m)} 月{!done ? `還有 ${r.missing.length} 項費用沒上傳` : r.maybe.length ? `沒有缺的固定費用，${r.maybe.length} 項名稱不同待確認` : '固定費用都已上傳'}
        </span>
        <span className="text-sm text-gray-500 dark:text-gray-400">
          參考 {REF_LABEL}的 {r.regularCount} 項固定費用，已上傳 {r.uploaded.length} 項{r.maybe.length > 0 && `、待確認 ${r.maybe.length} 項`}
          {!done && <>；缺的項目上半年平均合計約 <b className="text-gray-700 dark:text-gray-200">{money(r.missingAvg)}</b></>}
          <span className="ml-2">{open ? '▲' : '▼'}</span>
        </span>
      </button>

      {open && (
        <div className="px-4 sm:px-5 pb-4 space-y-3">
          {!done && month === currentYM && (
            <p className="text-sm text-gray-500 dark:text-gray-400">這個月還沒結束，有些費用要等月底或下個月對帳單出來才會有。</p>
          )}
          {!done && (
            <ul className="grid grid-cols-1 lg:grid-cols-2 gap-2">
              {r.missing.map(x => {
                const stmt = statementOf(x.label)
                return (
                  <li key={x.key} className="flex items-center gap-2.5 rounded-xl border border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-800 px-3 py-2">
                    <span className="text-xs font-bold px-2 py-0.5 rounded-full text-white flex-shrink-0" style={{ backgroundColor: getColor(x.category) }}>{x.category}</span>
                    <span className="flex-1 min-w-0">
                      <span className="block text-sm font-semibold text-gray-700 dark:text-gray-200 break-words">{x.label}</span>
                      <span className="block text-xs text-gray-400 dark:text-gray-500">上半年 {x.months} 個月有，平均每月 {money(x.avg)}</span>
                    </span>
                    {stmt
                      ? <span className="text-xs text-gray-500 dark:text-gray-400 text-right flex-shrink-0">用上方「匯入{stmt}」</span>
                      : <button type="button" onClick={() => onFill(x)}
                          className="text-xs font-bold px-2.5 py-1.5 rounded-lg border border-blue-200 dark:border-blue-700 text-blue-600 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-900/30 flex-shrink-0">填入</button>}
                  </li>
                )
              })}
            </ul>
          )}

          {r.maybe.length > 0 && (
            <div className="text-sm text-gray-600 dark:text-gray-300">
              <b>名稱不同、可能已上傳，請確認：</b>
              {r.maybe.map(x => <div key={x.key}>・上半年的「{x.label}」，這個月有「{x.matched}」</div>)}
            </div>
          )}
          {r.occasional.length > 0 && (
            <p className="text-xs text-gray-400 dark:text-gray-500">上半年只偶爾出現、這個月沒有的（不算缺漏）：{r.occasional.map(x => `${x.label}（${x.months} 個月）`).join('、')}</p>
          )}
          {others.length > 0 && (
            <div className="flex items-center gap-1.5 flex-wrap text-sm">
              <span className="text-gray-500 dark:text-gray-400">其他還有缺的月份：</span>
              {others.map(o => (
                <button key={o.month} type="button" onClick={() => onGoMonth(o.month)}
                  className="px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-800 text-gray-600 dark:text-gray-300 hover:border-blue-300 font-semibold">
                  {o.month}　缺 {o.missing} 項
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

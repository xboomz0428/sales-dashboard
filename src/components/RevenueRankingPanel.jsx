import { useMemo, useState } from 'react'
import { monthPeriods, yearPeriods, rankPeriods, yearsIn } from '../utils/revenueRanking'

/**
 * 營收排行 —「老闆視角」與「對比分析」共用的區塊
 * ・依年度或依月份排行，可改排序（營收高→低／低→高／時間新→舊／舊→新）
 * ・平均、中位數、排除突發高點後的平均；列出哪些期間被判定為突發高點與門檻
 * ・「排除突發高點」打勾後，突發高點不列入排行（名次在剩下的期間裡重排）
 * 計算都在 utils/revenueRanking.js；資料是畫面目前篩選條件下的月份營收（trendData）。
 */
const fmtAmount = (v, metric) => {
  if (v == null || !Number.isFinite(v)) return '—'
  if (metric === 'quantity') return Math.round(v).toLocaleString()
  const a = Math.abs(v)
  if (a >= 1e8) return (v / 1e8).toFixed(2) + ' 億'
  if (a >= 1e4) return (v / 1e4).toFixed(1) + ' 萬'
  return Math.round(v).toLocaleString()
}
const todayYM = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
}
const SORT_OPTIONS = [
  ['valueDesc', '由高到低'], ['valueAsc', '由低到高'], ['timeDesc', '時間由新到舊'], ['timeAsc', '時間由舊到新'],
]
const RANK_BADGE = ['bg-yellow-100 text-yellow-700', 'bg-gray-200 text-gray-600', 'bg-orange-100 text-orange-700']

function Stat({ label, value, sub, tone = 'gray' }) {
  const tones = {
    gray: 'bg-gray-50 dark:bg-gray-900/50 border-gray-100 dark:border-gray-700',
    blue: 'bg-blue-50 dark:bg-blue-900/20 border-blue-100 dark:border-blue-800/50',
    amber: 'bg-amber-50 dark:bg-amber-900/20 border-amber-100 dark:border-amber-800/50',
  }
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${tones[tone]}`}>
      <div className="text-xs text-gray-500 dark:text-gray-400">{label}</div>
      <div className="text-lg font-black text-gray-800 dark:text-gray-100 font-mono leading-tight mt-0.5">{value}</div>
      {sub && <div className="text-xs text-gray-400 dark:text-gray-500 mt-0.5 leading-snug">{sub}</div>}
    </div>
  )
}

export default function RevenueRankingPanel({ trendData, metric = 'subtotal', embedded = false, currentYM, firstDate = '', lastDate = '' }) {
  const [mode, setMode] = useState('year')          // 'year' | 'month'
  const [year, setYear] = useState('')              // 依月份時：'' = 全部年份
  const [sort, setSort] = useState('valueDesc')
  const [excludeSpikes, setExcludeSpikes] = useState(false)

  const ym = currentYM || todayYM()
  const valueKey = metric === 'quantity' ? 'quantity' : 'subtotal'
  const unit = metric === 'quantity' ? '銷售數量' : '營收'
  const years = useMemo(() => yearsIn(trendData), [trendData])
  const activeYear = mode === 'month' && years.includes(year) ? year : ''

  const { items, stats, hiddenSpikes } = useMemo(() => {
    const periods = mode === 'year'
      ? yearPeriods(trendData, { valueKey, currentYM: ym, firstDate, lastDate })
      : monthPeriods(trendData, { valueKey, currentYM: ym, firstDate, lastDate, year: activeYear || null })
    return rankPeriods(periods, { sort, excludeSpikes })
  }, [trendData, valueKey, ym, firstDate, lastDate, mode, activeYear, sort, excludeSpikes])

  const periodWord = mode === 'year' ? '年' : '個月'
  const maxValue = items.reduce((m, p) => Math.max(m, p.value), 0)
  const scope = mode === 'year' ? '各年度' : activeYear ? `${activeYear} 年各月` : '所有月份'
  const selectCls = 'text-sm px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200'

  const body = (
    <div className="space-y-4" data-testid="revenue-ranking">
      {/* 控制列 */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-gray-200 dark:border-gray-600 overflow-hidden" role="group" aria-label="排行的單位">
          {[['year', '依年度'], ['month', '依月份']].map(([id, label]) => (
            <button key={id} type="button" onClick={() => setMode(id)} aria-pressed={mode === id}
              className={`px-3.5 py-1.5 text-sm font-bold transition-colors ${mode === id
                ? 'bg-blue-600 text-white'
                : 'bg-white dark:bg-gray-700 text-gray-500 dark:text-gray-300 hover:bg-blue-50 dark:hover:bg-gray-600'}`}>
              {label}
            </button>
          ))}
        </div>
        {mode === 'month' && (
          <select value={activeYear} onChange={e => setYear(e.target.value)} className={selectCls} aria-label="要排行的年份">
            <option value="">全部年份</option>
            {years.map(y => <option key={y} value={y}>{y} 年</option>)}
          </select>
        )}
        <select value={sort} onChange={e => setSort(e.target.value)} className={selectCls} aria-label="排序方式">
          {SORT_OPTIONS.map(([id, label]) => <option key={id} value={id}>{id.startsWith('value') ? unit + label : label}</option>)}
        </select>
        <label className="inline-flex items-center gap-1.5 text-sm text-gray-600 dark:text-gray-300 cursor-pointer select-none">
          <input type="checkbox" checked={excludeSpikes} onChange={e => setExcludeSpikes(e.target.checked)} className="rounded" />
          排行不列入突發高點
        </label>
      </div>

      {items.length === 0 ? (
        <p className="text-sm text-gray-400 py-6 text-center">目前的篩選範圍沒有{mode === 'year' ? '年度' : '月份'}資料。</p>
      ) : (
        <>
          {stats.count === 0 && (
            <p className="text-sm text-amber-700 dark:text-amber-400">目前的範圍裡沒有完整的{mode === 'year' ? '年度' : '月份'}可以排名與計算平均，下面列出的都是未滿的期間。</p>
          )}
          {/* 統計 */}
          {stats.count > 0 && <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <Stat label={`平均${unit}（每${mode === 'year' ? '年' : '月'}）`} value={fmtAmount(stats.mean, metric)} sub={`${stats.count} ${periodWord}，含突發高點`} />
            <Stat tone="blue" label="排除突發高點後的平均" value={fmtAmount(stats.meanExSpikes, metric)}
              sub={stats.spikeCount
                ? `${stats.countExSpikes} ${periodWord}；比含高點的平均${stats.meanExSpikes < stats.mean ? '低' : '高'} ${fmtAmount(Math.abs(stats.mean - stats.meanExSpikes), metric)}`
                : '沒有突發高點，與平均相同'} />
            <Stat label="中位數" value={fmtAmount(stats.median, metric)} sub={`最高 ${fmtAmount(stats.max, metric)}／最低 ${fmtAmount(stats.min, metric)}`} />
            <Stat tone={stats.spikeCount ? 'amber' : 'gray'} label="突發高點" value={`${stats.spikeCount} ${periodWord}`}
              sub={stats.threshold == null
                ? `完整的${mode === 'year' ? '年度' : '月份'}不到 4 個或數字太接近，不判定`
                : `門檻：高於 ${fmtAmount(stats.threshold, metric)}`} />
          </div>}

          {stats.spikeCount > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-sm">
              <span className="text-gray-500 dark:text-gray-400">突發高點：</span>
              {stats.spikes.map(s => (
                <span key={s.key} className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-300 font-semibold whitespace-nowrap">
                  {s.label}　{fmtAmount(s.value, metric)}
                </span>
              ))}
            </div>
          )}

          {/* 排行表 */}
          <div className="overflow-x-auto">
            <div className={mode === 'month' && items.length > 14 ? 'max-h-[520px] overflow-y-auto' : ''}>
              <table className="w-full text-sm">
                <thead className="sticky top-0 bg-white dark:bg-gray-800 z-10">
                  <tr className="text-xs text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
                    <th className="text-center py-2 pr-2 w-14 font-semibold">名次</th>
                    <th className="text-left py-2 px-2 font-semibold">{mode === 'year' ? '年度' : '月份'}</th>
                    <th className="text-right py-2 px-2 font-semibold">{unit}</th>
                    <th className="text-left py-2 px-2 font-semibold w-[28%] hidden sm:table-cell">相對大小</th>
                    <th className="text-right py-2 px-2 font-semibold">佔比</th>
                    <th className="text-right py-2 pl-2 font-semibold whitespace-nowrap">與平均相比</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map(p => (
                    <tr key={p.key} className={`border-b border-gray-50 dark:border-gray-700/50 ${p.isSpike ? 'bg-amber-50/60 dark:bg-amber-900/10' : ''} ${p.partial ? 'text-gray-400 dark:text-gray-500' : ''}`}>
                      <td className="py-2 pr-2 text-center">
                        {p.rank == null
                          ? <span className="text-gray-300 dark:text-gray-600">—</span>
                          : <span className={`inline-flex items-center justify-center min-w-[1.75rem] h-7 px-1.5 rounded-full text-xs font-black ${RANK_BADGE[p.rank - 1] || 'bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-300'}`}>{p.rank}</span>}
                      </td>
                      <td className="py-2 px-2 font-semibold text-gray-700 dark:text-gray-200 whitespace-nowrap">
                        {p.label}
                        {p.isSpike && <span className="ml-1.5 text-xs px-1.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 font-bold">突發高點</span>}
                        {p.partial && <span className="ml-1.5 text-xs px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 font-bold" title={p.partialNote}>未滿</span>}
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-bold text-gray-800 dark:text-gray-100 whitespace-nowrap">{fmtAmount(p.value, metric)}</td>
                      <td className="py-2 px-2 hidden sm:table-cell">
                        <div className="h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                          <div className={`h-2 rounded-full ${p.isSpike ? 'bg-amber-500' : p.partial ? 'bg-gray-300 dark:bg-gray-500' : 'bg-blue-500'}`} style={{ width: `${maxValue > 0 ? Math.max(0, p.value) / maxValue * 100 : 0}%` }} />
                        </div>
                      </td>
                      <td className="py-2 px-2 text-right text-gray-500 dark:text-gray-400 whitespace-nowrap">{p.share == null ? '—' : (p.share * 100).toFixed(1) + '%'}</td>
                      <td className={`py-2 pl-2 text-right font-bold whitespace-nowrap ${p.vsMeanPct == null ? 'text-gray-300 dark:text-gray-600' : p.vsMeanPct >= 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
                        {p.vsMeanPct == null ? (p.partialNote || '—') : `${p.vsMeanPct >= 0 ? '+' : '−'}${Math.abs(p.vsMeanPct).toFixed(0)}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {excludeSpikes && hiddenSpikes.length > 0 && (
            <p className="text-xs text-amber-700 dark:text-amber-400">已從排行拿掉 {hiddenSpikes.length} 個突發高點（上方仍列出），名次是在剩下的期間裡重排的。</p>
          )}
          <p className="text-xs text-gray-400 dark:text-gray-500 leading-relaxed">
            範圍：目前篩選條件下的{scope}。「突發高點」是明顯高於一般水準的期間：把完整期間的{unit}由小到大排，高於「第 3 四分位數 ＋ 1.5 倍四分位距」的就算
            {stats.threshold != null && <>（這個範圍的門檻是 {fmtAmount(stats.threshold, metric)}）</>}。
            「與平均相比」比的是排除突發高點後的平均；「佔比」是佔完整期間合計的比例。標示「未滿」的期間（還沒過完的本月、資料或所選日期範圍沒有涵蓋到月初／月底的頭尾月份、月份不齊或含未滿月份的年度）照樣列出，但不給名次、不列入平均。
          </p>
        </>
      )}
    </div>
  )

  if (embedded) return body
  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm overflow-hidden">
      <div className="px-5 py-3 border-b border-gray-50 dark:border-gray-700 bg-gray-50 dark:bg-gray-900">
        <span className="text-base font-bold text-gray-700 dark:text-gray-200">🏆 {unit}排行（依年度／依月份）</span>
      </div>
      <div className="p-5">{body}</div>
    </div>
  )
}

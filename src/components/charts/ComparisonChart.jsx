import { useMemo, useState } from 'react'
import {
  BarChart, Bar, LineChart, Line, AreaChart, Area,
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Cell, LabelList,
} from 'recharts'
import ChartCard from '../ChartCard'
import RevenueRankingPanel from '../RevenueRankingPanel'
import { calcValueAxisWidth, getMaxValue } from '../../utils/chartUtils'
import { festivalsByMonth } from '../../utils/lunarFestivals'

const COLORS = ['#3B82F6','#10B981','#F59E0B','#EF4444','#8B5CF6','#06B6D4','#F97316','#84CC16']
const MONTH_LABELS = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月']

// Chart type options per section
const YOY_STYLES = [
  { id: 'bar',     label: '柱狀圖',   emoji: '📊', desc: 'Bar' },
  { id: 'stacked', label: '堆疊柱狀', emoji: '📚', desc: 'Stacked' },
  { id: 'line',    label: '折線圖',   emoji: '📈', desc: 'Line' },
]
const QOQ_STYLES = [
  { id: 'grouped', label: '分組柱狀', emoji: '📊', desc: 'Grouped' },
  { id: 'radar',   label: '雷達圖',   emoji: '🕸️', desc: 'Radar' },
  { id: 'area',    label: '面積圖',   emoji: '📉', desc: 'Area' },
]
const MOM_STYLES = [
  { id: 'line',    label: '折線圖',   emoji: '📈', desc: 'Line' },
  { id: 'area',    label: '面積圖',   emoji: '📉', desc: 'Area' },
  { id: 'bar',     label: '分組柱狀', emoji: '📊', desc: 'Bar' },
]

// ─── Helpers ──────────────────────────────────────────────────────────────────
function fmtVal(v, metric) {
  if (v == null || v === 0) return '—'
  if (metric === 'quantity') return Math.round(v).toLocaleString()
  if (v >= 1e8) return (v / 1e8).toFixed(0) + '億'
  if (v >= 1e4) return (v / 1e4).toFixed(0) + '萬'
  return Math.round(v).toLocaleString()
}

function GrowthBadge({ rate }) {
  if (rate == null) return <span className="text-gray-300 text-base">—</span>
  const cls = rate > 0
    ? 'text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-900/30 border border-emerald-200 dark:border-emerald-700/50'
    : rate < 0
    ? 'text-red-700 dark:text-red-400 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-700/50'
    : 'text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-700 border border-gray-200 dark:border-gray-600'
  return (
    <span className={`inline-flex items-center whitespace-nowrap px-1.5 py-0.5 rounded text-sm leading-tight font-bold ${cls}`}>
      {rate > 0 ? '▲' : rate < 0 ? '▼' : ''}{Math.abs(rate).toFixed(0)}%
    </span>
  )
}

function RankBadge({ rank }) {
  const cls = rank === 1 ? 'bg-yellow-100 dark:bg-yellow-900/30 text-yellow-700 dark:text-yellow-400 border-yellow-200 dark:border-yellow-700/50'
    : rank === 2 ? 'bg-gray-100 dark:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600'
    : rank === 3 ? 'bg-orange-50 dark:bg-orange-900/30 text-orange-600 dark:text-orange-400 border-orange-200 dark:border-orange-700/50'
    : 'bg-gray-50 dark:bg-gray-700/50 text-gray-400 dark:text-gray-500 border-gray-100 dark:border-gray-600'
  return (
    <span className={`inline-flex items-center justify-center w-7 h-7 rounded-full text-base font-bold border ${cls}`}>
      {rank}
    </span>
  )
}

function CalcHint({ type }) {
  const [show, setShow] = useState(false)
  const hints = {
    yoy: '同比成長 = (本期 − 同期去年) ÷ 同期去年 × 100%',
    qoq_year: '年度成長 = (本年 − 上年) ÷ 上年 × 100%',
    qoq_quarter: '季度成長 = (本季 − 上年同季) ÷ 上年同季 × 100%',
    mom: '月度成長 = (本月 − 上年同月) ÷ 上年同月 × 100%',
  }
  return (
    <span className="inline-flex items-center gap-1 relative">
      <span
        className="w-4 h-4 rounded-full bg-gray-200 dark:bg-gray-600 text-gray-500 dark:text-gray-300 text-xs flex items-center justify-center cursor-help font-bold select-none"
        onMouseEnter={() => setShow(true)}
        onMouseLeave={() => setShow(false)}
      >?</span>
      {show && (
        <span className="absolute left-5 top-0 z-20 bg-gray-900 text-white text-sm rounded-lg px-3 py-2 whitespace-nowrap shadow-xl min-w-max pointer-events-none">
          {hints[type]}
        </span>
      )}
    </span>
  )
}

function SectionHeader({ title, subtitle }) {
  return (
    <div className="mb-4">
      <h3 className="text-base font-bold text-gray-800 dark:text-gray-200">{title}</h3>
      {subtitle && <p className="text-sm text-gray-400 dark:text-gray-500 mt-0.5">{subtitle}</p>}
    </div>
  )
}

function CustomTooltip({ active, payload, label, metric }) {
  if (!active || !payload?.length) return null
  return (
    <div className="bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl p-3 text-sm min-w-[150px]">
      <p className="font-bold text-gray-700 dark:text-gray-200 border-b border-gray-100 dark:border-gray-700 pb-1.5 mb-1.5">{label}</p>
      {payload.map((e, i) => (
        <div key={i} className="flex items-center justify-between gap-3 py-0.5">
          <span className="flex items-center gap-1.5 text-gray-600 dark:text-gray-300">
            <span className="w-2.5 h-2.5 rounded-sm flex-shrink-0" style={{ background: e.fill || e.stroke }} />
            {e.name}
          </span>
          <span className="font-mono font-bold text-gray-800 dark:text-gray-100">{Math.round(e.value || 0).toLocaleString()}</span>
        </div>
      ))}
    </div>
  )
}

// ─── Chart Style Selector ─────────────────────────────────────────────────────
function ChartStyleSelector({ options, value, onChange }) {
  return (
    <div className="flex items-center gap-1 bg-gray-100 dark:bg-gray-700/60 rounded-xl p-1">
      {options.map(s => (
        <button
          key={s.id}
          onClick={() => onChange(s.id)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-all ${
            value === s.id
              ? 'bg-white dark:bg-gray-600 text-gray-800 dark:text-gray-100 shadow-sm font-bold'
              : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'
          }`}
        >
          <span>{s.emoji}</span>
          <span>{s.label}</span>
        </button>
      ))}
    </div>
  )
}

// ─── Average Growth Helpers ───────────────────────────────────────────────────
function calcSimpleAvgGrowth(rows, metric) {
  const growths = []
  for (let i = 1; i < rows.length; i++) {
    if (rows[i - 1][metric] > 0)
      growths.push((rows[i][metric] - rows[i - 1][metric]) / rows[i - 1][metric] * 100)
  }
  if (!growths.length) return null
  return growths.reduce((s, g) => s + g, 0) / growths.length
}

function calcCAGR(rows, metric) {
  if (rows.length < 2) return null
  const first = rows[0][metric], last = rows[rows.length - 1][metric]
  if (!first || first <= 0) return null
  const n = rows.length - 1
  return (Math.pow(last / first, 1 / n) - 1) * 100
}

function AvgGrowthSummary({ label, avgGrowth, cagr, periods }) {
  if (avgGrowth == null && cagr == null) return null
  const up = avgGrowth != null ? avgGrowth >= 0 : cagr >= 0
  const colorCls = up
    ? 'bg-emerald-50 dark:bg-emerald-900/20 border-emerald-200 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-400'
    : 'bg-red-50 dark:bg-red-900/20 border-red-200 dark:border-red-700/50 text-red-700 dark:text-red-400'
  return (
    <div className={`flex flex-wrap items-center gap-3 px-4 py-3 rounded-xl border mb-4 ${colorCls}`}>
      <span className="text-sm font-bold">{label}</span>
      {avgGrowth != null && (
        <span className="flex items-center gap-1.5 text-sm">
          <span className="font-semibold opacity-70">平均年增率</span>
          <span className="font-black text-base">{avgGrowth >= 0 ? '▲' : '▼'} {Math.abs(avgGrowth).toFixed(0)}%</span>
        </span>
      )}
      {cagr != null && (
        <span className="flex items-center gap-1.5 text-sm">
          <span className="font-semibold opacity-70">CAGR</span>
          <span className="font-black text-base">{cagr >= 0 ? '▲' : '▼'} {Math.abs(cagr).toFixed(0)}%</span>
        </span>
      )}
      {periods != null && (
        <span className="text-sm opacity-60">{periods} 個比較期間</span>
      )}
    </div>
  )
}

// ─── Year Legend Dots ─────────────────────────────────────────────────────────
function YearLegend({ years }) {
  return (
    <div className="flex items-center gap-4 flex-wrap mt-1 mb-3">
      {years.map((year, i) => (
        <span key={year} className="flex items-center gap-1.5 text-sm font-semibold text-gray-600 dark:text-gray-300">
          <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
          {year}
        </span>
      ))}
    </div>
  )
}

// ─── Rank Chart Label ─────────────────────────────────────────────────────────
function RankLabel(props) {
  const { x, y, width, value } = props
  if (!value) return null
  const cx = (x || 0) + (width || 0) / 2
  const rankColors = { 1: '#F59E0B', 2: '#94A3B8', 3: '#CD853F' }
  const color = rankColors[value] || '#9CA3AF'
  return (
    <g>
      <circle cx={cx} cy={y - 14} r={11} fill={color} opacity={0.18} />
      <circle cx={cx} cy={y - 14} r={11} fill="none" stroke={color} strokeWidth={1.5} />
      <text x={cx} y={y - 14} textAnchor="middle" dominantBaseline="central" fontSize={12} fontWeight="bold" fill={color}>
        {value}
      </text>
    </g>
  )
}

// ─── 選取期間 vs 去年同期（同比）摘要卡 ─────────────────────────────────────
function PeriodYoYCard({ periodYoY, metric }) {
  if (!periodYoY) return null
  const up = periodYoY.deltaAmount >= 0
  const sign = up ? '+' : '-'
  return (
    <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5">
      <div className="mb-3">
        <h3 className="text-base font-bold text-gray-800 dark:text-gray-100">選取期間 vs 去年同期（同比）</h3>
        {periodYoY.rangeStart && (
          <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5">
            本期 {periodYoY.rangeStart} ~ {periodYoY.rangeEnd}　vs　去年 {periodYoY.priorRangeStart} ~ {periodYoY.priorRangeEnd}
          </p>
        )}
      </div>
      {periodYoY.hasPrior ? (
        <div className="grid grid-cols-3 gap-2 sm:gap-3">
          <div className="rounded-xl bg-gray-50 dark:bg-gray-900/40 p-3">
            <p className="text-xs text-gray-400 dark:text-gray-500">本期間</p>
            <p className="text-base sm:text-xl font-black text-gray-800 dark:text-gray-100 tabular-nums leading-tight">{fmtVal(periodYoY.current, metric)}</p>
          </div>
          <div className="rounded-xl bg-gray-50 dark:bg-gray-900/40 p-3">
            <p className="text-xs text-gray-400 dark:text-gray-500">去年同期</p>
            <p className="text-base sm:text-xl font-black text-gray-500 dark:text-gray-400 tabular-nums leading-tight">{fmtVal(periodYoY.prior, metric)}</p>
          </div>
          <div className={`rounded-xl p-3 ${up ? 'bg-emerald-50 dark:bg-emerald-900/20' : 'bg-red-50 dark:bg-red-900/20'}`}>
            <p className="text-xs text-gray-400 dark:text-gray-500">同比{up ? '成長' : '衰退'}</p>
            <p className={`text-base sm:text-xl font-black tabular-nums leading-tight ${up ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
              {up ? '▲' : '▼'} {sign}{fmtVal(Math.abs(periodYoY.deltaAmount), metric)}
            </p>
            <p className={`text-sm font-bold ${up ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}`}>
              {sign}{Math.abs(periodYoY.deltaPct).toFixed(1)}%
            </p>
          </div>
        </div>
      ) : (
        <p className="text-sm text-gray-400 dark:text-gray-500 py-2">去年同期無資料，無法計算同比（例如目前選取的是最早一年）。</p>
      )}
    </div>
  )
}

// ─── YoY Section ─────────────────────────────────────────────────────────────
function YoYSection({ comparisonData, metric, chartStyle, periodYoY, aligned }) {
  const { byYear } = comparisonData
  const metricLabel = metric === 'subtotal' ? '銷售金額' : '銷售數量'

  const yoyRows = useMemo(() => {
    const rows = byYear.map((d, i) => {
      const prev = byYear[i - 1]
      const growth = prev && prev[metric] > 0 ? ((d[metric] - prev[metric]) / prev[metric] * 100) : null
      return { ...d, growth }
    })
    const sorted = [...rows].sort((a, b) => b[metric] - a[metric])
    const rankMap = {}
    sorted.forEach((r, i) => { rankMap[r.year] = i + 1 })
    return rows.map(r => ({ ...r, rank: rankMap[r.year] }))
  }, [byYear, metric])

  if (!yoyRows.length) return <p className="text-gray-400 dark:text-gray-500 text-base py-8 text-center">暫無資料</p>

  const maxVal = Math.max(...yoyRows.map(r => r[metric] || 0), 0)
  // 最新年度未過完時，排除它再算平均年增率/CAGR（不然「全年 vs 部分年」會算出假衰退）
  const completeYears = aligned?.latestIncomplete ? byYear.slice(0, -1) : byYear
  const avgGrowth = calcSimpleAvgGrowth(completeYears, metric)
  const cagr = calcCAGR(completeYears, metric)

  return (
    <div className="space-y-4">
      <PeriodYoYCard periodYoY={periodYoY} metric={metric} />
      <AvgGrowthSummary
        label="年度整體趨勢"
        avgGrowth={avgGrowth != null ? Math.round(avgGrowth * 10) / 10 : null}
        cagr={cagr != null ? Math.round(cagr * 10) / 10 : null}
        periods={byYear.length > 1 ? byYear.length - 1 : null}
      />
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5">
        <SectionHeader title="年度銷售對比" subtitle="各年度總銷售額及同比成長率" />

        {/* Stacked: single bar per metric with year segmented, shown as multi-series */}
        {chartStyle === 'stacked' && (
          <>
            <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">每年以不同色塊堆疊，直觀比較各年貢獻</p>
            <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
              <BarChart
                data={[{ label: metricLabel, ...Object.fromEntries(yoyRows.map(r => [r.year, r[metric]])) }]}
                layout="vertical"
                margin={{ top: 10, right: 20, left: 10, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" horizontal={false} />
                <XAxis type="number" tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 14 }} />
                <YAxis type="category" dataKey="label" tick={{ fontSize: 13, fontWeight: 600 }} width={80} />
                <Tooltip content={<CustomTooltip metric={metric} />} />
                <Legend wrapperStyle={{ fontSize: 13 }} />
                {yoyRows.map((row, i) => (
                  <Bar key={row.year} dataKey={row.year} stackId="stack" fill={COLORS[i % COLORS.length]} maxBarSize={80} radius={i === yoyRows.length - 1 ? [0, 6, 6, 0] : [0, 0, 0, 0]} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </>
        )}

        {/* Bar: one bar per year with different color */}
        {chartStyle === 'bar' && (
          <>
            <YearLegend years={yoyRows.map(r => r.year)} />
            <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
              <BarChart data={yoyRows} barCategoryGap="35%" margin={{ top: 36, right: 20, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                <XAxis dataKey="year" tick={{ fontSize: 14, fontWeight: 600 }} />
                <YAxis tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 13 }} width={calcValueAxisWidth(maxVal, v => fmtVal(v, metric))} />
                <Tooltip content={<CustomTooltip metric={metric} />} />
                <Bar dataKey={metric} name={metricLabel} radius={[8, 8, 0, 0]} maxBarSize={80}>
                  {yoyRows.map((row, i) => (
                    <Cell key={row.year} fill={COLORS[i % COLORS.length]} />
                  ))}
                  <LabelList dataKey="rank" content={RankLabel} />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </>
        )}

        {/* Line: trend line connecting years */}
        {chartStyle === 'line' && (
          <>
            <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">折線呈現年度銷售成長趨勢</p>
            <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
              <LineChart data={yoyRows} margin={{ top: 36, right: 20, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                <XAxis dataKey="year" tick={{ fontSize: 14, fontWeight: 600 }} />
                <YAxis tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 13 }} width={calcValueAxisWidth(maxVal, v => fmtVal(v, metric))} />
                <Tooltip content={<CustomTooltip metric={metric} />} />
                <Line
                  type="monotone" dataKey={metric} name={metricLabel}
                  stroke="#3B82F6" strokeWidth={3}
                  dot={(props) => {
                    const { cx, cy, index, payload } = props
                    const rank = payload?.rank
                    const rankColors = { 1: '#F59E0B', 2: '#94A3B8', 3: '#CD853F' }
                    const rankColor = rankColors[rank] || '#9CA3AF'
                    return (
                      <g key={index}>
                        <circle cx={cx} cy={cy} r={7} fill={COLORS[index % COLORS.length]} stroke="#fff" strokeWidth={2} />
                        <circle cx={cx} cy={cy - 22} r={10} fill={rankColor} opacity={0.18} />
                        <circle cx={cx} cy={cy - 22} r={10} fill="none" stroke={rankColor} strokeWidth={1.5} />
                        <text x={cx} y={cy - 22} textAnchor="middle" dominantBaseline="central" fontSize={11} fontWeight="bold" fill={rankColor}>{rank}</text>
                      </g>
                    )
                  }}
                  activeDot={{ r: 8 }}
                />
              </LineChart>
            </ResponsiveContainer>
          </>
        )}
      </div>

      {/* Detail Table */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5">
        <SectionHeader title="年度明細" />
        <table className="w-full">
          <thead>
            <tr className="text-base text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
              <th className="text-center py-2 pr-4 w-12">排名</th>
              <th className="text-left py-2 pr-6">年份</th>
              <th className="text-right py-2 pr-6">{metricLabel}（全年）</th>
              <th className="text-right py-2 pr-6">較上年差異</th>
              <th className="text-right py-2 pr-6">
                <span className="flex items-center justify-end gap-1.5">同比成長 <CalcHint type="yoy" /></span>
              </th>
              {aligned?.windowLabel && (
                <th className="text-right py-2 border-l-2 border-gray-100 dark:border-gray-700 pl-4">
                  同期對比<br /><span className="font-normal text-xs">({aligned.windowLabel})</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {yoyRows.map((row, i) => {
              const prev = yoyRows.find(r => String(parseInt(row.year) - 1) === r.year)
              const diff = prev ? row[metric] - prev[metric] : null
              const isIncomplete = aligned?.latestIncomplete && row.year === aligned.lastYear
              const aCur = aligned?.map?.[row.year]
              const aPrev = aligned?.map?.[String(parseInt(row.year) - 1)]
              const aGrowth = aCur != null && aPrev > 0 ? (aCur - aPrev) / aPrev * 100 : null
              return (
                <tr key={row.year} className="border-b border-gray-50 dark:border-gray-700 hover:bg-blue-50/30 dark:hover:bg-blue-900/20 transition-colors">
                  <td className="py-2.5 pr-4 text-center"><RankBadge rank={row.rank} /></td>
                  <td className="py-2.5 pr-6">
                    <span className="flex items-center gap-2 font-bold text-gray-800 dark:text-gray-200 text-base">
                      <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: COLORS[i % COLORS.length] }} />
                      {row.year}{isIncomplete && <span className="text-xs font-normal text-amber-500">（進行中）</span>}
                    </span>
                  </td>
                  <td className="py-2.5 pr-6 text-right font-mono font-semibold text-base text-gray-800 dark:text-gray-200">{fmtVal(row[metric], metric)}</td>
                  <td className="py-2.5 pr-6 text-right font-mono text-base">
                    {diff != null && !isIncomplete ? (
                      <span className={diff >= 0 ? 'text-emerald-600' : 'text-red-500'}>
                        {diff >= 0 ? '+' : ''}{fmtVal(Math.abs(diff), metric)}
                      </span>
                    ) : '—'}
                  </td>
                  <td className="py-2.5 pr-6 text-right">{isIncomplete ? <span className="text-gray-300 text-sm" title="年度未過完，全年同比無意義，請看右側同期對比">—</span> : <GrowthBadge rate={row.growth} />}</td>
                  {aligned?.windowLabel && (
                    <td className="py-2.5 text-right border-l-2 border-gray-100 dark:border-gray-700 pl-4 whitespace-nowrap">
                      {aCur != null ? (
                        <>
                          <span className="font-mono text-sm text-gray-600 dark:text-gray-300">{fmtVal(aCur, metric)}</span>
                          {aGrowth != null && <span className="ml-1.5"><GrowthBadge rate={aGrowth} /></span>}
                        </>
                      ) : '—'}
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── QoQ Section ─────────────────────────────────────────────────────────────
function QoQSection({ comparisonData, metric, chartStyle, periodYoY }) {
  const { byYear, byQuarter } = comparisonData
  const metricLabel = metric === 'subtotal' ? '銷售金額' : '銷售數量'
  const years = useMemo(() => byYear.map(d => d.year), [byYear])

  const chartData = useMemo(() => ['Q1', 'Q2', 'Q3', 'Q4'].map(q => {
    const entry = { quarter: q }
    years.forEach(year => {
      const qNum = parseInt(q[1])
      const found = byQuarter.find(d => d.year === year && d.quarter === qNum)
      entry[year] = found ? found[metric] : null
    })
    return entry
  }), [byQuarter, years, metric])

  const yearRankMap = useMemo(() => {
    const totals = years.map(year => ({ year, val: byYear.find(d => d.year === year)?.[metric] || 0 }))
    const sorted = [...totals].sort((a, b) => b.val - a.val)
    const map = {}
    sorted.forEach((r, i) => { map[r.year] = i + 1 })
    return map
  }, [years, byYear, metric])

  if (!byQuarter.length) return <p className="text-gray-400 dark:text-gray-500 text-base py-8 text-center">暫無資料</p>

  const maxVal = getMaxValue(chartData, years)

  // Radar: data needs { quarter, year: value }
  const radarData = chartData

  // Average QoQ growth: for each quarter, compare same quarter across adjacent years
  const qoqAvgGrowth = (() => {
    const growths = []
    for (let qi = 1; qi <= 4; qi++) {
      years.forEach((year, yi) => {
        if (yi === 0) return
        const cur  = byQuarter.find(d => d.year === year && d.quarter === qi)
        const prev = byQuarter.find(d => d.year === years[yi - 1] && d.quarter === qi)
        if (cur && prev && prev[metric] > 0)
          growths.push((cur[metric] - prev[metric]) / prev[metric] * 100)
      })
    }
    return growths.length ? growths.reduce((s, g) => s + g, 0) / growths.length : null
  })()

  // 最新年度季數 <4（未過完）時排除，避免全年 vs 部分年的假衰退
  const lastYr = years[years.length - 1]
  const lastYearQuarters = byQuarter.filter(d => d.year === lastYr).length
  const completeByYearQoQ = lastYearQuarters < 4 ? byYear.slice(0, -1) : byYear
  const yoyGrowth = calcSimpleAvgGrowth(completeByYearQoQ, metric)

  return (
    <div className="space-y-4">
      <PeriodYoYCard periodYoY={periodYoY} metric={metric} />
      <AvgGrowthSummary
        label="季度整體趨勢"
        avgGrowth={qoqAvgGrowth != null ? Math.round(qoqAvgGrowth * 10) / 10 : null}
        cagr={yoyGrowth != null ? Math.round(yoyGrowth * 10) / 10 : null}
        periods={byQuarter.length > 0 ? byQuarter.length : null}
      />
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5">
        <SectionHeader title="季度銷售對比" subtitle="各年度 Q1–Q4 季度比較" />
        <YearLegend years={years} />

        {/* Grouped Bar */}
        {chartStyle === 'grouped' && (
          <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
            <BarChart data={chartData} barCategoryGap="25%" barGap={4} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
              <XAxis dataKey="quarter" tick={{ fontSize: 14, fontWeight: 600 }} />
              <YAxis tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 13 }} width={calcValueAxisWidth(maxVal, v => fmtVal(v, metric))} />
              <Tooltip content={<CustomTooltip metric={metric} />} />
              <Legend wrapperStyle={{ fontSize: 13 }} />
              {years.map((year, i) => (
                <Bar key={year} dataKey={year} fill={COLORS[i % COLORS.length]} radius={[6, 6, 0, 0]} maxBarSize={60} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        )}

        {/* Radar */}
        {chartStyle === 'radar' && (
          <>
            <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">雷達圖呈現各季度銷售分佈，一眼看出各年度強弱季</p>
            <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 320}>
              <RadarChart data={radarData} outerRadius={110}>
                <PolarGrid stroke="#e5e7eb" />
                <PolarAngleAxis dataKey="quarter" tick={{ fontSize: 14, fontWeight: 700, fill: '#6b7280' }} />
                <PolarRadiusAxis
                  tickFormatter={v => fmtVal(v, metric)}
                  tick={{ fontSize: 13, fill: '#9ca3af' }}
                  axisLine={false}
                />
                {years.map((year, i) => (
                  <Radar
                    key={year} name={year} dataKey={year}
                    stroke={COLORS[i % COLORS.length]} strokeWidth={2.5}
                    fill={COLORS[i % COLORS.length]} fillOpacity={0.12}
                  />
                ))}
                <Legend wrapperStyle={{ fontSize: 13 }} />
                <Tooltip content={<CustomTooltip metric={metric} />} />
              </RadarChart>
            </ResponsiveContainer>
          </>
        )}

        {/* Area */}
        {chartStyle === 'area' && (
          <>
            <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">面積圖呈現季度銷售曲線，填充色幫助區分不同年份</p>
            <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
              <AreaChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                <defs>
                  {years.map((year, i) => (
                    <linearGradient key={year} id={`gradQoQ${i}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={COLORS[i % COLORS.length]} stopOpacity={0.3} />
                      <stop offset="95%" stopColor={COLORS[i % COLORS.length]} stopOpacity={0.03} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                <XAxis dataKey="quarter" tick={{ fontSize: 14, fontWeight: 600 }} />
                <YAxis tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 13 }} width={calcValueAxisWidth(maxVal, v => fmtVal(v, metric))} />
                <Tooltip content={<CustomTooltip metric={metric} />} />
                <Legend wrapperStyle={{ fontSize: 13 }} />
                {years.map((year, i) => (
                  <Area
                    key={year} type="monotone" dataKey={year}
                    stroke={COLORS[i % COLORS.length]} strokeWidth={2.5}
                    fill={`url(#gradQoQ${i})`}
                    dot={{ r: 5, fill: COLORS[i % COLORS.length], stroke: '#fff', strokeWidth: 2 }}
                    activeDot={{ r: 7 }}
                    connectNulls
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </>
        )}
      </div>

      {/* Detail Table */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5 overflow-x-auto">
        <SectionHeader title="季度明細" />
        <p className="text-base text-gray-400 dark:text-gray-500 mb-3 flex items-center gap-1.5">
          括號內數字為與上年同季對比 <CalcHint type="qoq_quarter" />
        </p>
        <table className="w-full">
          <thead>
            <tr className="text-base text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
              <th className="text-center py-2 pr-3 w-12">排名</th>
              <th className="text-left py-2 pr-5">年份</th>
              {['Q1','Q2','Q3','Q4'].map(q => (
                <th key={q} className="text-right py-2 px-4">{q}</th>
              ))}
              <th className="text-right py-2 pl-4 border-l border-gray-100 dark:border-gray-700">
                <span className="flex items-center justify-end gap-1.5">全年合計 <CalcHint type="qoq_year" /></span>
              </th>
            </tr>
          </thead>
          <tbody>
            {years.map((year, yi) => {
              const yearTotal = byYear.find(d => d.year === year)?.[metric] || 0
              const prevYear = years[yi - 1]
              const prevTotal = prevYear ? byYear.find(d => d.year === prevYear)?.[metric] : null
              const yGrowth = prevTotal > 0 ? ((yearTotal - prevTotal) / prevTotal * 100) : null
              return (
                <tr key={year} className="border-b border-gray-50 dark:border-gray-700 hover:bg-blue-50/30 dark:hover:bg-blue-900/20 transition-colors">
                  <td className="py-2.5 pr-3 text-center"><RankBadge rank={yearRankMap[year]} /></td>
                  <td className="py-2.5 pr-5">
                    <span className="flex items-center gap-2 font-bold text-base text-gray-800 dark:text-gray-200">
                      <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: COLORS[yi % COLORS.length] }} />
                      {year}
                    </span>
                  </td>
                  {[1,2,3,4].map(q => {
                    const found = byQuarter.find(d => d.year === year && d.quarter === q)
                    const prevYFound = prevYear ? byQuarter.find(d => d.year === prevYear && d.quarter === q) : null
                    const qGrowth = prevYFound && prevYFound[metric] > 0
                      ? ((found?.[metric] || 0) - prevYFound[metric]) / prevYFound[metric] * 100
                      : null
                    return (
                      <td key={q} className="py-2.5 px-4 text-right">
                        <div className="font-mono text-base text-gray-800 dark:text-gray-200 font-semibold">
                          {found ? fmtVal(found[metric], metric) : '—'}
                        </div>
                        {qGrowth != null && <div className="mt-0.5"><GrowthBadge rate={qGrowth} /></div>}
                      </td>
                    )
                  })}
                  <td className="py-2.5 pl-4 text-right border-l border-gray-100 dark:border-gray-700">
                    <div className="font-mono font-bold text-base text-blue-700 dark:text-blue-400">{fmtVal(yearTotal, metric)}</div>
                    {yGrowth != null && <div className="mt-0.5"><GrowthBadge rate={yGrowth} /></div>}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── MoM Section ─────────────────────────────────────────────────────────────
function MoMSection({ trendData, comparisonData, metric, chartStyle, periodYoY }) {
  const { byYear } = comparisonData
  const metricLabel = metric === 'subtotal' ? '銷售金額' : '銷售數量'
  const years = useMemo(() => byYear.map(d => d.year), [byYear])

  const chartData = useMemo(() => {
    const monthMap = {}
    trendData.forEach(d => {
      const [year, month] = d.yearMonth.split('-')
      const mIdx = parseInt(month) - 1
      const mLabel = MONTH_LABELS[mIdx]
      if (!monthMap[mLabel]) monthMap[mLabel] = { month: mLabel, mIdx }
      monthMap[mLabel][year] = (monthMap[mLabel][year] || 0) + d[metric]
    })
    return Object.values(monthMap).sort((a, b) => a.mIdx - b.mIdx)
  }, [trendData, metric])

  const yearRankMap = useMemo(() => {
    const totals = years.map(year => ({
      year,
      val: chartData.reduce((s, md) => s + (md[year] || 0), 0)
    }))
    const sorted = [...totals].sort((a, b) => b.val - a.val)
    const map = {}
    sorted.forEach((r, i) => { map[r.year] = i + 1 })
    return map
  }, [years, chartData])

  const monthRankMap = useMemo(() => {
    const map = {}
    chartData.forEach(md => {
      const sorted = [...years].sort((a, b) => (md[b] || 0) - (md[a] || 0))
      map[md.month] = {}
      sorted.forEach((year, i) => { map[md.month][year] = i + 1 })
    })
    return map
  }, [chartData, years])

  if (!trendData.length) return <p className="text-gray-400 dark:text-gray-500 text-base py-8 text-center">暫無資料</p>

  const maxVal = getMaxValue(chartData, years)

  // Average YoY growth across all months
  const momAvgGrowth = (() => {
    const growths = []
    chartData.forEach(md => {
      years.forEach((year, yi) => {
        if (yi === 0) return
        const cur  = md[year]
        const prev = md[years[yi - 1]]
        if (cur != null && prev > 0) growths.push((cur - prev) / prev * 100)
      })
    })
    return growths.length ? growths.reduce((s, g) => s + g, 0) / growths.length : null
  })()

  const monthAvgGrowths = useMemo(() => {
    if (years.length < 2) return {}
    const result = {}
    chartData.forEach(md => {
      const growths = []
      years.forEach((year, yi) => {
        if (yi === 0) return
        const cur = md[year]
        const prev = md[years[yi - 1]]
        if (cur != null && prev != null && prev > 0) growths.push((cur - prev) / prev * 100)
      })
      result[md.month] = growths.length ? growths.reduce((s, g) => s + g, 0) / growths.length : null
    })
    return result
  }, [chartData, years])

  // 最新年度未過完（月份數 <12）時，年增率/CAGR 排除它，避免「全年 vs 部分年」假衰退
  const lastYearMonthCount = chartData.filter(md => md[years[years.length - 1]] != null).length
  const completeByYearMoM = lastYearMonthCount < 12 ? byYear.slice(0, -1) : byYear
  const yoyGrowth2 = calcSimpleAvgGrowth(completeByYearMoM, metric)

  // 區間累計：對齊視窗 = 「最新年度有資料的月份」（例：2026 有 1~8 月 → 視窗 = 1~8 月），
  // 每一年的累計都只加總這個視窗內的月份——所以 2025 顯示的也是 1~8 月，而不是全年，
  // 各年數字才能互相公平比較；徽章 = 該年 vs 前一年（同視窗）。
  const periodTotals = useMemo(() => {
    const lastYear = years[years.length - 1]
    const winSet = new Set(chartData.filter(md => md[lastYear] != null).map(md => md.month))
    const winMonths = chartData.filter(md => winSet.has(md.month)).map(md => md.month)
    const map = {}
    years.forEach((year, yi) => {
      const prevYear = years[yi - 1]
      let cur = 0, prev = 0, hasCur = false, hasPrev = false
      chartData.forEach(md => {
        if (!winSet.has(md.month)) return
        if (md[year] != null) { hasCur = true; cur += md[year] }
        if (prevYear && md[prevYear] != null) { prev += md[prevYear]; hasPrev = true }
      })
      map[year] = { cur: hasCur ? cur : null, prev: hasPrev ? prev : null }
    })
    const windowLabel = winMonths.length ? `${winMonths[0]}~${winMonths[winMonths.length - 1]}` : ''
    return { map, windowLabel }
  }, [years, chartData])

  // 各年份的民俗檔期標記（農曆對應，跨年不同）
  const festMaps = useMemo(() => {
    const m = {}
    years.forEach(y => { m[y] = festivalsByMonth(parseInt(y)) })
    return m
  }, [years])

  return (
    <div className="space-y-4">
      <PeriodYoYCard periodYoY={periodYoY} metric={metric} />
      <AvgGrowthSummary
        label="月度整體趨勢"
        avgGrowth={momAvgGrowth != null ? Math.round(momAvgGrowth * 10) / 10 : null}
        cagr={yoyGrowth2 != null ? Math.round(yoyGrowth2 * 10) / 10 : null}
        periods={chartData.length > 0 ? `${chartData.length} 月 × ${years.length - 1} 年` : null}
      />
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5">
        <SectionHeader title="月度銷售對比" subtitle="各年度月份銷售走勢比較" />
        <YearLegend years={years} />

        {/* Multi-Line */}
        {chartStyle === 'line' && (
          <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
            <LineChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
              <XAxis dataKey="month" tick={{ fontSize: 13 }} />
              <YAxis tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 13 }} width={calcValueAxisWidth(maxVal, v => fmtVal(v, metric))} />
              <Tooltip content={<CustomTooltip metric={metric} />} />
              <Legend wrapperStyle={{ fontSize: 13 }} />
              {years.map((year, i) => (
                <Line
                  key={year} type="monotone" dataKey={year}
                  stroke={COLORS[i % COLORS.length]} strokeWidth={2.5}
                  dot={{ r: 3, fill: COLORS[i % COLORS.length], stroke: '#fff', strokeWidth: 1.5 }}
                  activeDot={{ r: 6 }}
                  connectNulls
                />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}

        {/* Area Chart */}
        {chartStyle === 'area' && (
          <>
            <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">面積圖更直觀呈現不同年份的銷售波峰與波谷</p>
            <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
              <AreaChart data={chartData} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                <defs>
                  {years.map((year, i) => (
                    <linearGradient key={year} id={`gradMoM${i}`} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={COLORS[i % COLORS.length]} stopOpacity={0.35} />
                      <stop offset="95%" stopColor={COLORS[i % COLORS.length]} stopOpacity={0.03} />
                    </linearGradient>
                  ))}
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                <XAxis dataKey="month" tick={{ fontSize: 13 }} />
                <YAxis tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 13 }} width={calcValueAxisWidth(maxVal, v => fmtVal(v, metric))} />
                <Tooltip content={<CustomTooltip metric={metric} />} />
                <Legend wrapperStyle={{ fontSize: 13 }} />
                {years.map((year, i) => (
                  <Area
                    key={year} type="monotone" dataKey={year}
                    stroke={COLORS[i % COLORS.length]} strokeWidth={2.5}
                    fill={`url(#gradMoM${i})`}
                    dot={{ r: 3, fill: COLORS[i % COLORS.length], stroke: '#fff', strokeWidth: 1.5 }}
                    activeDot={{ r: 6 }}
                    connectNulls
                  />
                ))}
              </AreaChart>
            </ResponsiveContainer>
          </>
        )}

        {/* Grouped Bar */}
        {chartStyle === 'bar' && (
          <>
            <p className="text-xs text-gray-400 dark:text-gray-500 mb-3">柱狀圖直接比較各月同期數值</p>
            <ResponsiveContainer width="100%" height={typeof window !== 'undefined' && window.innerWidth < 640 ? 200 : 300}>
              <BarChart data={chartData} barCategoryGap="20%" barGap={2} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" />
                <XAxis dataKey="month" tick={{ fontSize: 14 }} />
                <YAxis tickFormatter={v => fmtVal(v, metric)} tick={{ fontSize: 13 }} width={calcValueAxisWidth(maxVal, v => fmtVal(v, metric))} />
                <Tooltip content={<CustomTooltip metric={metric} />} />
                <Legend wrapperStyle={{ fontSize: 13 }} />
                {years.map((year, i) => (
                  <Bar key={year} dataKey={year} fill={COLORS[i % COLORS.length]} radius={[4, 4, 0, 0]} maxBarSize={40} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </>
        )}
      </div>

      {/* Detail Table */}
      <div className="bg-white dark:bg-gray-800 rounded-2xl border border-gray-100 dark:border-gray-700 shadow-sm p-5 overflow-x-auto">
        <SectionHeader title="月度明細" />
        <p className="text-base text-gray-400 dark:text-gray-500 mb-3 flex items-center gap-1.5">
          括號內數字為與上年同月對比 <CalcHint type="mom" />　·　<span className="text-rose-400">紅字＝民俗檔期</span>，滑鼠停留數字可見該月農曆月份
        </p>
        <table className="w-full">
          <thead>
            <tr className="text-base text-gray-400 dark:text-gray-500 border-b border-gray-100 dark:border-gray-700">
              <th className="text-center py-2 pr-3 w-12 sticky left-0 bg-white dark:bg-gray-800">排名</th>
              <th className="text-left py-2 pr-4 sticky left-12 bg-white dark:bg-gray-800">年份</th>
              {MONTH_LABELS.map(m => (
                <th key={m} className="text-right py-2 px-2 whitespace-nowrap">{m}</th>
              ))}
              <th className="text-right py-2 px-2 pl-4 whitespace-nowrap border-l-2 border-gray-100 dark:border-gray-700 font-bold text-gray-500 dark:text-gray-400">區間累計{periodTotals.windowLabel ? `（${periodTotals.windowLabel}）` : ''}<br /><span className="font-normal text-xs">各年皆只計此區間 · vs 前一年</span></th>
            </tr>
          </thead>
          <tbody>
            {years.map((year, yi) => {
              const prevYear = years[yi - 1]
              return (
                <tr key={year} className="border-b border-gray-50 dark:border-gray-700 hover:bg-blue-50/30 dark:hover:bg-blue-900/20 transition-colors">
                  <td className="py-2.5 pr-3 text-center sticky left-0 bg-white dark:bg-gray-800"><RankBadge rank={yearRankMap[year]} /></td>
                  <td className="py-2.5 pr-4 sticky left-12 bg-white dark:bg-gray-800">
                    <span className="flex items-center gap-2 font-bold text-base text-gray-800 dark:text-gray-200">
                      <span className="w-3 h-3 rounded-full flex-shrink-0" style={{ background: COLORS[yi % COLORS.length] }} />
                      {year}
                    </span>
                  </td>
                  {/* 每格固定三個版位：①數值 ②差異% ③農曆節日——缺資料也保留空位，整表等高對齊 */}
                  {chartData.map(md => {
                    const val = md[year]
                    const prevVal = prevYear ? md[prevYear] : null
                    const growth = prevVal > 0 && val != null ? ((val - prevVal) / prevVal * 100) : null
                    const mRank = monthRankMap[md.month]?.[year]
                    const fest = festMaps[year]?.[md.mIdx + 1]
                    return (
                      <td key={md.month} className="py-1.5 px-2 text-right align-top" title={fest?.lunar ? `${year}年${md.month}＝農曆${fest.lunar}${fest.fests.length ? '｜' + fest.fests.join('、') : ''}` : undefined}>
                        <div className="h-6 flex items-center justify-end gap-1">
                          {mRank === 1 && val > 0 && <span className="text-yellow-500 text-xs">★</span>}
                          <span className="font-mono text-base text-gray-800 dark:text-gray-200 font-semibold whitespace-nowrap">
                            {val != null ? fmtVal(val, metric) : '—'}
                          </span>
                        </div>
                        <div className="h-7 flex items-center justify-end">
                          {growth != null ? <GrowthBadge rate={growth} /> : <span className="text-gray-200 dark:text-gray-600 text-xs select-none">·</span>}
                        </div>
                        <div className="h-4 flex items-center justify-end text-[10px] leading-none text-rose-500 dark:text-rose-400 whitespace-nowrap">
                          {fest?.fests?.length ? fest.fests.join(' ') : ''}
                        </div>
                      </td>
                    )
                  })}
                  <td className="py-1.5 px-2 pl-4 text-right border-l-2 border-gray-100 dark:border-gray-700 whitespace-nowrap align-top">
                    {(() => {
                      const t = periodTotals.map[year]
                      const growth = t && t.prev > 0 && t.cur != null ? (t.cur - t.prev) / t.prev * 100 : null
                      const diff = t && t.prev != null && t.cur != null ? t.cur - t.prev : null
                      const up = diff != null && diff >= 0
                      return (
                        <>
                          <div className="h-6 flex items-center justify-end">
                            <span className="font-mono text-base font-black text-gray-800 dark:text-gray-100">{t?.cur != null ? fmtVal(t.cur, metric) : '—'}</span>
                          </div>
                          <div className="h-7 flex items-center justify-end">
                            {growth != null ? <GrowthBadge rate={growth} /> : <span className="text-gray-200 dark:text-gray-600 text-xs select-none">·</span>}
                          </div>
                          <div className="h-4 flex items-center justify-end text-xs font-bold leading-none">
                            {diff != null ? (
                              <span className={up ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-500 dark:text-red-400'}>
                                {up ? '+' : '-'}{fmtVal(Math.abs(diff), metric)}
                              </span>
                            ) : ''}
                          </div>
                        </>
                      )
                    })()}
                  </td>
                </tr>
              )
            })}
            {years.length > 1 && (
              <tr className="border-t-2 border-gray-200 dark:border-gray-600 bg-amber-50/40 dark:bg-amber-900/10">
                <td className="py-2.5 pr-3 text-center sticky left-0 bg-amber-50/40 dark:bg-amber-900/10">
                  <span className="inline-flex items-center justify-center w-7 h-7 rounded-full text-xs font-black border border-amber-300 dark:border-amber-600 text-amber-700 dark:text-amber-400 bg-amber-100 dark:bg-amber-900/30">均</span>
                </td>
                <td className="py-2.5 pr-4 sticky left-12 bg-amber-50/40 dark:bg-amber-900/10 whitespace-nowrap">
                  <span className="text-sm font-bold text-amber-700 dark:text-amber-400">各月平均成長</span>
                </td>
                {chartData.map(md => {
                  const g = monthAvgGrowths[md.month]
                  return (
                    <td key={md.month} className="py-2.5 px-2 text-right">
                      {g != null ? <GrowthBadge rate={g} /> : <span className="text-gray-300 dark:text-gray-600 text-base">—</span>}
                    </td>
                  )
                })}
                <td className="py-2.5 px-2 pl-4 text-right border-l-2 border-gray-100 dark:border-gray-700">
                  {(() => {
                    const gs = years.slice(1).map(y => {
                      const t = periodTotals.map[y]
                      return t && t.prev > 0 && t.cur != null ? (t.cur - t.prev) / t.prev * 100 : null
                    }).filter(g => g != null)
                    return gs.length
                      ? <GrowthBadge rate={gs.reduce((s, g) => s + g, 0) / gs.length} />
                      : <span className="text-gray-300 dark:text-gray-600 text-base">—</span>
                  })()}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── Main Export ──────────────────────────────────────────────────────────────
export default function ComparisonChart({ comparisonData, trendData, periodYoY, filtered, metric, rankDateBounds = null }) {
  const [activeSection, setActiveSection] = useState('yoy')
  const [selectedProduct, setSelectedProduct] = useState('')
  const [productQuery, setProductQuery] = useState('')
  const [showProductList, setShowProductList] = useState(false)

  // Per-section chart style
  const [yoyStyle, setYoyStyle] = useState('bar')
  const [qoqStyle, setQoqStyle] = useState('grouped')
  const [momStyle, setMomStyle] = useState('line')

  const SECTIONS = [
    { id: 'yoy', label: '年 對 年', icon: '📅', desc: 'YoY' },
    { id: 'qoq', label: '季 對 季', icon: '📊', desc: 'QoQ' },
    { id: 'mom', label: '月 對 月', icon: '📈', desc: 'MoM' },
    { id: 'rank', label: '排行', icon: '🏆', desc: '年／月' },
  ]

  const products = useMemo(() =>
    [...new Set((filtered || []).map(r => r.product).filter(Boolean))].sort(),
    [filtered]
  )

  const filteredProducts = useMemo(() =>
    productQuery ? products.filter(p => p.toLowerCase().includes(productQuery.toLowerCase())) : products,
    [products, productQuery]
  )

  const baseRows = useMemo(() => {
    if (!selectedProduct || !filtered) return filtered || []
    return filtered.filter(r => r.product === selectedProduct)
  }, [filtered, selectedProduct])

  const { activeCompData, activeTrendData } = useMemo(() => {
    if (!selectedProduct || !filtered) return { activeCompData: comparisonData, activeTrendData: trendData }
    const rows = baseRows

    const yearMap = {}
    rows.forEach(r => {
      if (!yearMap[r.year]) yearMap[r.year] = { year: r.year, subtotal: 0, quantity: 0 }
      yearMap[r.year].subtotal += r.subtotal || 0
      yearMap[r.year].quantity += r.quantity || 0
    })
    const byYear = Object.values(yearMap).sort((a, b) => a.year.localeCompare(b.year))

    const qMap = {}
    rows.forEach(r => {
      const q = Math.ceil(parseInt(r.month) / 3)
      const key = `${r.year}-Q${q}`
      if (!qMap[key]) qMap[key] = { label: key, year: r.year, quarter: q, subtotal: 0, quantity: 0 }
      qMap[key].subtotal += r.subtotal || 0
      qMap[key].quantity += r.quantity || 0
    })
    const byQuarter = Object.values(qMap).sort((a, b) => a.label.localeCompare(b.label))

    const tmMap = {}
    rows.forEach(r => {
      const key = `${r.year}-${String(r.month).padStart(2, '0')}`
      if (!tmMap[key]) tmMap[key] = { yearMonth: key, subtotal: 0, quantity: 0 }
      tmMap[key].subtotal += r.subtotal || 0
      tmMap[key].quantity += r.quantity || 0
    })
    const newTrendData = Object.values(tmMap).sort((a, b) => a.yearMonth.localeCompare(b.yearMonth))

    return { activeCompData: { byYear, byQuarter }, activeTrendData: newTrendData }
  }, [baseRows, filtered, selectedProduct, comparisonData, trendData])

  // 年度「同期對齊」：視窗 = 最新年度有資料的月份，各年只加總該視窗，供 YoY 明細公平比較
  const alignedByYear = useMemo(() => {
    const byYM = {}
    activeTrendData.forEach(d => {
      const [y, m] = d.yearMonth.split('-')
      ;(byYM[y] ||= {})[m] = d[metric] || 0
    })
    const yrs = Object.keys(byYM).sort()
    if (!yrs.length) return { map: {}, windowLabel: '', latestIncomplete: false }
    const lastYear = yrs[yrs.length - 1]
    const win = Object.keys(byYM[lastYear]).sort()
    const map = {}
    yrs.forEach(y => {
      let t = 0
      win.forEach(m => { t += byYM[y]?.[m] || 0 })
      map[y] = t
    })
    return {
      map,
      years: yrs,
      windowLabel: win.length ? `${parseInt(win[0])}月~${parseInt(win[win.length - 1])}月` : '',
      latestIncomplete: win.length < 12,
      lastYear,
    }
  }, [activeTrendData, metric])

  // Chart style options per section
  const currentStyleOptions = activeSection === 'yoy' ? YOY_STYLES : activeSection === 'qoq' ? QOQ_STYLES : MOM_STYLES
  const currentStyle = activeSection === 'yoy' ? yoyStyle : activeSection === 'qoq' ? qoqStyle : momStyle
  const setCurrentStyle = activeSection === 'yoy' ? setYoyStyle : activeSection === 'qoq' ? setQoqStyle : setMomStyle

  return (
    <ChartCard title="對比分析" subtitle="Year / Quarter / Month 同比對比">
      <div className="space-y-4">

        {/* Product selector */}
        <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800/50 rounded-2xl p-4">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="text-sm font-bold text-gray-700 dark:text-gray-200 shrink-0">單一產品篩選</span>
            {selectedProduct ? (
              <div className="flex items-center gap-2 bg-blue-600 text-white px-3 py-1.5 rounded-xl text-sm font-bold">
                <span>{selectedProduct}</span>
                <button
                  onClick={() => { setSelectedProduct(''); setProductQuery(''); }}
                  className="w-5 h-5 rounded-full bg-blue-500 hover:bg-blue-400 flex items-center justify-center text-xs font-bold"
                >✕</button>
              </div>
            ) : (
              <span className="text-sm text-gray-400 dark:text-gray-400 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-xl px-3 py-1.5">
                全部（彙總）
              </span>
            )}
            <div className="relative">
              <button
                onClick={() => setShowProductList(v => !v)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-medium border border-blue-200 bg-white text-blue-600 hover:bg-blue-50 transition-all"
              >
                🔍 選擇產品
                <span className="text-xs text-gray-400">({products.length})</span>
              </button>
              {showProductList && (
                <div className="absolute top-10 left-0 z-30 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-2xl shadow-2xl w-72 overflow-hidden">
                  <div className="p-3 border-b border-gray-100 dark:border-gray-700">
                    <input
                      type="text" value={productQuery} onChange={e => setProductQuery(e.target.value)}
                      placeholder="搜尋產品名稱..."
                      className="w-full px-3 py-2 text-sm border border-gray-200 dark:border-gray-600 rounded-xl focus:outline-none focus:border-blue-400 dark:bg-gray-700 dark:text-gray-200 dark:placeholder-gray-500"
                      autoFocus
                    />
                  </div>
                  <div className="max-h-60 overflow-y-auto">
                    <button
                      onClick={() => { setSelectedProduct(''); setProductQuery(''); setShowProductList(false); }}
                      className={`w-full text-left px-4 py-2.5 text-sm hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors border-b border-gray-50 dark:border-gray-700 ${!selectedProduct ? 'font-bold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30' : 'text-gray-600 dark:text-gray-300'}`}
                    >
                      全部（彙總）
                    </button>
                    {filteredProducts.map(p => (
                      <button
                        key={p}
                        onClick={() => { setSelectedProduct(p); setProductQuery(''); setShowProductList(false); }}
                        className={`w-full text-left px-4 py-2.5 text-sm hover:bg-blue-50 dark:hover:bg-blue-900/30 transition-colors ${selectedProduct === p ? 'font-bold text-blue-700 dark:text-blue-400 bg-blue-50 dark:bg-blue-900/30' : 'text-gray-700 dark:text-gray-300'}`}
                      >
                        {p}
                      </button>
                    ))}
                    {filteredProducts.length === 0 && (
                      <p className="text-center text-gray-400 dark:text-gray-500 text-sm py-6">找不到產品</p>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Section selector + Chart style switcher in same row */}
        <div className="flex flex-wrap items-center gap-3 justify-between">
          <div className="flex flex-wrap gap-2">
            {SECTIONS.map(s => (
              <button
                key={s.id}
                onClick={() => setActiveSection(s.id)}
                className={`flex items-center gap-2 px-5 py-2.5 rounded-xl text-base font-bold transition-all border ${
                  activeSection === s.id
                    ? 'bg-blue-600 text-white border-blue-600 shadow-md shadow-blue-200 dark:shadow-blue-900/50'
                    : 'bg-white dark:bg-gray-800 text-gray-500 dark:text-gray-400 border-gray-200 dark:border-gray-600 hover:border-blue-300 dark:hover:border-blue-500 hover:text-blue-600 dark:hover:text-blue-400'
                }`}
              >
                <span>{s.icon}</span>
                <span>{s.label}</span>
                <span className={`text-sm font-normal ${activeSection === s.id ? 'text-blue-200' : 'text-gray-400 dark:text-gray-500'}`}>
                  {s.desc}
                </span>
              </button>
            ))}
          </div>

          {/* Dynamic chart style selector（排行是表格，沒有圖表樣式可選） */}
          {activeSection !== 'rank' && (
            <ChartStyleSelector
              options={currentStyleOptions}
              value={currentStyle}
              onChange={setCurrentStyle}
            />
          )}
        </div>

        {activeSection === 'yoy' && (
          <YoYSection
            comparisonData={activeCompData}
            metric={metric}
            chartStyle={yoyStyle}
            periodYoY={selectedProduct ? null : periodYoY}
            aligned={alignedByYear}
          />
        )}
        {activeSection === 'qoq' && (
          <QoQSection
            comparisonData={activeCompData}
            metric={metric}
            chartStyle={qoqStyle}
            periodYoY={selectedProduct ? null : periodYoY}
          />
        )}
        {activeSection === 'mom' && (
          <MoMSection
            trendData={activeTrendData}
            comparisonData={activeCompData}
            metric={metric}
            chartStyle={momStyle}
            periodYoY={selectedProduct ? null : periodYoY}
          />
        )}
        {activeSection === 'rank' && (
          <RevenueRankingPanel trendData={activeTrendData} metric={metric} firstDate={rankDateBounds?.firstDate} lastDate={rankDateBounds?.lastDate} embedded />
        )}
      </div>
    </ChartCard>
  )
}

/**
 * revenueRanking.js — 營收排行（依年／依月）與「突發高點」的計算（純函式，不相依 React）
 *
 * 用在「老闆視角」與「對比分析」的營收排行區塊。
 *
 * 名詞：
 *   完整期間  資料齊全、可以互相比較的年或月。
 *   未滿期間  還沒過完的月份（當月）、或有資料的月份不到 12 個月的年度。未滿期間照樣列出，
 *             但不給名次、不列入平均／中位數／突發高點的計算——拿半個月去跟整個月比沒有意義。
 *   突發高點  在目前比較的範圍裡明顯高於一般水準的期間。判定方式是統計上常用的「四分位距」規則：
 *             把完整期間的營收由小到大排，取第 1 四分位數 Q1（25%）與第 3 四分位數 Q3（75%），
 *             門檻 = Q3 + 1.5 ×（Q3 − Q1）；營收高於門檻的就是突發高點。
 *             用四分位數而不用「平均 + 幾倍標準差」，是因為平均與標準差本身會被高點拉高。
 *             完整期間少於 4 個、或 Q3 = Q1（數字幾乎都一樣）時不判定，視為沒有突發高點。
 */

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }

/** 已由小到大排好的陣列的分位數（線性內插；q 介於 0~1）。空陣列回傳 null */
export function quantile(sortedAsc, q) {
  const n = sortedAsc.length
  if (!n) return null
  if (n === 1) return sortedAsc[0]
  const pos = (n - 1) * Math.min(1, Math.max(0, q))
  const lo = Math.floor(pos), hi = Math.ceil(pos)
  return sortedAsc[lo] + (sortedAsc[hi] - sortedAsc[lo]) * (pos - lo)
}

export const MIN_PERIODS_FOR_SPIKE = 4

/** 突發高點的門檻（Q3 + 1.5 × IQR）；無法判定時回傳 null */
export function spikeThreshold(values) {
  const sorted = values.map(num).sort((a, b) => a - b)
  if (sorted.length < MIN_PERIODS_FOR_SPIKE) return null
  const q1 = quantile(sorted, 0.25), q3 = quantile(sorted, 0.75)
  const iqr = q3 - q1
  if (!(iqr > 0)) return null
  return q3 + 1.5 * iqr
}

const mean = (arr) => (arr.length ? arr.reduce((s, v) => s + v, 0) / arr.length : null)
const median = (arr) => quantile([...arr].sort((a, b) => a - b), 0.5)

export const LAST_MONTH_GRACE_DAYS = 3

/**
 * 哪些月份算「未滿」→ { 'YYYY-MM': 說明 }
 *   ① 今天所在的月份（currentYM）：還沒過完。
 *   ② 資料最後一天所在的月份，如果那一天離月底還有 3 天以上（lastDate，'YYYY-MM-DD'）：
 *      資料只匯到月中，例如檔案只到 3/6，3 月不能拿來跟其他整個月比。
 *      留 3 天的寬限，是因為月底剛好遇到假日沒有出貨時，最後一筆資料本來就不會落在月底那一天。
 */
export function partialMonthMap({ currentYM = '', lastDate = '', firstDate = '' } = {}) {
  const parse = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''))
    if (!m) return null
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
    const daysInMonth = new Date(y, mo, 0).getDate()
    if (!(mo >= 1 && mo <= 12 && d >= 1 && d <= daysInMonth)) return null
    return { ym: `${m[1]}-${m[2]}`, mo, d, daysInMonth }
  }
  const map = {}
  const last = parse(lastDate), first = parse(firstDate)
  const lastShort = last && last.daysInMonth - last.d >= LAST_MONTH_GRACE_DAYS
  // ③ 範圍第一天所在的月份，如果那一天離月初已經過了 3 天以上（例如範圍從 12/14 開始）
  const firstShort = first && first.d - 1 >= LAST_MONTH_GRACE_DAYS
  if (firstShort) map[first.ym] = `資料從 ${first.mo}/${first.d} 開始`
  if (lastShort) {
    map[last.ym] = firstShort && first.ym === last.ym
      ? `資料只有 ${first.mo}/${first.d}～${last.mo}/${last.d}`
      : `資料只到 ${last.mo}/${last.d}`
  }
  if (/^\d{4}-\d{2}$/.test(String(currentYM || ''))) map[currentYM] = '本月還沒過完'
  return map
}

/**
 * 排行實際涵蓋的日期範圍 = 「看得到的全部資料的起訖日」與「畫面自訂的日期範圍」取交集。
 * 都是 'YYYY-MM-DD' 字串（空字串表示沒有這個界線）。
 * 起訖日要取自不受通路／品牌／產品等篩選影響的資料：只賣幾天的小品牌，最後一筆不在月底並不代表資料沒匯完。
 */
export function scopeDateBounds({ dataFirst = '', dataLast = '', rangeStart = '', rangeEnd = '' } = {}) {
  const s = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '')
  const df = s(dataFirst), dl = s(dataLast), rs = s(rangeStart), re = s(rangeEnd)
  return {
    firstDate: df && rs ? (df > rs ? df : rs) : (df || rs),
    lastDate: dl && re ? (dl < re ? dl : re) : (dl || re),
  }
}

/**
 * 由月份資料組出「依月」的期間清單。
 * @param trendData  [{ yearMonth: 'YYYY-MM', subtotal, quantity }]
 * @param opts.valueKey   取哪個欄位當數值（預設 subtotal）
 * @param opts.currentYM  今天所在的月份 'YYYY-MM'；等於它的那個月視為未滿
 * @param opts.lastDate   資料的最後一天 'YYYY-MM-DD'；離月底還有 3 天以上時那個月視為未滿
 * @param opts.year       只取這一年（'YYYY'）；不給就是全部
 */
export function monthPeriods(trendData, { valueKey = 'subtotal', currentYM = '', lastDate = '', firstDate = '', year = null } = {}) {
  const partial = partialMonthMap({ currentYM, lastDate, firstDate })
  return (Array.isArray(trendData) ? trendData : [])
    .filter(d => d && typeof d.yearMonth === 'string' && /^\d{4}-\d{2}$/.test(d.yearMonth))
    .filter(d => !year || d.yearMonth.slice(0, 4) === String(year))
    .map(d => ({
      key: d.yearMonth,
      label: d.yearMonth,
      value: num(d[valueKey]),
      partial: d.yearMonth in partial,
      partialNote: partial[d.yearMonth] || '',
    }))
    .sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * 由月份資料加總出「依年」的期間清單。
 * 未滿的年度：有資料的月份比「月份最多的那一年」少，或含未滿的月份（見 partialMonthMap）。
 * 用「月份最多的那一年」而不是固定 12，是因為畫面可以篩選月份——例如只看 1~3 月時每一年都是 3 個月，
 * 彼此仍然可以公平比較，不該全部被當成未滿。
 */
export function yearPeriods(trendData, { valueKey = 'subtotal', currentYM = '', lastDate = '', firstDate = '' } = {}) {
  const partialMonths = partialMonthMap({ currentYM, lastDate, firstDate })
  const byYear = new Map()
  for (const d of Array.isArray(trendData) ? trendData : []) {
    if (!d || typeof d.yearMonth !== 'string' || !/^\d{4}-\d{2}$/.test(d.yearMonth)) continue
    const y = d.yearMonth.slice(0, 4)
    const cur = byYear.get(y) || { value: 0, months: new Set(), partialNote: '' }
    cur.value += num(d[valueKey])
    cur.months.add(d.yearMonth)
    if (d.yearMonth in partialMonths) cur.partialNote = `${Number(d.yearMonth.slice(5))} 月未滿（${partialMonths[d.yearMonth]}）`
    byYear.set(y, cur)
  }
  const maxMonths = Math.max(0, ...[...byYear.values()].map(v => v.months.size))
  return [...byYear.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([y, v]) => {
    const months = v.months.size
    const short = months < maxMonths
    const partial = short || !!v.partialNote
    return {
      key: y, label: `${y} 年`, value: v.value, months,
      partial,
      partialNote: !partial ? '' : short ? `只有 ${months} 個月的資料（其他年度最多 ${maxMonths} 個月）` : v.partialNote,
    }
  })
}

export const SORTS = ['valueDesc', 'valueAsc', 'timeDesc', 'timeAsc']

/**
 * 排名＋統計。
 * @param periods  monthPeriods／yearPeriods 的回傳
 * @param opts.sort           'valueDesc'（營收高→低，預設）｜'valueAsc'｜'timeDesc'｜'timeAsc'
 * @param opts.excludeSpikes  true 時突發高點不列入排行（名次在剩下的期間裡重排）；統計不受這個選項影響
 * @returns {
 *   items: [{ key, label, value, partial, partialNote, months?, isSpike, rank, vsMeanPct, share }],
 *   hiddenSpikes: 被排除的突發高點（excludeSpikes 時才有）,
 *   stats: { count, partialCount, total, mean, median, max, min, threshold, spikeCount, spikes, meanExSpikes, countExSpikes }
 * }
 * rank：只有完整期間有名次（營收最高為 1；同額同名次，下一名跳號）；未滿期間為 null。
 * vsMeanPct：與「排除突發高點後的平均」相比的百分比差（未滿期間為 null）。
 * share：佔完整期間合計的比例（0~1；未滿期間為 null）。
 */
export function rankPeriods(periods, { sort = 'valueDesc', excludeSpikes = false } = {}) {
  const all = (Array.isArray(periods) ? periods : []).map(p => ({ ...p, value: num(p.value), partial: !!p.partial }))
  const complete = all.filter(p => !p.partial)
  const values = complete.map(p => p.value)
  const threshold = spikeThreshold(values)
  const isSpike = (p) => !p.partial && threshold != null && p.value > threshold
  const spikes = complete.filter(isSpike)
  const normal = complete.filter(p => !isSpike(p))
  const total = values.reduce((s, v) => s + v, 0)
  const meanAll = mean(values)
  const meanEx = mean(normal.map(p => p.value))

  const ranked = excludeSpikes ? normal : complete
  const byValue = [...ranked].sort((a, b) => b.value - a.value)
  const rankOf = new Map()
  byValue.forEach((p, i) => {
    const prev = byValue[i - 1]
    rankOf.set(p.key, prev && prev.value === p.value ? rankOf.get(prev.key) : i + 1)
  })

  const shown = excludeSpikes ? all.filter(p => !isSpike(p)) : all
  const items = shown.map(p => ({
    ...p,
    isSpike: isSpike(p),
    rank: p.partial ? null : rankOf.get(p.key) ?? null,
    // 平均不是正數時（退貨大於銷貨）百分比沒有意義，不顯示
    vsMeanPct: p.partial || !(meanEx > 0) ? null : (p.value - meanEx) / meanEx * 100,
    share: p.partial || !(total > 0) ? null : p.value / total,
  }))
  // 依營收排序時，未滿的期間（沒有名次）一律排在最後，不會因為數字小而跑到「由低到高」的第一列
  const partialLast = (a, b) => (a.partial ? 1 : 0) - (b.partial ? 1 : 0)
  const sorters = {
    valueDesc: (a, b) => partialLast(a, b) || b.value - a.value || a.key.localeCompare(b.key),
    valueAsc: (a, b) => partialLast(a, b) || a.value - b.value || a.key.localeCompare(b.key),
    timeDesc: (a, b) => b.key.localeCompare(a.key),
    timeAsc: (a, b) => a.key.localeCompare(b.key),
  }
  items.sort(sorters[sort] || sorters.valueDesc)

  return {
    items,
    hiddenSpikes: excludeSpikes ? spikes.map(p => ({ key: p.key, label: p.label, value: p.value })) : [],
    stats: {
      count: complete.length,
      partialCount: all.length - complete.length,
      total,
      mean: meanAll,
      median: values.length ? median(values) : null,
      max: values.length ? Math.max(...values) : null,
      min: values.length ? Math.min(...values) : null,
      threshold,
      spikeCount: spikes.length,
      spikes: spikes.map(p => ({ key: p.key, label: p.label, value: p.value })).sort((a, b) => b.value - a.value),
      meanExSpikes: meanEx,
      countExSpikes: normal.length,
    },
  }
}

/** 月份資料裡出現過的年份（新→舊） */
export function yearsIn(trendData) {
  const s = new Set()
  for (const d of Array.isArray(trendData) ? trendData : []) {
    if (d && typeof d.yearMonth === 'string' && /^\d{4}-\d{2}$/.test(d.yearMonth)) s.add(d.yearMonth.slice(0, 4))
  }
  return [...s].sort((a, b) => b.localeCompare(a))
}

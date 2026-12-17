/**
 * expenseMissing.js — 拿「參考期間」有過的費用項目，找出某個月還沒有上傳的（純函式，不相依 React）
 *
 * 參考期間：2026 上半年（2026-01 ~ 2026-06）。
 *   固定項目  參考期間裡至少 3 個月有這一項 → 這個月沒有就列為「還沒上傳」。
 *   偶爾項目  不到 3 個月 → 另外列出，不算缺漏（例如印刷品、一次性的廣告）。
 *
 * 同一項費用在不同月份的名稱可能不同，比對分兩層：
 *   ① 去掉空白、括號內的說明、結尾的「薪資／薪水／月薪」後相同 → 已上傳
 *      （「李瑞雪（電商專員）」＝「李瑞雪薪資」）。
 *   ② 同類別裡，一個名稱的字依序都出現在另一個名稱裡（「其他運費」與「其他物流運費」）→ 可能已上傳，
 *      列出來讓人確認，不直接當成已上傳，也不算缺漏。
 * 只看金額不是 0 的費用列。
 */
export const REF_MONTHS = ['2026-01', '2026-02', '2026-03', '2026-04', '2026-05', '2026-06']
export const REF_LABEL = '2026 上半年'
export const REGULAR_MIN_MONTHS = 3

/** 已經停用的費用：from 起的月份不再比對（之前的月份與既有的費用記錄不受影響） */
export const STOPPED_ITEMS = [
  { label: '震旦影印機計張費', from: '2026-10' },   // 已退租，最後一筆是 2026-09
]

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0 }
const amountOf = (i) => (num(i.count) > 0 && num(i.unitCost) > 0 ? num(i.count) * num(i.unitCost) : num(i.amount))

export function normalizeLabel(label) {
  const s = String(label ?? '').normalize('NFKC').toLowerCase()
  const base = s.replace(/\([^)]*\)/g, '').replace(/\s+/g, '')
  // 名稱整個寫在括號裡時，拿掉括號就什麼都不剩，改用原字串
  return base.replace(/(薪資|薪水|月薪)$/, '') || base || s.replace(/\s+/g, '')
}

/** 較短的名稱（至少 3 個字）的每個字，依序都出現在較長的名稱裡，而且長度至少是它的一半 */
export function looksRenamed(a, b) {
  const [s, l] = a.length <= b.length ? [[...a], [...b]] : [[...b], [...a]]
  if (s.length < 3 || s.length * 2 < l.length) return false
  let k = 0
  for (const ch of l) if (ch === s[k]) k++
  return k === s.length
}

const validItems = (list) => (Array.isArray(list) ? list : []).filter(i => i && normalizeLabel(i.label) && amountOf(i) !== 0)

/** 參考期間的費用項目：[{ key, category, label, months, avg, regular }]，固定的在前、金額大的在前 */
export function referenceItems(expenses, refMonths = REF_MONTHS) {
  const map = new Map()
  for (const ym of refMonths) {
    for (const i of validItems(expenses?.[ym])) {
      const key = normalizeLabel(i.label)
      const cur = map.get(key) || { key, months: new Set(), sum: 0 }
      cur.months.add(ym)
      cur.sum += amountOf(i)
      cur.category = i.category || '其他'   // 名稱與類別用參考期間裡最近一次的寫法
      cur.label = String(i.label).trim()
      map.set(key, cur)
    }
  }
  return [...map.values()]
    .map(r => ({ key: r.key, category: r.category, label: r.label, months: r.months.size, avg: r.sum / r.months.size, regular: r.months.size >= REGULAR_MIN_MONTHS }))
    .sort((a, b) => (b.regular ? 1 : 0) - (a.regular ? 1 : 0) || b.avg - a.avg)
}

/**
 * 某個月的比對結果。
 * @returns { missing, maybe: [{...ref, matched}], occasional, uploaded, regularCount, missingAvg }
 *   missing 固定項目裡還沒上傳的；maybe 固定項目裡名稱不同、可能已上傳的；
 *   occasional 偶爾項目裡這個月沒有的；uploaded 固定項目裡已上傳的；missingAvg 還沒上傳的月平均合計。
 */
export function checkMonth(expenses, month, refMonths = REF_MONTHS) {
  const stopped = new Set(STOPPED_ITEMS.filter(x => month >= x.from).map(x => normalizeLabel(x.label)))
  const refs = referenceItems(expenses, refMonths).filter(r => !stopped.has(r.key))
  const refKeys = new Set(refs.map(r => r.key))
  const items = validItems(expenses?.[month]).map(i => ({ key: normalizeLabel(i.label), category: i.category || '其他', label: String(i.label).trim() }))
  const keys = new Set(items.map(i => i.key))
  // 已經對到某個參考項目的費用列，不能再拿來當另一項「換了名稱」的候選
  const free = items.filter(i => !refKeys.has(i.key))
  const out = { missing: [], maybe: [], occasional: [], uploaded: [] }
  for (const r of refs) {
    if (keys.has(r.key)) { if (r.regular) out.uploaded.push(r); continue }
    if (!r.regular) { out.occasional.push(r); continue }
    const hit = free.find(i => i.category === r.category && looksRenamed(i.key, r.key))
    if (hit) out.maybe.push({ ...r, matched: hit.label })
    else out.missing.push(r)
  }
  return { ...out, regularCount: refs.filter(r => r.regular).length, missingAvg: out.missing.reduce((s, r) => s + r.avg, 0) }
}

/** 參考期間之後、到 currentYM 為止，還有缺漏的月份：[{ month, missing }]（新 → 舊） */
export function monthsWithMissing(expenses, currentYM, refMonths = REF_MONTHS) {
  const out = []
  if (!/^\d{4}-\d{2}$/.test(String(currentYM || ''))) return out
  let [y, m] = refMonths[refMonths.length - 1].split('-').map(Number)
  for (let guard = 0; guard < 240; guard++) {
    m++; if (m > 12) { m = 1; y++ }
    const ym = `${y}-${String(m).padStart(2, '0')}`
    if (ym > currentYM) break
    const missing = checkMonth(expenses, ym, refMonths).missing.length
    if (missing) out.unshift({ month: ym, missing })
  }
  return out
}

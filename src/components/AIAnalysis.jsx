import { useState, useRef, useEffect, useCallback } from 'react'
import * as XLSX from 'xlsx'
import { buildAIPayload, buildPrompt, buildChatMessages, streamAnalysis, EXTRA_PROMPT_MAX, clampExtraPrompt } from '../utils/aiAnalyst'
import { mergeAnalysisHistory } from '../utils/aiHistory'
import { supabase, supabaseReady } from '../config/supabase'
import { deepQuery } from '../utils/textToSql'
import { getStoredApiKey, setStoredApiKey } from '../utils/ai'
import { resolveModel, FALLBACK_MODEL } from '../utils/aiModels'
import { saveModelForUse, getCachedModelList, refreshModelList } from '../utils/aiModelConfig'
import { useAiModelConfig } from '../hooks/useAiModelConfig'
import AiModelSelect from './AiModelSelect'
import { normalizeAiMarkup, aiTextToPlain } from '../utils/aiText'
import { renderAiInline } from './AiInline'
import {
  RadarChart, Radar, PolarGrid, PolarAngleAxis, PolarRadiusAxis,
  BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend,
  PieChart, Pie, Cell, ResponsiveContainer,
} from 'recharts'

const CHART_COLORS = ['#3B82F6','#10B981','#F59E0B','#EF4444','#8B5CF6','#06B6D4','#F97316','#84CC16','#EC4899','#6366F1']
const RADIAN = Math.PI / 180
function PiePct({ cx, cy, midAngle, innerRadius, outerRadius, percent }) {
  if (percent < 0.04) return null
  const r = innerRadius + (outerRadius - innerRadius) * 0.5
  return (
    <text x={cx + r * Math.cos(-midAngle * RADIAN)} y={cy + r * Math.sin(-midAngle * RADIAN)}
      fill="white" textAnchor="middle" dominantBaseline="central" fontSize={14} fontWeight={700}>
      {Math.round(percent * 100)}%
    </text>
  )
}

function fmtAI(v) {
  if (!v && v !== 0) return '—'
  if (v >= 1e8) return (v / 1e8).toFixed(0) + '億'
  if (v >= 1e4) return (v / 1e4).toFixed(0) + '萬'
  return Math.round(v).toLocaleString()
}

// ─── Chart Dashboard for AI Panel ─────────────────────────────────────────────
function AIChartDashboard({ salesData }) {
  const [chartTab, setChartTab] = useState('bar')
  const { brandData = [], productData = [], channelData = [], channelTypeData = [], summary = {}, trendData = [] } = salesData

  const top8Brands = brandData.slice(0, 8)
  const top10Products = productData.slice(0, 10)
  const metricLabel = '銷售金額'

  // Radar: top 5 brands normalized scores
  const radarBrands = brandData.slice(0, 6)
  const maxSubtotal = Math.max(1, ...radarBrands.map(d => d.subtotal))
  const maxQty = Math.max(1, ...radarBrands.map(d => d.quantity))
  const maxCount = Math.max(1, ...radarBrands.map(d => d.count))
  const radarData = [
    { axis: '銷售金額', ...Object.fromEntries(radarBrands.map(d => [d.name, Math.round(d.subtotal / maxSubtotal * 100)])) },
    { axis: '銷售數量', ...Object.fromEntries(radarBrands.map(d => [d.name, Math.round(d.quantity / maxQty * 100)])) },
    { axis: '訂單筆數', ...Object.fromEntries(radarBrands.map(d => [d.name, Math.round(d.count / maxCount * 100)])) },
  ]

  // KPI color blocks
  const kpis = [
    { label: '總銷售金額', value: fmtAI(summary.totalSales), sub: '元', color: 'from-blue-500 to-blue-700' },
    { label: '銷售數量', value: fmtAI(summary.totalQty), sub: '件', color: 'from-emerald-500 to-teal-600' },
    { label: '訂單筆數', value: fmtAI(summary.orderCount), sub: '筆', color: 'from-violet-500 to-purple-600' },
    { label: '客戶數', value: fmtAI(summary.customerCount), sub: '人', color: 'from-amber-500 to-orange-500' },
    { label: '品項數', value: fmtAI(summary.productCount), sub: '項', color: 'from-rose-500 to-pink-600' },
    { label: '平均折扣', value: summary.avgDiscount > 0 ? Math.round(summary.avgDiscount * 100) + '%' : '無', sub: '', color: 'from-cyan-500 to-sky-600' },
  ]

  const TABS = [
    { id: 'kpi', label: '📊 KPI 色塊' },
    { id: 'bar', label: '📈 長條圖' },
    { id: 'pie', label: '🥧 圓餅圖' },
    { id: 'radar', label: '🕸️ 雷達圖' },
  ]

  return (
    <div className="space-y-4">
      <div className="flex gap-1 bg-gray-100 dark:bg-gray-700 p-1 rounded-xl flex-wrap">
        {TABS.map(t => (
          <button key={t.id} onClick={() => setChartTab(t.id)}
            className={`px-4 py-2 rounded-lg text-base font-medium transition-all flex-1 min-w-fit ${chartTab === t.id ? 'bg-white dark:bg-gray-600 text-blue-700 dark:text-blue-400 shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'}`}>
            {t.label}
          </button>
        ))}
      </div>

      {/* KPI 色塊 */}
      {chartTab === 'kpi' && (
        <div className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            {kpis.map(k => (
              <div key={k.label} className={`bg-gradient-to-br ${k.color} rounded-2xl p-5 text-white`}>
                <p className="text-base text-white/70 font-medium">{k.label}</p>
                <p className="text-3xl font-black mt-1">{k.value}</p>
                {k.sub && <p className="text-base text-white/60 mt-0.5">{k.sub}</p>}
              </div>
            ))}
          </div>
          {top8Brands.length > 0 && (
            <div className="bg-gray-50 dark:bg-gray-700/50 rounded-xl p-4">
              <p className="text-base font-bold text-gray-700 dark:text-gray-200 mb-3">品牌銷售排行</p>
              <div className="space-y-2">
                {top8Brands.map((b, i) => {
                  const pct = top8Brands[0].subtotal > 0 ? b.subtotal / top8Brands[0].subtotal * 100 : 0
                  return (
                    <div key={b.name}>
                      <div className="flex justify-between text-base mb-1">
                        <span className="text-gray-700 dark:text-gray-200 font-medium break-words max-w-[60%]">{b.name}</span>
                        <span className="font-mono font-bold text-gray-800 dark:text-gray-100">{fmtAI(b.subtotal)}</span>
                      </div>
                      <div className="h-2 bg-gray-200 dark:bg-gray-600 rounded-full overflow-hidden">
                        <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: CHART_COLORS[i % CHART_COLORS.length] }} />
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 長條圖 */}
      {chartTab === 'bar' && (
        <div className="space-y-4">
          {top10Products.length > 0 && (
            <div>
              <p className="text-base font-bold text-gray-700 dark:text-gray-200 mb-3">產品銷售 Top 10</p>
              <ResponsiveContainer width="100%" height={320}>
                <BarChart data={top10Products} layout="vertical" margin={{ top: 4, right: 60, left: 10, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" horizontal={false} />
                  <XAxis type="number" tickFormatter={fmtAI} tick={{ fontSize: 13, fill: '#9ca3af' }} axisLine={false} />
                  <YAxis type="category" dataKey="name" tick={{ fontSize: 13, fill: '#374151' }} width={130} />
                  <Tooltip formatter={v => v.toLocaleString()} />
                  <Bar dataKey="subtotal" name={metricLabel} radius={[0, 6, 6, 0]} maxBarSize={22}>
                    {top10Products.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          {top8Brands.length > 0 && (
            <div>
              <p className="text-base font-bold text-gray-700 dark:text-gray-200 mb-3">品牌銷售 Top 8</p>
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={top8Brands} margin={{ top: 4, right: 20, left: 10, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f3f4f6" vertical={false} />
                  <XAxis dataKey="name" tick={{ fontSize: 12, fill: '#6b7280' }} />
                  <YAxis tickFormatter={fmtAI} tick={{ fontSize: 13, fill: '#9ca3af' }} width={55} />
                  <Tooltip formatter={v => v.toLocaleString()} />
                  <Bar dataKey="subtotal" name={metricLabel} radius={[6,6,0,0]} maxBarSize={50}>
                    {top8Brands.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      )}

      {/* 圓餅圖 */}
      {chartTab === 'pie' && (
        <div className="space-y-4">
          {top8Brands.length > 0 && (
            <div>
              <p className="text-base font-bold text-gray-700 dark:text-gray-200 mb-3">品牌銷售佔比</p>
              <ResponsiveContainer width="100%" height={300}>
                <PieChart>
                  <Pie data={top8Brands} dataKey="subtotal" nameKey="name" cx="50%" cy="50%" outerRadius="70%" labelLine={false} label={PiePct}>
                    {top8Brands.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                  </Pie>
                  <Tooltip formatter={v => v.toLocaleString()} />
                  <Legend wrapperStyle={{ fontSize: 13 }} formatter={(v, e) => `${v} (${fmtAI(e.payload.subtotal)})`} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
          {channelData.length > 0 && (
            <div>
              <p className="text-base font-bold text-gray-700 dark:text-gray-200 mb-3">通路銷售佔比</p>
              <ResponsiveContainer width="100%" height={240}>
                <PieChart>
                  <Pie data={channelData} dataKey="subtotal" nameKey="name" cx="50%" cy="50%" outerRadius="65%" labelLine={false} label={PiePct}>
                    {channelData.map((_, i) => <Cell key={i} fill={CHART_COLORS[i % CHART_COLORS.length]} />)}
                  </Pie>
                  <Tooltip formatter={v => v.toLocaleString()} />
                  <Legend wrapperStyle={{ fontSize: 13 }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      )}

      {/* 雷達圖 */}
      {chartTab === 'radar' && (
        <div>
          {radarBrands.length < 2 ? (
            <div className="flex items-center justify-center h-48 text-base text-gray-400 dark:text-gray-500">需要至少 2 個品牌才能顯示雷達圖</div>
          ) : (
            <>
              <p className="text-base font-bold text-gray-700 dark:text-gray-200 mb-1">品牌多維績效雷達（正規化 0-100）</p>
              <p className="text-sm text-gray-400 dark:text-gray-500 mb-3">各指標以最高值為 100 分比例計算</p>
              <ResponsiveContainer width="100%" height={340}>
                <RadarChart data={radarData} margin={{ top: 10, right: 30, bottom: 10, left: 30 }}>
                  <PolarGrid />
                  <PolarAngleAxis dataKey="axis" tick={{ fontSize: 14, fontWeight: 600 }} />
                  <PolarRadiusAxis angle={30} domain={[0, 100]} tick={{ fontSize: 12, fill: '#9ca3af' }} />
                  {radarBrands.map((b, i) => (
                    <Radar key={b.name} name={b.name} dataKey={b.name}
                      stroke={CHART_COLORS[i % CHART_COLORS.length]}
                      fill={CHART_COLORS[i % CHART_COLORS.length]}
                      fillOpacity={0.15} strokeWidth={2} />
                  ))}
                  <Legend wrapperStyle={{ fontSize: 13 }} />
                  <Tooltip formatter={(v, n) => [`${v} 分`, n]} />
                </RadarChart>
              </ResponsiveContainer>
            </>
          )}
        </div>
      )}
    </div>
  )
}

// ─── 問答附件處理 ────────────────────────────────────────────────────────────
// 圖片 → 縮到長邊 1600px 的 JPEG（省 token）；PDF → base64；Excel/CSV/文字 → 轉文字
const readAsDataURL = (file) => new Promise((res, rej) => {
  const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file)
})
const readAsArrayBuffer = (file) => new Promise((res, rej) => {
  const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsArrayBuffer(file)
})

async function processChatFile(file) {
  const name = file.name
  const ext = (name.split('.').pop() || '').toLowerCase()

  if (file.type.startsWith('image/')) {
    if (file.size > 15 * 1024 * 1024) throw new Error(`圖片「${name}」超過 15MB`)
    const dataUrl = await readAsDataURL(file)
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(`圖片「${name}」無法讀取`)); i.src = dataUrl })
    const MAX = 1600
    const scale = Math.min(1, MAX / Math.max(img.width, img.height))
    let b64, mime, thumb
    if (scale === 1 && file.size < 1.5 * 1024 * 1024) {
      b64 = dataUrl.split(',')[1]; mime = file.type; thumb = dataUrl
    } else {
      const c = document.createElement('canvas')
      c.width = Math.round(img.width * scale); c.height = Math.round(img.height * scale)
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
      const out = c.toDataURL('image/jpeg', 0.85)
      b64 = out.split(',')[1]; mime = 'image/jpeg'; thumb = out
    }
    return { name, kind: 'image', mime, dataB64: b64, thumb }
  }

  if (ext === 'pdf' || file.type === 'application/pdf') {
    if (file.size > 8 * 1024 * 1024) throw new Error(`PDF「${name}」超過 8MB，請先壓縮或拆頁`)
    const dataUrl = await readAsDataURL(file)
    return { name, kind: 'pdf', mime: 'application/pdf', dataB64: dataUrl.split(',')[1] }
  }

  if (['xls', 'xlsx', 'csv'].includes(ext)) {
    if (file.size > 15 * 1024 * 1024) throw new Error(`表格「${name}」超過 15MB`)
    const buf = await readAsArrayBuffer(file)
    const wb = XLSX.read(new Uint8Array(buf), { type: 'array', cellDates: false })
    const ws = wb.Sheets[wb.SheetNames[0]]
    let csv = XLSX.utils.sheet_to_csv(ws)
    const CAP = 20000
    if (csv.length > CAP) csv = csv.slice(0, CAP) + `\n…（內容過長已截斷，僅含前 ${CAP.toLocaleString()} 字）`
    return { name, kind: 'text', text: `（工作表「${wb.SheetNames[0]}」，CSV 格式）\n${csv}` }
  }

  if (['txt', 'md', 'json', 'log'].includes(ext) || file.type.startsWith('text/')) {
    if (file.size > 2 * 1024 * 1024) throw new Error(`文字檔「${name}」超過 2MB`)
    let text = await file.text()
    const CAP = 20000
    if (text.length > CAP) text = text.slice(0, CAP) + `\n…（內容過長已截斷）`
    return { name, kind: 'text', text }
  }

  throw new Error(`不支援的檔案類型「${name}」（支援：圖片、PDF、Excel/CSV、TXT）`)
}

// ─── 問答泡泡的輕量文字渲染（**粗體**、• 條列、換行；表格退化為等寬文字）────
// AI 偶爾會不聽話輸出 HTML 標籤（例如 <span style="color:red">、表格裡的 <br>）：
// 問答泡泡只顯示純文字，標籤一律拆掉、<br> 換成換行（見 utils/aiText.js；不動 "<15%" 這種比較符號）。

// 行內格式：**粗體**（其餘原樣）
function chatInline(str) {
  return str.split(/(\*\*[^*]+\*\*)/g).map((p, i) =>
    p.startsWith('**') && p.endsWith('**')
      ? <strong key={i} className="font-bold">{p.slice(2, -2)}</strong>
      : <span key={i}>{p}</span>
  )
}

export function ChatText({ text }) {
  const lines = aiTextToPlain(text).split('\n')
  return (
    <div className="leading-relaxed">
      {lines.map((line, i) => {
        // ### 標題 → 粗體小標
        const h = line.match(/^\s*#{1,4}\s+(.*)$/)
        if (h) return <p key={i} className="font-black mt-2.5 mb-1">{chatInline(h[1])}</p>
        // * / - 條列（支援縮排巢狀）→ • 縮排
        const b = line.match(/^(\s*)[*\-•]\s+(.*)$/)
        if (b) {
          const depth = Math.min(3, Math.round(b[1].length / 2))
          return (
            <p key={i} className="flex gap-1.5 my-0.5" style={{ paddingLeft: depth * 16 }}>
              <span className="opacity-60 flex-shrink-0">•</span>
              <span>{chatInline(b[2])}</span>
            </p>
          )
        }
        // --- 分隔線
        if (/^\s*-{3,}\s*$/.test(line)) return <div key={i} className="border-t border-current opacity-20 my-2" />
        // 空行 → 小間距
        if (!line.trim()) return <div key={i} className="h-2" />
        // 表格列退化為等寬字
        if (/^\s*\|.*\|\s*$/.test(line)) return <p key={i} className="font-mono text-xs whitespace-pre overflow-x-auto">{line}</p>
        return <p key={i} className="my-0.5">{chatInline(line)}</p>
      })}
    </div>
  )
}

const CHAT_SUGGESTIONS = [
  '今年哪個通路衰退最多？為什麼？',
  '好漢草這一年表現如何？',
  '哪些客戶貢獻下滑需要注意？',
  '下個月我該把資源放在哪裡？',
]

const ANALYSIS_TYPES = [
  { value: 'comprehensive', label: '📊 完整分析', desc: '全面評估所有面向',    color: 'from-blue-600 to-indigo-600',   light: 'bg-blue-600' },
  { value: 'channel',       label: '🏪 通路分析', desc: '通路深度洞察與優化',  color: 'from-emerald-500 to-teal-600',  light: 'bg-emerald-600' },
  { value: 'channelDev',    label: '🧭 通路開發維護', desc: '經銷分級、新通路、90天計畫', color: 'from-teal-500 to-cyan-600', light: 'bg-teal-600' },
  { value: 'product',       label: '🎯 產品開發', desc: '產品策略與新品建議',  color: 'from-violet-500 to-purple-600', light: 'bg-violet-600' },
  { value: 'growth',        label: '🚀 成長策略', desc: '25% 年度成長計畫',   color: 'from-amber-500 to-orange-500',  light: 'bg-amber-600' },
]

const SECTION_THEMES = [
  { grad: 'from-blue-500 to-blue-700',       bg: 'bg-blue-50 dark:bg-blue-900/20',    border: 'border-blue-100 dark:border-blue-700/50',    text: 'text-blue-800 dark:text-blue-300',    dot: 'bg-blue-500',    num: 'bg-blue-600' },
  { grad: 'from-emerald-500 to-teal-600',    bg: 'bg-emerald-50 dark:bg-emerald-900/20', border: 'border-emerald-100 dark:border-emerald-700/50', text: 'text-emerald-800 dark:text-emerald-300', dot: 'bg-emerald-500', num: 'bg-emerald-600' },
  { grad: 'from-violet-500 to-purple-600',   bg: 'bg-violet-50 dark:bg-violet-900/20',  border: 'border-violet-100 dark:border-violet-700/50',  text: 'text-violet-800 dark:text-violet-300',  dot: 'bg-violet-500',  num: 'bg-violet-600' },
  { grad: 'from-amber-500 to-orange-600',    bg: 'bg-amber-50 dark:bg-amber-900/20',   border: 'border-amber-100 dark:border-amber-700/50',   text: 'text-amber-800 dark:text-amber-300',   dot: 'bg-amber-500',   num: 'bg-amber-600' },
  { grad: 'from-rose-500 to-pink-600',       bg: 'bg-rose-50 dark:bg-rose-900/20',    border: 'border-rose-100 dark:border-rose-700/50',    text: 'text-rose-800 dark:text-rose-300',    dot: 'bg-rose-500',    num: 'bg-rose-600' },
  { grad: 'from-cyan-500 to-sky-600',        bg: 'bg-cyan-50 dark:bg-cyan-900/20',    border: 'border-cyan-100 dark:border-cyan-700/50',    text: 'text-cyan-800 dark:text-cyan-300',    dot: 'bg-cyan-500',    num: 'bg-cyan-600' },
  { grad: 'from-indigo-500 to-blue-600',     bg: 'bg-indigo-50 dark:bg-indigo-900/20',  border: 'border-indigo-100 dark:border-indigo-700/50',  text: 'text-indigo-800 dark:text-indigo-300',  dot: 'bg-indigo-500',  num: 'bg-indigo-600' },
]

const TYPE_LABELS = { comprehensive: '完整分析', channel: '通路分析', channelDev: '通路開發維護', product: '產品開發', growth: '成長策略' }
const HISTORY_KEY = 'ai_analysis_history'

function getHistory() {
  try { return JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]') } catch { return [] }
}
function addToHistory(entry) {
  const h = getHistory()
  h.unshift(entry)
  if (h.length > 30) h.splice(30)
  localStorage.setItem(HISTORY_KEY, JSON.stringify(h))
}

// ─── Supabase DB 儲存/載入 ────────────────────────────────────────────────────
async function saveAnalysisToDb(user, entry) {
  if (!user || !supabaseReady) return null
  try {
    const { data, error } = await supabase
      .from('ai_analysis_records')
      .insert({
        user_id: user.id,
        type: entry.type,
        filename: entry.filename,
        content: entry.content,
        preview: entry.preview,
      })
      .select('id')
      .single()
    if (error) throw error
    return data?.id ?? null
  } catch { return null }
}

async function loadAnalysisFromDb(user) {
  if (!user || !supabaseReady) return []
  try {
    const { data, error } = await supabase
      .from('ai_analysis_records')
      .select('id, type, filename, content, preview, created_at')
      .order('created_at', { ascending: false })
      .limit(100)
    if (error) throw error
    return (data || []).map(r => ({
      id: r.id,
      type: r.type,
      filename: r.filename,
      content: r.content,
      preview: r.preview,
      date: new Date(r.created_at).toLocaleDateString('zh-TW'),
      fromDb: true,
    }))
  } catch { return [] }
}

async function deleteAnalysisFromDb(user, id) {
  if (!user || !supabaseReady) return
  try {
    await supabase.from('ai_analysis_records').delete().eq('id', id).eq('user_id', user.id)
  } catch { /* 靜默 */ }
}
function makeFilename(type) {
  const d = new Date().toISOString().slice(0, 10)
  return `${d}_${TYPE_LABELS[type] || type}.md`
}
async function saveToServer(filename, content) {
  try {
    const res = await fetch('/api/save-analysis', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, content }),
    })
    if (!res.ok) return null
    const json = await res.json()
    return json.path || null
  } catch { return null }
}

// ─── Inline markdown renderer ─────────────────────────────────────────────────
// 粗體／行內程式碼／斜體，加上 <br> 換行與底線、螢光、刪除線、上下標（文字須先經過 normalizeAiMarkup）
const INLINE_CLASSES = {
  strong: 'font-bold text-gray-900 dark:text-gray-100',
  code: 'bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 px-1.5 py-0.5 rounded text-xs font-mono border border-blue-100 dark:border-blue-700/50',
  em: 'italic text-gray-600 dark:text-gray-300',
}
function renderInline(text) {
  return renderAiInline(text, INLINE_CLASSES)
}

// ─── Section content renderer ─────────────────────────────────────────────────
function SectionContent({ lines, theme }) {
  const elements = []
  let listType = null, listItems = [], inCode = false, codeLines = [], tableBuffer = []

  const flushList = (key) => {
    if (!listItems.length) return
    if (listType === 'ul') {
      elements.push(
        <ul key={`ul-${key}`} className="my-2.5 space-y-1.5 pl-0">
          {listItems.map((item, j) => (
            <li key={j} className="flex items-start gap-2.5 leading-relaxed">
              <span className={`mt-1.5 w-2 h-2 rounded-full flex-shrink-0 ${theme?.dot || 'bg-blue-400'}`} />
              <span className="text-base text-gray-700 dark:text-gray-200">{renderInline(item)}</span>
            </li>
          ))}
        </ul>
      )
    } else {
      elements.push(
        <ol key={`ol-${key}`} className="my-2.5 space-y-1.5 pl-0">
          {listItems.map((item, j) => (
            <li key={j} className="flex items-start gap-2.5 leading-relaxed">
              <span className={`flex-shrink-0 w-5 h-5 rounded-full text-white text-xs font-bold flex items-center justify-center ${theme?.num || 'bg-blue-600'}`}>{j + 1}</span>
              <span className="text-sm text-gray-700 dark:text-gray-200 mt-0.5">{renderInline(item)}</span>
            </li>
          ))}
        </ol>
      )
    }
    listItems = []; listType = null
  }

  const flushTable = (key) => {
    if (!tableBuffer.length) return
    const isSep = l => /^\|[\s|:-]+\|?\s*$/.test(l.trim())
    const parseRow = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim())
    const rows = tableBuffer.filter(l => !isSep(l))
    const [header, ...body] = rows
    const headers = parseRow(header || '')
    const numCols = Math.max(headers.length, ...body.map(r => parseRow(r).length))
    const thBg = theme?.num ? '' : 'bg-blue-600'
    elements.push(
      <div key={`tbl-${key}`} className="my-3 overflow-x-auto rounded-xl border border-gray-200 dark:border-gray-600">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className={`${theme ? '' : thBg}`} style={theme ? { background: theme.num?.replace('bg-', '') } : {}}>
              {headers.map((h, j) => (
                <th key={j} className={`px-3 py-2 text-left font-bold text-xs whitespace-nowrap ${theme ? theme.text + ' bg-opacity-20' : 'text-white'}`}
                  style={theme ? { background: 'rgba(0,0,0,0.08)', color: 'inherit' } : {}}>
                  {renderInline(h)}
                </th>
              ))}
              {Array.from({ length: Math.max(0, numCols - headers.length) }).map((_, j) => <th key={`ph-${j}`} />)}
            </tr>
          </thead>
          <tbody>
            {body.map((row, ri) => {
              const cells = parseRow(row)
              return (
                <tr key={ri} className={ri % 2 === 0 ? 'bg-gray-50 dark:bg-gray-800/40' : 'bg-white dark:bg-gray-800'} style={{ borderBottom: '1px solid #f3f4f6' }}>
                  {cells.map((c, ci) => (
                    <td key={ci} className="px-3 py-1.5 text-gray-700 dark:text-gray-200">{renderInline(c)}</td>
                  ))}
                  {Array.from({ length: Math.max(0, numCols - cells.length) }).map((_, j) => <td key={`pc-${j}`} />)}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    )
    tableBuffer = []
  }

  lines.forEach((line, i) => {
    const isTableRow = line.trim().startsWith('|') && line.trim().endsWith('|')
    if (isTableRow) {
      if (listType) flushList(i)
      tableBuffer.push(line)
      return
    }
    if (tableBuffer.length) flushTable(i)

    if (line.startsWith('```')) {
      if (inCode) {
        elements.push(
          <pre key={`code-${i}`} className="bg-gray-900 text-emerald-300 rounded-xl p-4 text-xs overflow-x-auto my-3 font-mono leading-relaxed">
            {codeLines.join('\n')}
          </pre>
        )
        codeLines = []; inCode = false
      } else { flushList(i); inCode = true }
      return
    }
    if (inCode) { codeLines.push(line); return }

    if (line.startsWith('### ')) {
      flushList(i)
      elements.push(
        <h3 key={`h3-${i}`} className={`text-base font-bold mt-4 mb-2 flex items-center gap-2 ${theme?.text || 'text-gray-800 dark:text-gray-100'}`}>
          <span className={`w-1 h-3.5 rounded-full flex-shrink-0 ${theme?.num || 'bg-blue-600'}`} />
          {renderInline(line.slice(4))}
        </h3>
      )
    } else if (line.startsWith('#### ')) {
      flushList(i)
      elements.push(
        <h4 key={`h4-${i}`} className="text-sm font-semibold text-gray-500 dark:text-gray-400 mt-3 mb-1 uppercase tracking-wider">
          {renderInline(line.slice(5))}
        </h4>
      )
    } else if (/^[-*] /.test(line)) {
      if (listType !== 'ul') flushList(i); listType = 'ul'; listItems.push(line.slice(2))
    } else if (/^\d+\. /.test(line)) {
      if (listType !== 'ol') flushList(i); listType = 'ol'; listItems.push(line.replace(/^\d+\. /, ''))
    } else if (/^-{3,}$/.test(line.trim())) {
      // 只在上一個元素不是 hr 時才渲染，避免連續 --- 堆疊
      flushList(i)
      const last = elements[elements.length - 1]
      if (!last || last.type !== 'hr') {
        elements.push(<hr key={`hr-${i}`} className="border-gray-200 dark:border-gray-600 my-3" />)
      }
    } else if (line.trim() === '') {
      flushList(i)
    } else {
      flushList(i)
      elements.push(
        <p key={`p-${i}`} className="text-base text-gray-700 dark:text-gray-200 leading-relaxed mb-1">
          {renderInline(line)}
        </p>
      )
    }
  })
  flushList('end')
  flushTable('end')
  return <>{elements}</>
}

// ─── Full markdown report with beautiful section cards ─────────────────────────
export function MarkdownReport({ text, analysisType }) {
  const typeInfo = ANALYSIS_TYPES.find(t => t.value === analysisType)
  // 模型夾帶的 HTML 標籤先轉成 Markdown／行內標記（表格儲存格裡的 <br> 會變成真正的換行）
  const lines = normalizeAiMarkup(text).split('\n')
  let docTitle = ''
  const sections = []
  let preLines = [], curr = null

  for (const line of lines) {
    if (line.startsWith('# ') && !docTitle) { docTitle = line.slice(2) }
    else if (line.startsWith('## ')) {
      if (curr) sections.push(curr)
      else if (preLines.length) sections.push({ title: null, lines: preLines })
      curr = { title: line.slice(3), lines: [] }
    } else {
      if (curr) curr.lines.push(line)
      else preLines.push(line)
    }
  }
  if (curr) sections.push(curr)
  else if (preLines.length) sections.push({ title: null, lines: preLines })

  let sectionCount = 0

  return (
    <div className="space-y-4 pb-6">
      {/* Title hero card */}
      <div className={`bg-gradient-to-br ${typeInfo?.color || 'from-blue-600 to-indigo-600'} rounded-2xl p-6 text-white shadow-lg`}>
        <div className="flex items-start gap-4">
          <div className="w-12 h-12 rounded-xl bg-white/20 flex items-center justify-center text-2xl flex-shrink-0">
            {typeInfo?.label.split(' ')[0] || '🤖'}
          </div>
          <div className="flex-1 min-w-0">
            <p className="text-white/60 text-sm font-bold uppercase tracking-widest mb-1">AI 智慧分析報告</p>
            <h1 className="text-xl font-black leading-tight break-words">
              {docTitle ? renderAiInline(docTitle, { strong: 'font-black', code: 'font-mono', em: 'italic' }) : (typeInfo?.label.replace(/^[^\s]+\s/, '') || 'AI 分析')}
            </h1>
            <p className="text-white/60 text-xs mt-1.5">
              {new Date().toLocaleDateString('zh-TW', { year: 'numeric', month: 'long', day: 'numeric' })}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 mt-4 pt-4 border-t border-white/20">
          {['🏢 企業管理專家', '📊 市場分析專家', '🎯 產品PM', '🔬 研發評估'].map(e => (
            <span key={e} className="text-sm px-2.5 py-1 rounded-full bg-white/20 font-medium">{e}</span>
          ))}
        </div>
      </div>

      {/* Pre-section content (before first ##) */}
      {preLines.some(l => l.trim()) && (
        <div className="bg-gray-50 dark:bg-gray-800/40 rounded-xl px-5 py-4 border border-gray-100 dark:border-gray-700">
          <SectionContent lines={preLines} theme={null} />
        </div>
      )}

      {/* Section cards */}
      {sections.filter(s => s.title).map((section, si) => {
        const theme = SECTION_THEMES[sectionCount % SECTION_THEMES.length]
        const num = ++sectionCount
        return (
          <div key={si} className={`rounded-2xl border ${theme.border} overflow-hidden shadow-sm`}>
            <div className={`bg-gradient-to-r ${theme.grad} px-5 py-3.5 flex items-center gap-3`}>
              <span className="w-7 h-7 rounded-lg bg-white/25 flex items-center justify-center text-white font-black text-sm flex-shrink-0">
                {num}
              </span>
              <h2 className="text-white font-bold text-base leading-snug flex-1">{renderInline(section.title)}</h2>
            </div>
            <div className={`${theme.bg} px-5 py-4`}>
              <SectionContent lines={section.lines} theme={theme} />
            </div>
          </div>
        )
      })}
    </div>
  )
}

// ─── History panel ─────────────────────────────────────────────────────────────
function HistoryPanel({ history, onLoad, onClear, onDelete }) {
  if (!history.length) {
    return (
      <div className="flex flex-col items-center justify-center h-64 text-gray-400 dark:text-gray-500 gap-3">
        <span className="text-4xl">📂</span>
        <p className="text-sm">尚無分析記錄</p>
        <p className="text-xs text-gray-300 dark:text-gray-600">每次分析完成後自動儲存至資料庫</p>
      </div>
    )
  }
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between mb-3">
        <span className="text-sm font-bold text-gray-500 dark:text-gray-400">{history.length} 筆歷史記錄</span>
        <button onClick={onClear} className="text-xs text-red-400 hover:text-red-600 transition-colors">清除全部（本機）</button>
      </div>
      {history.map((item, i) => {
        const typeInfo = ANALYSIS_TYPES.find(t => t.value === item.type)
        return (
          <div key={item.id || i} className="bg-white dark:bg-gray-700/50 border border-gray-100 dark:border-gray-700 rounded-xl p-3.5 hover:border-blue-200 dark:hover:border-blue-600 hover:shadow-sm transition-all">
            <div className="flex items-start justify-between gap-2 mb-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-lg flex-shrink-0">{typeInfo?.label.split(' ')[0] || '🤖'}</span>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-bold text-gray-700 dark:text-gray-200 break-words">{typeInfo?.label || item.type}</span>
                    {item.fromDb
                      ? <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600 dark:text-emerald-400 font-medium flex-shrink-0">☁ 雲端</span>
                      : <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 font-medium flex-shrink-0">本機</span>
                    }
                  </div>
                  <div className="text-xs text-gray-400 dark:text-gray-500">{item.date} · {item.filename}</div>
                </div>
              </div>
              <div className="flex items-center gap-1 flex-shrink-0">
                <button
                  onClick={() => onLoad(item)}
                  className="text-sm px-2.5 py-1 bg-blue-600 text-white rounded-lg hover:bg-blue-700 font-medium transition-colors"
                >載入</button>
                {onDelete && (
                  <button
                    onClick={() => onDelete(item)}
                    className="text-sm px-2 py-1 rounded-lg border border-red-200 dark:border-red-800 text-red-400 hover:bg-red-50 dark:hover:bg-red-900/30 transition-colors"
                    title="刪除此筆記錄"
                  >🗑</button>
                )}
              </div>
            </div>
            <p className="text-sm text-gray-500 dark:text-gray-400 line-clamp-2 leading-relaxed">{item.preview}</p>
          </div>
        )
      })}
    </div>
  )
}

// ─── Main Component ────────────────────────────────────────────────────────────
export default function AIAnalysis({ open, onClose, salesData, onExportFullPDF, user, isAdmin }) {
  const [apiKey, setApiKey] = useState(() => getStoredApiKey())
  // 模型不在這裡各自選：依管理員在 🔑 設定的「用途 → 模型」對應（管理員可在左側直接改「AI 分析」這一項）
  const modelCfg = useAiModelConfig()
  const aiModel = resolveModel(modelCfg, 'analysis')
  const sqlModel = resolveModel(modelCfg, 'sql')
  const [modelList, setModelList] = useState(() => getCachedModelList())
  const [modelBusy, setModelBusy] = useState(false)
  const [modelMsg, setModelMsg] = useState(null)   // { ok, text }
  // Key 與模型清單可能剛在右上角 🔑 改過，每次開啟都重讀
  useEffect(() => {
    if (!open) return
    setApiKey(getStoredApiKey())
    setModelList(getCachedModelList())
    setModelMsg(null)
  }, [open])
  const [analysisType, setAnalysisType] = useState('comprehensive')
  const [streaming, setStreaming] = useState(false)
  const [output, setOutput] = useState('')
  const [currentType, setCurrentType] = useState('comprehensive')
  // 補充要求（選填）：在所選分析類型的指令之外，使用者這次想加強或聚焦的方向
  const [extraPrompt, setExtraPrompt] = useState('')
  const [currentExtra, setCurrentExtra] = useState('')   // 畫面上這份報告產生時帶的補充要求
  const [error, setError] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [activeTab, setActiveTab] = useState('analysis') // 'analysis' | 'chart' | 'history'
  const [history, setHistory] = useState(getHistory)
  const [saveStatus, setSaveStatus] = useState('') // '' | 'saving' | 'saved:db' | 'saved:local' | 'error'
  const [dbLoading, setDbLoading] = useState(false)
  const [exportingPDF, setExportingPDF] = useState(false)
  const [continueRound, setContinueRound] = useState(0)
  const [canManualContinue, setCanManualContinue] = useState(false)
  const outputRef = useRef(null)
  const abortRef = useRef(false)
  const originalPromptRef = useRef('')
  const fullOutputRef = useRef('')

  // ── AI 問答（自由提問）──
  const [chatMsgs, setChatMsgs] = useState([])       // [{ role:'user'|'model', text, attachments? }]
  const [chatInput, setChatInput] = useState('')
  const [chatStreaming, setChatStreaming] = useState(false)
  const [chatFiles, setChatFiles] = useState([])     // 待送出的附件
  const [chatFileBusy, setChatFileBusy] = useState(false)
  // 🔍 直查明細（text-to-SQL）：AI 產生 SELECT 經 DB 守門函式執行後據實回答
  const [deepMode, setDeepMode] = useState(() => localStorage.getItem('ai_deep_query') === '1')
  const toggleDeepMode = () => setDeepMode(v => { localStorage.setItem('ai_deep_query', v ? '0' : '1'); return !v })
  const chatBottomRef = useRef(null)
  const chatFileInputRef = useRef(null)
  const kbFaqsRef = useRef([])                       // 知識庫 FAQ（開啟時載入一次）

  useEffect(() => {
    if (!open || !supabaseReady || !supabase) return
    supabase.from('kb_faqs').select('brand,category,product,question,answer')
      .eq('status', 'published').limit(500)
      .then(({ data }) => { kbFaqsRef.current = data || [] })
  }, [open])

  // 以中文雙字元重疊粗略比對，挑出與問題最相關的 FAQ（最多 5 則、4000 字內）
  function pickKbContext(question) {
    const faqs = kbFaqsRef.current
    if (!faqs.length) return ''
    const q = question.toLowerCase()
    const scored = faqs.map(f => {
      const hay = `${f.brand} ${f.category || ""} ${f.product} ${f.question}`.toLowerCase()
      let score = 0
      for (let i = 0; i < q.length - 1; i++) {
        const bg = q.slice(i, i + 2)
        if (bg.trim().length === 2 && hay.includes(bg)) score++
      }
      return { f, score }
    }).filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5)
    if (!scored.length) return ''
    return scored.map(({ f }, i) =>
      `${i + 1}. [${[f.brand, f.category, f.product].filter(Boolean).join('／')}] Q：${f.question}\nA：${f.answer}`
    ).join('\n\n').slice(0, 4000)
  }

  useEffect(() => {
    chatBottomRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [chatMsgs, chatStreaming])

  // 加入附件（檔案選擇器或貼上圖片共用）
  async function addChatFiles(fileList) {
    const files = [...fileList]
    if (!files.length) return
    if (chatFiles.length + files.length > 5) { setError('附件最多 5 個'); return }
    setChatFileBusy(true)
    setError('')
    for (const f of files) {
      try {
        const att = await processChatFile(f)
        setChatFiles(prev => [...prev, att])
      } catch (e) {
        setError(e.message)
      }
    }
    setChatFileBusy(false)
  }

  async function handleChatSend(text) {
    const question = (text ?? chatInput).trim()
    if ((!question && !chatFiles.length) || chatStreaming) return
    if (!apiKey.trim()) { setError('請先在「分析」頁左側輸入 API Key'); setActiveTab('analysis'); return }
    const attachments = chatFiles
    setChatInput('')
    setChatFiles([])
    setError('')
    const historyForApi = chatMsgs.slice(-10)   // 最多帶 10 則歷史，避免 token 爆炸
    setChatMsgs(prev => [...prev, { role: 'user', text: question, attachments }, { role: 'model', text: deepMode && question ? '🔍 正在產生並執行資料庫查詢…' : '' }])
    setChatStreaming(true)

    // 🔍 深度查詢：先 text-to-SQL 抓明細，再讓 AI 據實回答（SQL 透明顯示）
    let deepCtx = null
    if (deepMode && question) {
      let deepInfo
      try {
        const { sql, rows } = await deepQuery({ apiKey: apiKey.trim(), model: sqlModel, question })
        deepInfo = { sql, rowCount: rows.length }
        deepCtx = `【系統已代為查詢資料庫（text-to-SQL）。請優先根據以下查詢結果回答並引用實際數字；結果為空就明說查無資料，不要編造】
SQL：${sql}
查詢結果（${rows.length} 筆，上限 200）：
${JSON.stringify(rows).slice(0, 28000)}`
      } catch (e) {
        deepInfo = { sql: null, rowCount: 0, deepError: e.message }
        deepCtx = `【text-to-SQL 查詢失敗：${e.message}。請改用既有彙總數據回答，並註明無法查得逐筆明細】`
      }
      setChatMsgs(prev => { const next = [...prev]; next[next.length - 1] = { role: 'model', text: '', ...deepInfo }; return next })
    }

    const dataJson = buildAIPayload(salesData)
    const messages = buildChatMessages({ dataJson, filters: salesData.filters, chatHistory: historyForApi, question: deepCtx ? `${question}

${deepCtx}` : question, attachments, kbContext: pickKbContext(question) })

    await new Promise((resolve) => {
      streamAnalysis({
        apiKey: apiKey.trim(),
        model: aiModel,
        messages,
        onChunk: (t) => setChatMsgs(prev => {
          const next = [...prev]
          next[next.length - 1] = { ...next[next.length - 1], text: next[next.length - 1].text + t }
          return next
        }),
        onDone: () => resolve(),
        onError: (msg) => {
          setChatMsgs(prev => {
            const next = [...prev]
            const last = next[next.length - 1]
            next[next.length - 1] = { ...last, text: last.text || `⚠️ ${msg}` }
            return next
          })
          resolve()
        },
      })
    })
    setChatStreaming(false)
  }

  // 開啟時從 DB 載入歷史記錄，與 localStorage 合併
  useEffect(() => {
    if (!open) return
    const local = getHistory()
    setHistory(local)
    if (!user || !supabaseReady) return
    setDbLoading(true)
    loadAnalysisFromDb(user).then(dbRecords => {
      // 以 DB 記錄為主，local 只補充 fromDb 沒有的 id；DB 記錄沒有「補充要求」，用同一個 id 從本機記錄補回
      setHistory(prev => mergeAnalysisHistory(dbRecords, prev))
      setDbLoading(false)
    })
  }, [open, user])

  useEffect(() => {
    if (streaming && outputRef.current) {
      outputRef.current.scrollTop = outputRef.current.scrollHeight
    }
  }, [output, streaming])

  function saveKey(k) {
    setApiKey(k)
    setStoredApiKey(k.trim())
  }

  // 管理員改「AI 分析」用的模型：寫回共用設定，所有使用者一起套用；m 為空字串＝跟隨預設模型
  async function saveModel(m) {
    setModelBusy(true); setModelMsg(null)
    try {
      // 只改「AI 分析」這一項；其餘項目以資料庫當下的設定為準（見 saveModelForUse）
      await saveModelForUse('analysis', m)
      setModelMsg({ ok: true, text: '已儲存，所有使用者共用' })
    } catch (e) {
      setModelMsg({ ok: false, text: `儲存失敗，模型沒有變更：${e.message}` })
    }
    setModelBusy(false)
  }

  async function reloadModels() {
    setModelBusy(true); setModelMsg(null)
    try {
      const entry = await refreshModelList(apiKey)
      setModelList(entry)
      setModelMsg({ ok: true, text: `已抓到 ${entry.models.length} 個可用模型` })
    } catch (e) {
      setModelMsg({ ok: false, text: e.message === 'NO_API_KEY' ? '請先輸入 API Key' : e.message })
    }
    setModelBusy(false)
  }

  async function handleAnalyze() {
    if (!apiKey.trim()) { setError('請輸入 Google AI Studio API Key'); return }
    setError('')
    setOutput('')
    setSaveStatus('')
    setContinueRound(0)
    setCanManualContinue(false)
    setStreaming(true)
    setCurrentType(analysisType)
    const extra = clampExtraPrompt(extraPrompt.trim())
    setCurrentExtra(extra)
    setActiveTab('analysis')
    abortRef.current = false
    fullOutputRef.current = ''

    // MAX_TOKENS / TRUNCATED（逾時）自動續接；STOP 後若輸出明顯不完整也自動一輪
    const MAX_CONTINUES = 10

    // 建立原始 prompt 並儲存到 ref（供手動繼續使用）
    const dataJson = buildAIPayload(salesData)
    const originalPrompt = buildPrompt(dataJson, analysisType, salesData.filters, extra)
    originalPromptRef.current = originalPrompt

    // 單輪串流，回傳 finishReason
    const runOnce = (messages) => new Promise((resolve) => {
      streamAnalysis({
        apiKey: apiKey.trim(),
        model: aiModel,
        messages,
        onChunk: (text) => {
          if (abortRef.current) return
          fullOutputRef.current += text
          setOutput(prev => prev + text)
        },
        onDone: (reason) => resolve(reason),
        onError: (msg) => { setError(msg); resolve('ERROR') },
      })
    })

    // 判斷是否需要繼續：MAX_TOKENS / TRUNCATED（逾時中斷）一定要繼續
    // STOP 且輸出少於 1500 字，也視為疑似提前截斷，自動再一輪
    const shouldContinue = (reason, round) => {
      if (abortRef.current || round >= MAX_CONTINUES) return false
      if (reason === 'MAX_TOKENS' || reason === 'TRUNCATED') return true
      if (reason === 'STOP' && round === 0 && fullOutputRef.current.length < 1500) return true
      return false
    }

    // 組合續接 messages：只保留最後 4000 字的輸出作為上下文（避免 token 爆炸）
    const buildContinueMessages = () => {
      const tail = fullOutputRef.current.slice(-4000)
      const isHead = fullOutputRef.current.length <= 4000
      return [
        { role: 'user', parts: [{ text: originalPrompt }] },
        {
          role: 'model',
          parts: [{ text: isHead ? fullOutputRef.current : `…（前文已省略）\n\n${tail}` }],
        },
        { role: 'user', parts: [{ text: '請繼續完成分析，從你停止的地方接著寫，保持相同格式，不要重複已有內容。' }] },
      ]
    }

    try {
      // 第一輪
      let finishReason = await runOnce([{ role: 'user', parts: [{ text: originalPrompt }] }])

      // 自動續接（MAX_TOKENS / TRUNCATED / 過短的 STOP）
      let round = 0
      while (shouldContinue(finishReason, round)) {
        round++
        setContinueRound(round)
        finishReason = await runOnce(buildContinueMessages())
      }

      setStreaming(false)
      setContinueRound(0)
      // 非 MAX_TOKENS 結束（STOP 或其他），顯示手動繼續按鈕供用戶判斷
      setCanManualContinue(true)

      const fullOutput = fullOutputRef.current
      const filename = makeFilename(analysisType)
      const preview = aiTextToPlain(fullOutput).replace(/[#*`>\-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 150) + '…'
      setSaveStatus('saving')

      // 同步儲存至 Supabase DB（主要）+ localStorage（備份）
      const [savedPath, dbId] = await Promise.all([
        saveToServer(filename, fullOutput),
        saveAnalysisToDb(user, { type: analysisType, filename, content: fullOutput, preview }),
      ])
      setSaveStatus(dbId ? 'saved:db' : (savedPath ? `saved:${savedPath}` : 'error'))

      const entry = {
        id: dbId || Date.now(),
        type: analysisType,
        date: new Date().toLocaleDateString('zh-TW'),
        filename, savedPath, preview, content: fullOutput,
        fromDb: !!dbId,
        ...(extra ? { extra } : {}),
      }
      addToHistory(entry)
      setHistory(prev => [entry, ...prev.filter(h => h.id !== entry.id)])
    } catch (e) {
      setError(e.message); setStreaming(false); setContinueRound(0)
    }
  }

  // 手動繼續生成（當內容看起來不完整時）
  async function handleManualContinue() {
    if (!originalPromptRef.current || streaming) return
    setError('')
    setCanManualContinue(false)
    setStreaming(true)
    abortRef.current = false

    const runOnce = (messages) => new Promise((resolve) => {
      streamAnalysis({
        apiKey: apiKey.trim(),
        model: aiModel,
        messages,
        onChunk: (text) => {
          if (abortRef.current) return
          fullOutputRef.current += text
          setOutput(prev => prev + text)
        },
        onDone: (reason) => resolve(reason),
        onError: (msg) => { setError(msg); resolve('ERROR') },
      })
    })

    const buildContinueMessages = () => {
      const tail = fullOutputRef.current.slice(-4000)
      const isHead = fullOutputRef.current.length <= 4000
      return [
        { role: 'user', parts: [{ text: originalPromptRef.current }] },
        { role: 'model', parts: [{ text: isHead ? fullOutputRef.current : `…（前文已省略）\n\n${tail}` }] },
        { role: 'user', parts: [{ text: '請繼續完成分析，從你停止的地方接著寫，保持相同格式，不要重複已有內容。' }] },
      ]
    }

    try {
      let finishReason = await runOnce(buildContinueMessages())

      let round = 0
      while ((finishReason === 'MAX_TOKENS' || finishReason === 'TRUNCATED') && round < 10 && !abortRef.current) {
        round++
        finishReason = await runOnce(buildContinueMessages())
      }

      setStreaming(false)
      setCanManualContinue(true)

      const fullOutput = fullOutputRef.current
      const filename = makeFilename(currentType)
      const preview = aiTextToPlain(fullOutput).replace(/[#*`>\-]/g, '').replace(/\s+/g, ' ').trim().slice(0, 150) + '…'
      setSaveStatus('saving')
      const [savedPath, dbId] = await Promise.all([
        saveToServer(filename, fullOutput),
        saveAnalysisToDb(user, { type: currentType, filename, content: fullOutput, preview }),
      ])
      setSaveStatus(dbId ? 'saved:db' : (savedPath ? `saved:${savedPath}` : 'error'))
      const entry = {
        id: dbId || Date.now(), type: currentType,
        date: new Date().toLocaleDateString('zh-TW'),
        filename, savedPath, preview, content: fullOutput,
        fromDb: !!dbId,
        ...(currentExtra ? { extra: currentExtra } : {}),
      }
      addToHistory(entry)
      setHistory(prev => [entry, ...prev.filter(h => h.id !== entry.id)])
    } catch (e) {
      setError(e.message); setStreaming(false)
    }
  }

  function handleStop() { abortRef.current = true; setStreaming(false) }

  function downloadMD(content, filename) {
    const blob = new Blob([content], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = filename || makeFilename(currentType); a.click()
    URL.revokeObjectURL(url)
  }

  async function handleExportAIPDF() {
    if (!output || exportingPDF) return
    setExportingPDF(true)
    try {
      const { exportAIReportPDF } = await import('../utils/pdfExport')
      await exportAIReportPDF({ content: output, analysisType: currentType })
    } catch (e) {
      const isChunk = e?.message?.includes('Failed to fetch dynamically imported module') ||
                      e?.message?.includes('Importing a module script failed')
      if (isChunk) {
        const KEY = '_sdash_chunk_reload'
        if (!sessionStorage.getItem(KEY)) {
          sessionStorage.setItem(KEY, '1')
          window.location.reload()
        } else {
          setError('PDF 模組載入失敗（版本已更新），請按 Ctrl+Shift+R 重新整理頁面後再試。')
        }
      } else {
        setError('PDF 匯出失敗：' + e.message)
      }
    } finally {
      setExportingPDF(false)
    }
  }

  async function handleExportFullPDF() {
    if (!output || !onExportFullPDF || exportingPDF) return
    setExportingPDF(true)
    try { await onExportFullPDF(output, currentType) }
    finally { setExportingPDF(false) }
  }

  if (!open) return null

  const typeInfo = ANALYSIS_TYPES.find(t => t.value === analysisType)
  const currentTypeInfo = ANALYSIS_TYPES.find(t => t.value === currentType)

  const SaveStatusBadge = () => {
    if (saveStatus === 'saving') return (
      <span className="text-sm text-amber-600 dark:text-amber-400 flex items-center gap-1">
        <span className="w-3 h-3 border-2 border-amber-500 dark:border-amber-400 border-t-transparent rounded-full animate-spin" />儲存中...
      </span>
    )
    if (saveStatus === 'saved:db') return (
      <span className="text-sm text-emerald-600 dark:text-emerald-400 flex items-center gap-1">✓ 已儲存至資料庫</span>
    )
    if (saveStatus.startsWith('saved:')) return (
      <span className="text-sm text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
        <span>✓</span><span className="break-words max-w-[200px]">{saveStatus.slice(6)}</span>
      </span>
    )
    if (saveStatus === 'error') return (
      <span className="text-sm text-orange-500 dark:text-orange-400">⚠ 僅儲存本機（資料庫未連線）</span>
    )
    return null
  }

  function handleClearHistory() {
    setHistory([])
    localStorage.removeItem(HISTORY_KEY)
  }

  async function handleDeleteHistoryItem(item) {
    setHistory(prev => prev.filter(h => h.id !== item.id))
    const local = getHistory().filter(h => h.id !== item.id)
    localStorage.setItem(HISTORY_KEY, JSON.stringify(local))
    if (item.fromDb && user) {
      await deleteAnalysisFromDb(user, item.id)
    }
  }

  return (
    <div className="fixed inset-0 bg-white dark:bg-gray-900 z-50 flex flex-col"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}>

      {/* ── Header ── */}
      <div className={`bg-gradient-to-r ${typeInfo?.color || 'from-blue-600 to-indigo-600'} px-4 sm:px-6 py-3 flex items-center justify-between flex-shrink-0`}
        style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-white/20 flex items-center justify-center text-xl">🤖</div>
          <div>
            <h2 className="text-base font-black text-white">AI 智慧分析</h2>
            <p className="text-xs text-white/70">四位頂尖商業顧問 · {aiModel}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setActiveTab(v => v === 'chat' ? 'analysis' : 'chat')}
            className={`text-sm px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${activeTab === 'chat' ? 'bg-white text-emerald-700' : 'bg-white/20 text-white hover:bg-white/30'}`}
          >
            💬 問答
          </button>
          <button
            onClick={() => setActiveTab(v => v === 'chart' ? 'analysis' : 'chart')}
            className={`text-sm px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${activeTab === 'chart' ? 'bg-white text-violet-700' : 'bg-white/20 text-white hover:bg-white/30'}`}
          >
            📊 圖表
          </button>
          <button
            onClick={() => setActiveTab(v => v === 'history' ? 'analysis' : 'history')}
            className={`text-sm px-3 py-1.5 rounded-lg font-medium transition-colors flex items-center gap-1.5 ${activeTab === 'history' ? 'bg-white text-blue-700' : 'bg-white/20 text-white hover:bg-white/30'}`}
          >
            📂 歷史
            {history.length > 0 && (
              <span className="bg-white/30 rounded-full px-1.5 text-sm font-bold">{history.length}</span>
            )}
          </button>
          <button onClick={onClose} className="w-9 h-9 rounded-lg bg-white/20 hover:bg-white/30 active:bg-white/40 text-white flex items-center justify-center font-bold transition-colors text-lg">✕</button>
        </div>
      </div>

      {/* ── Body ── */}
      <div className="flex flex-1 min-h-0">

        {/* ── Left sidebar: config ── */}
        {activeTab === 'analysis' && (
          <div className="w-80 flex-shrink-0 border-r border-gray-100 dark:border-gray-700 flex flex-col bg-gray-50/80 dark:bg-gray-800/60 overflow-y-auto">
            <div className="p-4 space-y-4">

              {/* API Key */}
              <div>
                <label className="block text-xs font-bold text-gray-400 dark:text-gray-500 mb-1 uppercase tracking-wider">API Key</label>
                <div className="relative">
                  <input
                    type={showKey ? 'text' : 'password'}
                    value={apiKey}
                    onChange={e => saveKey(e.target.value)}
                    placeholder="AIza..."
                    className="w-full px-3 py-2 text-sm border border-gray-200 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-300 font-mono bg-white pr-12"
                  />
                  <button onClick={() => setShowKey(v => !v)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-xs text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 transition-colors">
                    {showKey ? '隱藏' : '顯示'}
                  </button>
                </div>
              </div>

              {/* Model */}
              <div>
                <label className="block text-xs font-bold text-gray-400 dark:text-gray-500 mb-1 uppercase tracking-wider">模型</label>
                {isAdmin ? (
                  <>
                    <div className="flex gap-1.5">
                      <AiModelSelect ariaLabel="AI 分析使用的模型" value={modelCfg.uses.analysis || ''} onChange={saveModel} disabled={modelBusy}
                        models={modelList?.models || []}
                        inheritLabel={`跟隨預設模型（${modelCfg.default || FALLBACK_MODEL}）`} />
                      <button onClick={reloadModels} disabled={modelBusy || !apiKey.trim()} title="向 Google 重新抓取可用模型"
                        className="flex-shrink-0 px-2.5 text-sm border border-gray-200 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200 rounded-xl bg-white hover:bg-gray-50 dark:hover:bg-gray-600 disabled:opacity-40">
                        {modelBusy ? '…' : '🔄'}
                      </button>
                    </div>
                    <p className="text-xs text-gray-400 dark:text-gray-500 mt-1">
                      {modelList?.models?.length ? '清單來自 Google，改了會套用到所有使用者。' : '還沒有模型清單，請按 🔄 抓取。'}其他功能的模型在右上角 🔑 設定。
                    </p>
                  </>
                ) : (
                  <p className="px-3 py-2 text-sm border border-gray-200 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200 rounded-xl bg-white font-mono break-all">
                    {aiModel}<span className="font-sans text-xs text-gray-400 dark:text-gray-500">　由管理員設定</span>
                  </p>
                )}
                {modelMsg && (
                  <p className={`text-xs mt-1 ${modelMsg.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`} role="status">{modelMsg.text}</p>
                )}
              </div>

              {/* Analysis type */}
              <div>
                <label className="block text-xs font-bold text-gray-400 dark:text-gray-500 mb-1.5 uppercase tracking-wider">分析類型</label>
                <div className="grid grid-cols-2 gap-1.5">
                  {ANALYSIS_TYPES.map(t => (
                    <button key={t.value} onClick={() => setAnalysisType(t.value)}
                      className={`text-left px-2.5 py-2.5 rounded-xl border text-sm transition-all ${
                        analysisType === t.value
                          ? `bg-gradient-to-br ${t.color} text-white border-transparent shadow-sm`
                          : 'bg-white dark:bg-gray-700 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-600 hover:border-blue-200 dark:hover:border-blue-600 hover:bg-blue-50/30 dark:hover:bg-blue-900/20'
                      }`}>
                      <div className="font-bold">{t.label}</div>
                      <div className={`text-xs mt-0.5 leading-tight ${analysisType === t.value ? 'text-white/70' : 'text-gray-400 dark:text-gray-500'}`}>{t.desc}</div>
                    </button>
                  ))}
                </div>
              </div>

              {/* 補充要求（選填）：併入所選分析類型的指令 */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <label htmlFor="ai-extra-prompt" className="block text-xs font-bold text-gray-400 dark:text-gray-500 uppercase tracking-wider">補充要求（選填）</label>
                  {extraPrompt && (
                    <button type="button" onClick={() => setExtraPrompt('')} disabled={streaming}
                      className="text-xs text-gray-400 hover:text-red-500 disabled:opacity-50">清除</button>
                  )}
                </div>
                <textarea
                  id="ai-extra-prompt"
                  value={extraPrompt}
                  onChange={e => setExtraPrompt(clampExtraPrompt(e.target.value))}
                  maxLength={EXTRA_PROMPT_MAX}
                  disabled={streaming}
                  rows={4}
                  placeholder={'想加強或聚焦的方向，例如：\n・特別分析 momo 通路下滑的原因\n・聚焦好漢草足浴包，給三個可執行的檔期'}
                  className="w-full px-3 py-2 text-sm rounded-xl border border-gray-200 dark:border-gray-600 bg-white dark:bg-gray-700 text-gray-700 dark:text-gray-200 placeholder-gray-300 dark:placeholder-gray-500 focus:outline-none focus:ring-2 focus:ring-blue-300 dark:focus:ring-blue-600 resize-y disabled:opacity-60 leading-relaxed"
                />
                <div className="flex items-start justify-between gap-2 mt-1">
                  <p className="text-xs text-gray-400 dark:text-gray-500 leading-snug">會和上面選的分析類型一起送給 AI；留空就只用分析類型。</p>
                  <span className={`text-xs flex-shrink-0 tabular-nums ${extraPrompt.length >= EXTRA_PROMPT_MAX ? 'text-amber-600 dark:text-amber-400 font-semibold' : 'text-gray-300 dark:text-gray-500'}`}>{extraPrompt.length}/{EXTRA_PROMPT_MAX}</span>
                </div>
              </div>

              {/* Action buttons */}
              <div className="space-y-2">
                {streaming ? (
                  <button onClick={handleStop}
                    className="w-full py-2.5 bg-red-500 hover:bg-red-600 text-white text-sm font-bold rounded-xl transition-colors flex items-center justify-center gap-2">
                    <span className="animate-pulse">⬛</span> 停止生成
                  </button>
                ) : (
                  <button onClick={handleAnalyze} disabled={!apiKey.trim()}
                    className={`w-full py-2.5 bg-gradient-to-r ${typeInfo?.color || 'from-blue-600 to-indigo-600'} disabled:from-gray-300 disabled:to-gray-300 text-white text-sm font-bold rounded-xl transition-all flex items-center justify-center gap-2 shadow-sm hover:shadow-md`}>
                    🚀 開始 AI 分析
                  </button>
                )}
                {output && !streaming && (
                  <button onClick={() => { setOutput(''); setSaveStatus('') }}
                    className="w-full py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-600 text-gray-600 dark:text-gray-300 text-sm font-medium rounded-xl transition-colors">
                    清除結果
                  </button>
                )}
              </div>

              {error && (
                <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-700/50 rounded-xl px-3 py-2.5 text-sm text-red-700 dark:text-red-400 flex items-start gap-2">
                  <span className="flex-shrink-0">⚠️</span><span>{error}</span>
                </div>
              )}

              {/* Export actions (shown when output exists) */}
              {output && !streaming && (
                <div className="pt-2 border-t border-gray-200 dark:border-gray-700 space-y-2">
                  <p className="text-xs font-bold text-gray-400 dark:text-gray-500 uppercase tracking-wider">匯出</p>
                  <SaveStatusBadge />
                  {canManualContinue && (
                    <button
                      onClick={handleManualContinue}
                      className="w-full text-sm px-3 py-2 bg-amber-500 hover:bg-amber-600 text-white rounded-xl font-medium transition-colors flex items-center justify-center gap-1.5 shadow-sm"
                      title="若分析報告未完整，點此繼續生成剩餘內容"
                    >
                      ▶ 繼續生成
                    </button>
                  )}
                  <button
                    onClick={() => downloadMD(output, makeFilename(currentType))}
                    className="w-full text-sm px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 hover:border-gray-300 dark:hover:border-gray-500 text-gray-700 dark:text-gray-200 rounded-xl font-medium transition-colors flex items-center justify-center gap-1.5 shadow-sm"
                  >
                    ⬇️ 下載 .md
                  </button>
                  <button
                    onClick={handleExportAIPDF}
                    disabled={exportingPDF}
                    className="w-full text-sm px-3 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl font-medium transition-colors flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60"
                  >
                    📄 AI 報告 PDF
                  </button>
                  {onExportFullPDF && (
                    <button
                      onClick={handleExportFullPDF}
                      disabled={exportingPDF}
                      className="w-full text-sm px-3 py-2 bg-gradient-to-r from-violet-600 to-indigo-600 hover:from-violet-700 hover:to-indigo-700 text-white rounded-xl font-medium transition-colors flex items-center justify-center gap-1.5 shadow-sm disabled:opacity-60"
                    >
                      📊 完整報告 PDF
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ── Right main content ── */}
        <div className="flex-1 flex flex-col min-w-0 min-h-0">
          {activeTab === 'chat' ? (
            <div className="flex-1 flex flex-col min-h-0">
              {/* 訊息區 */}
              <div className="flex-1 overflow-y-auto px-4 sm:px-8 py-5">
                {!chatMsgs.length && (
                  <div className="flex flex-col items-center justify-center h-full text-center space-y-4">
                    <div className="w-20 h-20 rounded-2xl bg-gradient-to-br from-emerald-500 to-teal-600 flex items-center justify-center text-4xl shadow-lg">💬</div>
                    <div>
                      <p className="text-xl font-bold text-gray-700 dark:text-gray-200">問 AI 任何關於你數據的問題</p>
                      <p className="text-base text-gray-400 dark:text-gray-500 mt-1">
                        AI 會帶著目前篩選範圍的銷售數據回答，可連續追問；<br />
                        也可 📎 附上圖片、PDF、Excel 當參考資料（例：競品 DM、報價單、貨架照）
                      </p>
                    </div>
                    <div className="flex flex-wrap justify-center gap-2 pt-1 max-w-xl">
                      {CHAT_SUGGESTIONS.map(q => (
                        <button key={q} onClick={() => handleChatSend(q)}
                          className="text-sm px-3 py-1.5 rounded-full border border-emerald-200 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-900/20 transition-colors">
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="max-w-3xl mx-auto space-y-4">
                  {chatMsgs.map((m, i) => (
                    <div key={i} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                      <div className={`max-w-[85%] px-4 py-2.5 rounded-2xl text-sm ${
                        m.role === 'user'
                          ? 'bg-emerald-600 text-white rounded-br-md'
                          : 'bg-gray-100 dark:bg-gray-800 text-gray-800 dark:text-gray-100 rounded-bl-md border border-gray-200/60 dark:border-gray-700'
                      }`}>
                        {m.attachments?.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 mb-2">
                            {m.attachments.map((a, ai) => a.kind === 'image' && a.thumb
                              ? <img key={ai} src={a.thumb} alt={a.name} title={a.name}
                                  className="max-h-28 rounded-lg border border-white/30" />
                              : <span key={ai} className="text-xs px-2 py-1 rounded-lg bg-white/20 border border-white/30 font-medium">
                                  {a.kind === 'pdf' ? '📄' : '📊'} {a.name}
                                </span>
                            )}
                          </div>
                        )}
                        {m.sql && (
                          <details className="mb-2 text-xs text-gray-500 dark:text-gray-400">
                            <summary className="cursor-pointer font-bold text-emerald-600 dark:text-emerald-400">🔍 已直查資料庫（{m.rowCount} 筆）— 點看 SQL</summary>
                            <pre className="mt-1 p-2 rounded-lg bg-gray-900 text-emerald-300 overflow-x-auto whitespace-pre-wrap text-[11px] leading-relaxed">{m.sql}</pre>
                          </details>
                        )}
                        {m.deepError && (
                          <div className="mb-2 text-xs text-amber-600 dark:text-amber-400">⚠ 明細查詢失敗（{m.deepError}），以下為依彙總數據的回答</div>
                        )}
                        {m.text
                          ? <ChatText text={m.text} />
                          : m.role === 'model'
                            ? <span className="inline-flex items-center gap-1.5 text-gray-400">
                                <span className="w-3.5 h-3.5 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />思考中…
                              </span>
                            : null}
                      </div>
                    </div>
                  ))}
                  <div ref={chatBottomRef} />
                </div>
              </div>
              {/* 輸入區 */}
              <div className="flex-shrink-0 border-t border-gray-100 dark:border-gray-700 bg-white dark:bg-gray-900 px-4 sm:px-8 py-3">
                <div className="max-w-3xl mx-auto">
                  {/* 待送出附件 */}
                  {(chatFiles.length > 0 || chatFileBusy) && (
                    <div className="flex flex-wrap items-center gap-1.5 mb-2">
                      {chatFiles.map((a, i) => (
                        <span key={i} className="inline-flex items-center gap-1.5 text-xs px-2 py-1 rounded-lg bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-700/50 text-emerald-700 dark:text-emerald-400">
                          {a.kind === 'image' && a.thumb
                            ? <img src={a.thumb} alt="" className="w-6 h-6 rounded object-cover" />
                            : <span>{a.kind === 'pdf' ? '📄' : '📊'}</span>}
                          <span className="max-w-[160px] break-words font-medium">{a.name}</span>
                          <button onClick={() => setChatFiles(prev => prev.filter((_, x) => x !== i))}
                            className="opacity-60 hover:opacity-100 font-bold">✕</button>
                        </span>
                      ))}
                      {chatFileBusy && <span className="text-xs text-gray-400 inline-flex items-center gap-1"><span className="w-3 h-3 border-2 border-emerald-400 border-t-transparent rounded-full animate-spin" />處理附件中…</span>}
                    </div>
                  )}
                  <div className="flex items-end gap-2">
                    <input
                      ref={chatFileInputRef}
                      type="file"
                      multiple
                      accept="image/*,.pdf,.xls,.xlsx,.csv,.txt,.md,.json"
                      className="hidden"
                      onChange={e => { addChatFiles(e.target.files); e.target.value = '' }}
                    />
                    <button
                      onClick={toggleDeepMode}
                      disabled={chatStreaming}
                      title="直查明細（text-to-SQL）：AI 針對你的問題自動產生 SQL 查詢資料庫逐筆明細後據實回答；查詢僅能唯讀目前生效的銷售資料（sales_active）、上限 200 筆，SQL 會透明顯示"
                      className={`px-3 py-2.5 rounded-2xl border text-base flex-shrink-0 transition-colors ${deepMode ? 'bg-emerald-600 border-emerald-600 text-white shadow' : 'border-gray-200 dark:border-gray-600 text-gray-400 hover:text-emerald-600 hover:border-emerald-300'}`}>
                      🔍
                    </button>
                    <button
                      onClick={() => chatFileInputRef.current?.click()}
                      disabled={chatStreaming || chatFileBusy}
                      title="附加圖片或檔案（圖片/PDF/Excel/CSV/TXT，最多 5 個；也可直接貼上圖片）"
                      className="px-3 py-2.5 rounded-2xl border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 hover:text-emerald-600 hover:border-emerald-300 disabled:opacity-40 text-base flex-shrink-0 transition-colors">
                      📎
                    </button>
                    <textarea
                      value={chatInput}
                      onChange={e => setChatInput(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleChatSend() }
                      }}
                      onPaste={e => {
                        const imgs = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'))
                        if (imgs.length) { e.preventDefault(); addChatFiles(imgs) }
                      }}
                      placeholder="輸入你想問的問題…（Enter 送出，Shift+Enter 換行，可 📎 附檔或直接貼圖）"
                      rows={Math.min(4, Math.max(1, chatInput.split('\n').length))}
                      className="flex-1 resize-none px-4 py-2.5 text-sm border border-gray-200 dark:border-gray-600 rounded-2xl bg-gray-50 dark:bg-gray-800 text-gray-800 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-emerald-400 focus:border-transparent"
                    />
                    <button
                      onClick={() => handleChatSend()}
                      disabled={chatStreaming || chatFileBusy || (!chatInput.trim() && !chatFiles.length)}
                      className="px-4 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-sm font-bold transition-colors flex-shrink-0">
                      {chatStreaming ? '回答中…' : '送出'}
                    </button>
                    {chatMsgs.length > 0 && !chatStreaming && (
                      <button onClick={() => setChatMsgs([])}
                        title="清除對話"
                        className="px-3 py-2.5 rounded-2xl border border-gray-200 dark:border-gray-600 text-gray-400 hover:text-red-500 hover:border-red-200 text-sm flex-shrink-0">
                        🗑
                      </button>
                    )}
                  </div>
                  <p className="text-xs text-gray-400 dark:text-gray-500 mt-1.5">
                    AI 依目前篩選範圍的數據摘要回答；金額為「小計」口徑。回答僅供參考，重大決策請再核對報表。
                  </p>
                </div>
              </div>
            </div>
          ) : activeTab === 'chart' ? (
            <div className="flex-1 overflow-y-auto px-6 py-5">
              <div className="mb-4">
                <h3 className="text-lg font-bold text-gray-800 dark:text-gray-100">資料圖表總覽</h3>
                <p className="text-base text-gray-400 dark:text-gray-500 mt-0.5">依當前篩選條件即時生成，可切換圖表類型</p>
              </div>
              <AIChartDashboard salesData={salesData} />
            </div>
          ) : activeTab === 'history' ? (
            <div className="flex-1 overflow-y-auto px-6 py-5">
              {dbLoading && (
                <div className="flex items-center gap-2 text-sm text-blue-500 dark:text-blue-400 mb-3">
                  <span className="w-3.5 h-3.5 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
                  從資料庫載入記錄...
                </div>
              )}
              <HistoryPanel
                history={history}
                onLoad={(item) => {
                  setOutput(item.content)
                  setCurrentType(item.type)
                  setCurrentExtra(typeof item.extra === 'string' ? item.extra : '')
                  // 載入的是另一份報告：「繼續生成」接的是上一次分析的指令與內容，不能套在這份上
                  setCanManualContinue(false)
                  setSaveStatus(item.fromDb ? 'saved:db' : (item.savedPath ? `saved:${item.savedPath}` : ''))
                  setActiveTab('analysis')
                }}
                onClear={handleClearHistory}
                onDelete={handleDeleteHistoryItem}
              />
            </div>
          ) : (
            <div ref={outputRef} className="flex-1 overflow-y-auto px-8 py-6">
              {!output && !streaming && (
                <div className="flex flex-col items-center justify-center h-full text-center space-y-4 py-12">
                  <div className={`w-24 h-24 rounded-2xl bg-gradient-to-br ${typeInfo?.color || 'from-blue-600 to-indigo-600'} flex items-center justify-center text-5xl shadow-lg`}>
                    🤖
                  </div>
                  <div>
                    <p className="text-xl font-bold text-gray-700 dark:text-gray-200">AI 分析就緒</p>
                    <p className="text-base text-gray-400 dark:text-gray-500 mt-1">從左側選擇分析類型後點擊「開始 AI 分析」</p>
                  </div>
                  <div className="flex flex-wrap justify-center gap-2 pt-2">
                    {['🏢 企業管理專家', '📊 市場分析專家', '🎯 產品PM', '🔬 研發評估'].map(e => (
                      <span key={e} className="text-sm px-3 py-1.5 rounded-full bg-gray-100 dark:bg-gray-700 text-gray-500 dark:text-gray-400 font-medium">{e}</span>
                    ))}
                  </div>
                </div>
              )}

              {streaming && !output && (
                <div className="flex flex-col items-center justify-center h-48 gap-3 mt-8">
                  <div className="w-12 h-12 border-4 border-blue-500 border-t-transparent rounded-full animate-spin" />
                  <p className="text-base text-blue-600 dark:text-blue-400 font-medium">AI 正在分析中，請稍候...</p>
                </div>
              )}

              {(output || streaming) && currentExtra && (
                <div className="mb-4 px-3 py-2 rounded-xl border border-blue-100 dark:border-blue-800 bg-blue-50/60 dark:bg-blue-900/20 text-sm text-gray-600 dark:text-gray-300">
                  <span className="font-bold text-blue-700 dark:text-blue-300">📝 本次補充要求：</span>
                  <span className="whitespace-pre-wrap break-words">{currentExtra}</span>
                </div>
              )}

              {output && (
                <>
                  <MarkdownReport text={output} analysisType={currentType} />
                  {streaming && (
                    <div className="flex items-center gap-2 mt-2 text-blue-500 text-sm pb-4">
                      <div className="w-4 h-4 border-2 border-blue-500 border-t-transparent rounded-full animate-spin" />
                      <span>
                        {continueRound > 0
                          ? `自動繼續生成第 ${continueRound} 段...`
                          : '生成中...'}
                      </span>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

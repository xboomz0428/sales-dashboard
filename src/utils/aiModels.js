/**
 * aiModels.js — AI 模型清單與「用途 → 模型」對應（純函式，不碰 localStorage / Supabase，
 * 讓瀏覽器端與 scripts/*.mjs 都能用）。
 *
 * 模型不寫死在程式裡：清單由 Google 的 models 端點即時抓回，管理員再把每個用途對應到要用的模型。
 * 對應存在 dashboard_settings.ai_model_config（讀寫在 aiModelConfig.js）。
 */

export const API_BASE = 'https://generativelanguage.googleapis.com/v1beta'

/** 管理員還沒選過任何模型時才會用到的起始值 */
export const FALLBACK_MODEL = 'gemini-2.5-flash'

/** 所有會呼叫 AI 的用途；新增 AI 功能時在這裡加一筆，設定畫面會自動多一列 */
export const AI_USES = [
  { id: 'analysis',  label: 'AI 分析',          desc: 'AI 分析視窗的分析報告、追問對話、續寫' },
  { id: 'sql',       label: 'AI 分析・直查明細', desc: '把問題轉成資料庫查詢' },
  { id: 'report',    label: 'AI 報告',          desc: '執行摘要的「AI 決策摘要＋行動建議」' },
  { id: 'goal',      label: '目標建議',         desc: '目標管理的「AI 建議」' },
  { id: 'knowledge', label: '知識庫草稿',       desc: '知識庫 FAQ 的 AI 擬答' },
  { id: 'line',      label: 'LINE 月報洞察',    desc: 'LINE 通知面板與每月排程的 AI 洞察' },
  { id: 'ocr',       label: '發票圖片辨識',     desc: '發票對帳的圖片匯入' },
  { id: 'copy',      label: 'AI 文案產生器',    desc: '工具頁的文案產生器' },
]

/** 模型代號會被放進請求網址，只接受代號該有的字元；不合格回空字串 */
export function cleanModelId(v) {
  const s = String(v ?? '').trim().replace(/^models\//, '')
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(s) ? s : ''
}

/** 把任何來源（字串 JSON、物件、null）整理成 { default, uses }；未知用途與不合格代號一律丟掉 */
export function normalizeModelConfig(raw) {
  let obj = raw
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw) } catch { obj = null }
  }
  const out = { default: '', uses: {} }
  if (!obj || typeof obj !== 'object') return out
  out.default = cleanModelId(obj.default)
  const uses = obj.uses && typeof obj.uses === 'object' ? obj.uses : {}
  for (const u of AI_USES) {
    const m = cleanModelId(uses[u.id])
    if (m) out.uses[u.id] = m
  }
  return out
}

/** 某用途實際要用的模型：該用途指定的 → 預設模型 → 起始值 */
export function resolveModel(config, useId) {
  const c = normalizeModelConfig(config)
  return (useId && c.uses[useId]) || c.default || FALLBACK_MODEL
}

// 這些多半是語音、圖片、向量等專用模型，雖然也掛 generateContent，但不適合拿來做文字分析
const SPECIAL_RE = /(tts|audio|image|imagen|veo|lyria|embedding|aqa|live|robotics|computer-use)/i

export function classifyModel(id) {
  return SPECIAL_RE.test(id) ? 'other' : 'text'
}

/** 解析 models 端點的一頁回應；只留支援 generateContent 的模型 */
export function parseModelList(json) {
  const list = Array.isArray(json?.models) ? json.models : []
  const out = []
  const seen = new Set()
  for (const m of list) {
    const id = cleanModelId(m?.name)
    if (!id || seen.has(id)) continue
    const methods = Array.isArray(m.supportedGenerationMethods) ? m.supportedGenerationMethods : []
    if (!methods.includes('generateContent')) continue
    seen.add(id)
    out.push({
      id,
      label: String(m.displayName || id),
      desc: String(m.description || ''),
      inputLimit: Number(m.inputTokenLimit) || 0,
      outputLimit: Number(m.outputTokenLimit) || 0,
      thinking: m.thinking === true,
      group: classifyModel(id),
    })
  }
  return out
}

/** Gemini 文字模型在前、其他文字模型次之、專用模型最後；同一層內版本新的在前（代號含數字，用自然排序倒序） */
export function sortModels(models) {
  const rank = (m) => (m.group !== 'text' ? 2 : /^gemini-/.test(m.id) ? 0 : 1)
  return [...models].sort((a, b) => rank(a) - rank(b) || b.id.localeCompare(a.id, 'en', { numeric: true }))
}

/** 把 Google 的錯誤回應轉成看得懂的說明 */
export function describeListError(status, body) {
  const msg = body?.error?.message || `HTTP ${status}`
  const reason = (body?.error?.details || []).find(d => d?.reason)?.reason || ''
  if (reason === 'API_KEY_INVALID' || /API key not valid/i.test(msg)) return `API Key 無效，請確認有沒有貼錯（Google 回覆：${msg}）`
  if (status === 403) return `這把 Key 沒有使用 Gemini API 的權限（Google 回覆：${msg}）`
  if (status === 429) return `請求太頻繁或額度用完，請稍後再試（Google 回覆：${msg}）`
  return `抓取模型清單失敗（Google 回覆：${msg}）`
}

/**
 * 向 Google 抓這把 Key 目前能用的模型（即時、會翻頁）。
 * Key 放在標頭不放網址，避免留在瀏覽器紀錄與代理伺服器的記錄檔裡。
 */
export async function fetchModelList(apiKey, { fetchImpl = globalThis.fetch } = {}) {
  const key = String(apiKey || '').trim()
  if (!key) throw new Error('NO_API_KEY')
  const all = []
  const seen = new Set()
  let pageToken = ''
  for (let page = 0; page < 20; page++) {
    const url = `${API_BASE}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`
    const res = await fetchImpl(url, { headers: { 'x-goog-api-key': key } })
    const body = await res.json().catch(() => null)
    if (!res.ok) throw new Error(describeListError(res.status, body))
    for (const m of parseModelList(body)) {
      if (!seen.has(m.id)) { seen.add(m.id); all.push(m) }
    }
    pageToken = body?.nextPageToken || ''
    if (!pageToken) break
  }
  return sortModels(all)
}

/**
 * 呼叫模型失敗時補上「是哪個模型、該找誰處理」。
 * 模型被下架或這把 Key 用不了時不自動換別的模型（那會讓設定與實際使用對不上），而是明講要重選。
 */
export function describeModelError(status, message, model) {
  const msg = message || `HTTP ${status}`
  if (status === 404 || /is not found|not supported for generateContent|no longer available/i.test(msg)) {
    return `模型「${model}」目前無法使用，請管理員到右上角 🔑 重新選擇模型（Google 回覆：${msg}）`
  }
  return msg
}

/**
 * 送出 generateContent／streamGenerateContent。
 * 帶了 thinkingConfig 而被以「思考設定不適用」為由回 400 時，拿掉它再送一次：有些模型不能關閉思考、
 * 有些根本沒有思考模式，模型改由管理員自選後兩種都可能遇到。其他錯誤（含 Key 無效）不重試。
 */
export async function postGenerate({ apiKey, model, body, stream = false, signal, fetchImpl = globalThis.fetch }) {
  const id = cleanModelId(model)
  if (!id) throw new Error(`模型代號不正確：${model}`)
  const url = `${API_BASE}/models/${id}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`
  const send = (b) => fetchImpl(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': String(apiKey || '').trim() },
    body: JSON.stringify(b),
    signal,
  })
  const fail = async (res) => {
    const err = await res.json().catch(() => null)
    return { status: res.status, message: err?.error?.message || '' }
  }
  let res = await send(body)
  if (res.ok) return res
  let failure = await fail(res)
  if (failure.status === 400 && body?.generationConfig?.thinkingConfig && /think/i.test(failure.message)) {
    const { thinkingConfig, ...generationConfig } = body.generationConfig
    res = await send({ ...body, generationConfig })
    if (res.ok) return res
    failure = await fail(res)
  }
  throw new Error(describeModelError(failure.status, failure.message, id))
}

import { postGenerate } from './aiModels'
import { getModelFor } from './aiModelConfig'

const LS_KEY = 'sdash_google_ai_key'
const LEGACY_KEYS = ['google_ai_studio_api_key', 'sdash_anthropic_key']
export const KEY_EVENT = 'sdash-ai-key'

export function getStoredApiKey() {
  // 依序讀取所有已知 key 名稱（向下相容）
  for (const k of [LS_KEY, ...LEGACY_KEYS]) {
    const v = localStorage.getItem(k)
    if (v) return v
  }
  return ''
}

// 全站只有這一個寫入點（右上角 🔑 與 AI 分析頁的輸入框都走這裡），舊名稱一併清掉，避免兩邊各存一把
export function setStoredApiKey(key) {
  for (const k of LEGACY_KEYS) localStorage.removeItem(k)
  if (key) localStorage.setItem(LS_KEY, key)
  else localStorage.removeItem(LS_KEY)
  try { window.dispatchEvent(new Event(KEY_EVENT)) } catch { /* 非瀏覽器環境 */ }
}

// 呼叫 Google AI Studio (Gemini) API
// opts.use        → 用途代號（見 aiModels.js 的 AI_USES），模型依管理員的對應決定
// opts.noThinking → 關閉思考模式（適合 JSON 輸出）；模型不支援關閉時會自動改為不帶此設定重送
export async function callClaude(prompt, maxTokens = 1000, opts = {}) {
  const apiKey = getStoredApiKey()
  if (!apiKey) throw new Error('NO_API_KEY')

  const model = getModelFor(opts.use)

  const generationConfig = {
    maxOutputTokens: maxTokens,
    temperature: 0.7,
  }

  // 關閉思考模式：JSON 輸出場景不需要 thinking，關閉後更快、更穩定
  if (opts.noThinking) {
    generationConfig.thinkingConfig = { thinkingBudget: 0 }
  }

  const resp = await postGenerate({
    apiKey,
    model,
    body: {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig,
    },
  })

  const data = await resp.json()

  // Gemini 2.5 Flash 啟用 thinking 時，parts[0] 是思考內容（thought:true），
  // parts[1] 才是實際回應。過濾掉思考 parts 取得真正文字。
  const parts = data.candidates?.[0]?.content?.parts || []
  const text = parts
    .filter(p => !p.thought)
    .map(p => p.text || '')
    .join('')
  return text || parts[0]?.text || ''
}

// 從 AI 回應中提取 JSON（支援 markdown code block 與 thinking 模式）
export function extractJSON(text) {
  // 1. 先嘗試從 markdown code block 取出
  const mdMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (mdMatch) {
    try { return JSON.parse(mdMatch[1].trim()) } catch {}
  }

  // 2. 用括號平衡法找到第一個完整的 JSON 物件（比貪婪 regex 更可靠）
  let depth = 0, start = -1
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '{') {
      if (depth === 0) start = i
      depth++
    } else if (text[i] === '}') {
      depth--
      if (depth === 0 && start !== -1) {
        try { return JSON.parse(text.slice(start, i + 1)) } catch {}
        start = -1
      }
    }
  }

  throw new Error('AI 未回傳有效 JSON')
}

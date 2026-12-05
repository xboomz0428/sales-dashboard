/**
 * Google Gemini API 工具函式（工具頁的 AI 文案產生器）
 * Key：優先用右上角 🔑 存的那一把，沒有才用部署時設定的 VITE_GOOGLE_AI_KEY。
 * 模型：依管理員在 🔑 設定的「AI 文案產生器」對應。
 */
import { getStoredApiKey } from './ai'
import { postGenerate } from './aiModels'
import { getModelFor } from './aiModelConfig'

export async function geminiGenerate(prompt) {
  const apiKey = getStoredApiKey() || import.meta.env.VITE_GOOGLE_AI_KEY
  if (!apiKey) throw new Error('尚未設定 AI API Key（請點右上角 🔑）')
  const res = await postGenerate({
    apiKey,
    model: getModelFor('copy'),
    body: {
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: { temperature: 0.8, maxOutputTokens: 2048 },
    },
  })
  const data = await res.json()
  const parts = data.candidates?.[0]?.content?.parts || []
  return parts.filter(p => !p.thought).map(p => p.text || '').join('')
}

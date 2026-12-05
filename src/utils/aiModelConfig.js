/**
 * aiModelConfig.js — 「用途 → 模型」對應與模型清單的讀寫（瀏覽器端）
 *
 * 對應：存在 Supabase dashboard_settings.ai_model_config（所有登入者可讀；資料庫權限允許 admin／manager 寫入，
 *       畫面只開放 admin 修改），本機另存一份快取，讓每次呼叫 AI 時可以同步取得、離線或示範模式也能運作。
 * 清單：向 Google 即時抓回後存本機快取，只用來填下拉選單。
 */
import { supabase } from '../config/supabase'
import { normalizeModelConfig, resolveModel, fetchModelList } from './aiModels'

export const SETTING_KEY = 'ai_model_config'
export const CONFIG_EVENT = 'sdash-ai-model-config'
const LS_CONFIG = 'sdash_ai_model_config'
const LS_LIST = 'sdash_ai_model_list'

function readJson(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') } catch { return null }
}

/** 目前生效的對應（本機快取） */
export function getModelConfig() {
  return normalizeModelConfig(readJson(LS_CONFIG))
}

/** 某用途現在要用哪個模型；每次呼叫 AI 前才取，設定一改立刻生效 */
export function getModelFor(useId) {
  return resolveModel(getModelConfig(), useId)
}

function cacheConfig(cfg) {
  try { localStorage.setItem(LS_CONFIG, JSON.stringify(cfg)) } catch { /* 存不進去就只在這次生效 */ }
  try { window.dispatchEvent(new Event(CONFIG_EVENT)) } catch { /* 非瀏覽器環境 */ }
}

/**
 * 從資料庫讀回對應並更新本機快取。
 * 沒登入時不讀：dashboard_settings 只開放給登入者，未登入查詢會得到「0 列、沒有錯誤」，
 * 不能把那當成「管理員沒設定」而把快取清掉。讀取失敗一律丟錯、保留原快取。
 */
export async function loadModelConfig(client = supabase) {
  if (!client) return getModelConfig()
  const { data: sess } = await client.auth.getSession()
  if (!sess?.session) return getModelConfig()
  const { data, error } = await client.from('dashboard_settings').select('value').eq('key', SETTING_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  const cfg = normalizeModelConfig(data?.value)
  cacheConfig(cfg)
  return cfg
}

/** 儲存對應（管理員）。資料庫沒寫成功就丟錯，不更新本機快取，避免畫面顯示已儲存但其他人沒套用 */
export async function saveModelConfig(cfg, client = supabase) {
  const clean = normalizeModelConfig(cfg)
  if (client) {
    const { data, error } = await client.from('dashboard_settings')
      .upsert({ key: SETTING_KEY, value: JSON.stringify(clean), updated_at: new Date().toISOString() }, { onConflict: 'key' })
      .select('key')
    if (error) throw new Error(error.message)
    if (!data?.length) throw new Error('沒有寫入任何資料（帳號可能沒有修改設定的權限）')
  }
  cacheConfig(clean)
  return clean
}

/**
 * 只改一個用途的模型（model 為空字串＝改回跟隨預設模型）。
 * 先從資料庫讀回最新設定再合併這一項：本機快取可能是舊的（別台裝置剛改過、或這台還沒讀到），
 * 拿它整份寫回去會把別人的設定洗掉。讀不到最新設定就不寫，直接丟錯。
 */
export async function saveModelForUse(useId, model, client = supabase) {
  const latest = await loadModelConfig(client)
  const uses = { ...latest.uses }
  if (model) uses[useId] = model
  else delete uses[useId]
  return saveModelConfig({ ...latest, uses }, client)
}

/** 上次抓回的模型清單：{ at, models } 或 null */
export function getCachedModelList() {
  const v = readJson(LS_LIST)
  return v && Array.isArray(v.models) ? { at: Number(v.at) || 0, models: v.models } : null
}

/** 向 Google 重新抓模型清單並更新快取 */
export async function refreshModelList(apiKey) {
  const models = await fetchModelList(apiKey)
  const entry = { at: Date.now(), models }
  try { localStorage.setItem(LS_LIST, JSON.stringify(entry)) } catch { /* 清單太大存不下時仍回傳這次結果 */ }
  return entry
}

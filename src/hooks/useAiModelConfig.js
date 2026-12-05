import { useEffect, useState } from 'react'
import { getModelConfig, CONFIG_EVENT } from '../utils/aiModelConfig'

/** 目前生效的「用途 → 模型」對應；設定一儲存（含其他分頁）畫面就跟著更新 */
export function useAiModelConfig() {
  const [cfg, setCfg] = useState(getModelConfig)
  useEffect(() => {
    const sync = () => setCfg(getModelConfig())
    window.addEventListener(CONFIG_EVENT, sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener(CONFIG_EVENT, sync)
      window.removeEventListener('storage', sync)
    }
  }, [])
  return cfg
}

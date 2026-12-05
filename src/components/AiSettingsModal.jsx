import { useEffect, useRef, useState } from 'react'
import { getStoredApiKey, setStoredApiKey } from '../utils/ai'
import { AI_USES, FALLBACK_MODEL, resolveModel } from '../utils/aiModels'
import { getModelConfig, loadModelConfig, saveModelConfig, getCachedModelList, refreshModelList } from '../utils/aiModelConfig'
import AiModelSelect from './AiModelSelect'

const LIST_MAX_AGE_MS = 12 * 60 * 60 * 1000   // 清單超過半天就在開啟時自動重抓

function fmtTime(ts) {
  if (!ts) return ''
  const d = new Date(ts)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getMonth() + 1}/${d.getDate()} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 🔑 AI 設定：API Key＋模型對應
 * - Key 存在各自的瀏覽器；儲存後立刻向 Google 抓這把 Key 能用的模型（順便驗證 Key 有沒有效）
 * - 「用途 → 模型」對應由管理員設定，存資料庫，所有使用者共用；其他角色只能看
 */
export default function AiSettingsModal({ open, onClose, isAdmin }) {
  const [keyInput, setKeyInput] = useState('')
  const [savedKey, setSavedKey] = useState('')
  const [list, setList] = useState(null)             // { at, models }
  const [listBusy, setListBusy] = useState(false)
  const [listError, setListError] = useState('')
  const [draft, setDraft] = useState(() => getModelConfig())
  const [dirty, setDirty] = useState(false)
  const [saveBusy, setSaveBusy] = useState(false)
  const [saveMsg, setSaveMsg] = useState(null)       // { ok, text }
  // 'loading'｜'ready'｜'failed'：讀到資料庫最新設定之前不讓人改、也不讓人存，
  // 否則會拿這台裝置的舊設定整份蓋掉別台剛存的設定
  const [cfgState, setCfgState] = useState('loading')
  const openSeq = useRef(0)

  const reloadConfig = async () => {
    const seq = ++openSeq.current
    setCfgState('loading'); setSaveMsg(null)
    try {
      const cfg = await loadModelConfig()
      if (seq !== openSeq.current) return
      setDraft(cfg); setDirty(false); setCfgState('ready')
    } catch (e) {
      if (seq !== openSeq.current) return
      setCfgState('failed')
      setSaveMsg({ ok: false, text: `讀取模型設定失敗，畫面顯示的是這台裝置上次的設定${isAdmin ? '，讀到最新設定前不能修改' : ''}：${e.message}` })
    }
  }

  const fetchList = async (key) => {
    setListBusy(true); setListError('')
    try {
      setList(await refreshModelList(key))
    } catch (e) {
      setListError(e.message === 'NO_API_KEY' ? '請先輸入並儲存 API Key' : e.message)
    }
    setListBusy(false)
  }

  useEffect(() => {
    if (!open) return
    const key = getStoredApiKey()
    const cached = getCachedModelList()
    setKeyInput(key); setSavedKey(key)
    setList(cached); setListError('')
    setDraft(getModelConfig()); setDirty(false); setSaveMsg(null)
    reloadConfig()   // 以資料庫為準
    if (key && (!cached || Date.now() - cached.at > LIST_MAX_AGE_MS)) fetchList(key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  if (!open) return null

  const models = list?.models || []
  const keyChanged = keyInput.trim() !== savedKey

  const saveKey = () => {
    const k = keyInput.trim()
    setStoredApiKey(k); setSavedKey(k)
    if (k) fetchList(k)
  }
  const clearKey = () => {
    setStoredApiKey(''); setSavedKey(''); setKeyInput('')
    setListError('')
  }

  const setDefault = (v) => { setDraft(d => ({ ...d, default: v })); setDirty(true); setSaveMsg(null) }
  const setUse = (id, v) => {
    setDraft(d => {
      const uses = { ...d.uses }
      if (v) uses[id] = v; else delete uses[id]
      return { ...d, uses }
    })
    setDirty(true); setSaveMsg(null)
  }
  const saveConfig = async () => {
    setSaveBusy(true); setSaveMsg(null)
    try {
      const saved = await saveModelConfig(draft)
      setDraft(saved); setDirty(false)
      setSaveMsg({ ok: true, text: '已儲存，所有使用者下次呼叫 AI 時就會套用' })
    } catch (e) {
      setSaveMsg({ ok: false, text: `儲存失敗，設定沒有變更：${e.message}` })
    }
    setSaveBusy(false)
  }

  const effectiveDefault = draft.default || FALLBACK_MODEL

  const requestClose = () => {
    if (dirty && !window.confirm('模型設定還沒儲存，確定要關閉嗎？')) return
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4" onClick={requestClose}>
      <div className="bg-white dark:bg-gray-800 rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto" onClick={e => e.stopPropagation()}>
        <div className="p-6 space-y-5">

          {/* ── API Key ── */}
          <section>
            <h3 className="text-lg font-bold text-gray-800 dark:text-gray-100 mb-1">🔑 AI 設定</h3>
            <p className="text-sm text-gray-400 dark:text-gray-500 mb-3">
              Google AI Studio API Key，用於 AI 分析、AI 報告、目標建議等功能。Key 只存在你的瀏覽器，不會上傳。<br />
              <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="text-blue-500 hover:underline">→ 前往 Google AI Studio 取得 Key</a>
            </p>
            <input
              type="password" value={keyInput} onChange={e => setKeyInput(e.target.value)}
              placeholder="AIza..." aria-label="API Key"
              className="w-full px-4 py-2.5 border border-gray-200 dark:border-gray-600 rounded-xl text-base font-mono focus:outline-none focus:border-blue-400 mb-3 bg-white dark:bg-gray-700 text-gray-800 dark:text-gray-100"
            />
            <div className="flex gap-2 justify-end flex-wrap">
              {savedKey && (
                <button onClick={clearKey}
                  className="px-4 py-2 rounded-xl border border-red-200 dark:border-red-700 text-red-600 dark:text-red-400 text-sm hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors">
                  清除 Key
                </button>
              )}
              <button onClick={saveKey} disabled={!keyInput.trim() || !keyChanged}
                className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-colors disabled:opacity-40">
                {keyChanged || !savedKey ? '儲存 Key 並抓取模型' : 'Key 已儲存'}
              </button>
            </div>
          </section>

          {/* ── 模型清單 ── */}
          <section className="border-t border-gray-100 dark:border-gray-700 pt-4">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <p className="text-sm font-bold text-gray-700 dark:text-gray-200">可用模型</p>
              <button onClick={() => fetchList(savedKey)} disabled={!savedKey || listBusy}
                className="text-sm px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors disabled:opacity-40">
                {listBusy ? '抓取中…' : '🔄 重新抓取'}
              </button>
            </div>
            <p className="text-sm mt-1.5" role="status">
              {listError
                ? <span className="text-red-600 dark:text-red-400">⚠️ {listError}</span>
                : listBusy
                  ? <span className="text-gray-400 dark:text-gray-500">正在向 Google 查詢這把 Key 能用的模型…</span>
                  : list
                    ? <span className="text-emerald-600 dark:text-emerald-400">✓ 這把 Key 可用 {models.length} 個模型（{fmtTime(list.at)} 向 Google 抓取）</span>
                    : <span className="text-gray-400 dark:text-gray-500">{savedKey ? '尚未抓取模型清單' : '儲存 Key 之後會自動抓取可用的模型'}</span>}
            </p>
          </section>

          {/* ── 模型對應 ── */}
          <section className="border-t border-gray-100 dark:border-gray-700 pt-4">
            <p className="text-sm font-bold text-gray-700 dark:text-gray-200">各功能使用的模型</p>
            <p className="text-xs text-gray-400 dark:text-gray-500 mt-0.5 mb-3">
              {isAdmin ? '由管理員設定，儲存後所有使用者共用。沒有另外指定的功能會用「預設模型」。' : '由管理員設定，所有使用者共用。'}
            </p>

            {isAdmin ? (
              <div className="space-y-3">
                <div>
                  <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">預設模型</label>
                  <AiModelSelect ariaLabel="預設模型" value={draft.default} onChange={setDefault} models={models} disabled={cfgState !== 'ready'}
                    inheritLabel={`尚未指定（使用 ${FALLBACK_MODEL}）`} />
                </div>
                {AI_USES.map(u => (
                  <div key={u.id}>
                    <label className="block text-xs font-bold text-gray-500 dark:text-gray-400 mb-1">
                      {u.label}<span className="font-normal text-gray-400 dark:text-gray-500">　{u.desc}</span>
                    </label>
                    <AiModelSelect ariaLabel={u.label} value={draft.uses[u.id] || ''} onChange={v => setUse(u.id, v)} models={models} disabled={cfgState !== 'ready'}
                      inheritLabel={`跟隨預設模型（${effectiveDefault}）`} />
                  </div>
                ))}
                {!models.length && (
                  <p className="text-xs text-amber-600 dark:text-amber-400">還沒有模型清單，請先儲存有效的 API Key，或按上方「重新抓取」。</p>
                )}
                <div className="flex items-center justify-end gap-3 flex-wrap pt-1">
                  {saveMsg && <span className={`text-sm ${saveMsg.ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'}`} role="status">{saveMsg.text}</span>}
                  {cfgState === 'failed' && (
                    <button onClick={reloadConfig}
                      className="px-4 py-2 rounded-xl border border-gray-200 dark:border-gray-600 text-gray-600 dark:text-gray-300 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">
                      重新讀取設定
                    </button>
                  )}
                  <button onClick={saveConfig} disabled={!dirty || saveBusy || cfgState !== 'ready'}
                    className="px-4 py-2 rounded-xl bg-blue-600 text-white text-sm font-semibold hover:bg-blue-700 transition-colors disabled:opacity-40">
                    {saveBusy ? '儲存中…' : cfgState === 'loading' ? '讀取設定中…' : '儲存模型設定'}
                  </button>
                </div>
              </div>
            ) : (
              <>
                <dl className="text-sm divide-y divide-gray-100 dark:divide-gray-700">
                  {AI_USES.map(u => (
                    <div key={u.id} className="flex items-center justify-between gap-3 py-1.5">
                      <dt className="text-gray-600 dark:text-gray-300">{u.label}</dt>
                      <dd className="font-mono text-xs text-gray-800 dark:text-gray-100 text-right break-all">{resolveModel(draft, u.id)}</dd>
                    </div>
                  ))}
                </dl>
                {saveMsg && !saveMsg.ok && <p className="text-sm text-red-600 dark:text-red-400 mt-2" role="status">{saveMsg.text}</p>}
              </>
            )}
          </section>

          <div className="flex justify-end border-t border-gray-100 dark:border-gray-700 pt-4">
            <button onClick={requestClose}
              className="px-4 py-2 rounded-xl border border-gray-200 dark:border-gray-600 text-gray-500 dark:text-gray-400 text-sm hover:bg-gray-50 dark:hover:bg-gray-700 transition-colors">
              關閉
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

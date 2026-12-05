/**
 * 模型下拉選單：選項來自向 Google 抓回的清單（不寫死）。
 * - inheritLabel 有值時，第一個選項是「不另外指定」（value 為空字串）
 * - 目前設定的模型若不在清單裡（被下架、或清單還沒抓），仍保留成一個選項並標示出來，不會被默默換掉
 */
export default function AiModelSelect({ value, onChange, models = [], inheritLabel, disabled, className = '', ariaLabel }) {
  const text = models.filter(m => m.group !== 'other')
  const other = models.filter(m => m.group === 'other')
  const missing = value && !models.some(m => m.id === value)
  const optionLabel = (m) => (m.label && m.label !== m.id ? `${m.label}（${m.id}）` : m.id)

  return (
    <select
      value={value || ''}
      onChange={e => onChange(e.target.value)}
      disabled={disabled}
      aria-label={ariaLabel}
      className={`w-full px-3 py-2 text-sm border border-gray-200 dark:border-gray-600 dark:bg-gray-700 dark:text-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-blue-300 bg-white disabled:opacity-60 ${className}`}
    >
      {inheritLabel != null && <option value="">{inheritLabel}</option>}
      {missing && <option value={value}>{value}（不在目前抓到的清單裡）</option>}
      {text.length > 0 && (
        <optgroup label="文字／分析模型">
          {text.map(m => <option key={m.id} value={m.id}>{optionLabel(m)}</option>)}
        </optgroup>
      )}
      {other.length > 0 && (
        <optgroup label="其他（語音、圖片等，通常不適合分析）">
          {other.map(m => <option key={m.id} value={m.id}>{optionLabel(m)}</option>)}
        </optgroup>
      )}
    </select>
  )
}

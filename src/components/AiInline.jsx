import { parseAiInline } from '../utils/aiText'

/**
 * AI 文字的行內排版：***粗斜體***、**粗體**、`程式碼`、*斜體*，以及 normalizeAiMarkup 產生的行內標記
 * （換行、粗體、斜體、底線、螢光、刪除線、下標、上標；可以互相巢狀）。
 * 逐段產生元件，不把字串當 HTML 塞進頁面。傳入的文字請先經過 normalizeAiMarkup。
 */
const MARK_CLASS = {
  u: 'underline underline-offset-2',
  mark: 'bg-yellow-100 dark:bg-yellow-500/30 text-inherit rounded px-0.5',
  del: 'line-through opacity-70',
  sub: '',
  sup: '',
}
const MARK_TAGS = { u: 'u', mark: 'mark', del: 'del', sub: 'sub', sup: 'sup' }

function renderNodes(nodes, cls, keyPrefix) {
  return nodes.map((n, i) => {
    if (typeof n === 'string') return n
    const key = `${keyPrefix}${i}`
    if (n.t === 'br') return <br key={key} />
    if (n.t === 'code') return <code key={key} className={cls.code}>{n.text}</code>
    const kids = renderNodes(n.children, cls, `${key}-`)
    if (n.t === 'b') return <strong key={key} className={cls.strong}>{kids}</strong>
    if (n.t === 'i') return <em key={key} className={cls.em}>{kids}</em>
    const Tag = MARK_TAGS[n.t]
    return Tag ? <Tag key={key} className={MARK_CLASS[n.t] || undefined}>{kids}</Tag> : <span key={key}>{kids}</span>
  })
}

export function renderAiInline(text, classes = {}, keyPrefix = '') {
  if (typeof text !== 'string') return text
  const { strong = 'font-bold', code = 'font-mono', em = 'italic' } = classes
  return renderNodes(parseAiInline(text), { strong, code, em }, keyPrefix)
}

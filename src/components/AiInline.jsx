import { INLINE_MARK_SOURCE, stripStrayMarks } from '../utils/aiText'

/**
 * AI 文字的行內排版：***粗斜體***、**粗體**、`程式碼`、*斜體*，以及 normalizeAiMarkup 保留下來的行內標記
 * （<br> 換行、<u> 底線、<mark> 螢光、<del> 刪除線、<sub> 下標、<sup> 上標）。
 * 逐段產生元件，不把字串當 HTML 塞進頁面。傳入的文字請先經過 normalizeAiMarkup。
 */
const SPLIT_RE = new RegExp(`(\\*\\*\\*[^*]+\\*\\*\\*|\\*\\*[^*]+\\*\\*|\`[^\`]+\`|\\*[^*]+\\*|${INLINE_MARK_SOURCE})`, 'g')
const MARK_RE = /^<(u|mark|del|sub|sup)>([^<]*)<\/\1>$/

const MARK_CLASS = {
  u: 'underline underline-offset-2',
  mark: 'bg-yellow-100 dark:bg-yellow-500/30 text-inherit rounded px-0.5',
  del: 'line-through opacity-70',
  sub: '',
  sup: '',
}

export function renderAiInline(text, classes = {}, keyPrefix = '') {
  if (typeof text !== 'string') return text
  const { strong = 'font-bold', code = 'font-mono', em = 'italic' } = classes
  const inner = (s, key) => renderAiInline(s, classes, `${key}-`)
  return text.split(SPLIT_RE).map((p, i) => {
    const key = `${keyPrefix}${i}`
    if (!p) return null
    if (p === '<br>') return <br key={key} />
    if (p.startsWith('***') && p.endsWith('***') && p.length > 6)
      return <strong key={key} className={strong}><em className={em}>{inner(p.slice(3, -3), key)}</em></strong>
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4)
      return <strong key={key} className={strong}>{inner(p.slice(2, -2), key)}</strong>
    // 程式碼裡不做任何排版：行內標記換成空白／拿掉，其餘照原文
    if (p.startsWith('`') && p.endsWith('`') && p.length > 2)
      return <code key={key} className={code}>{stripStrayMarks(p.slice(1, -1).split('<br>').join(' '))}</code>
    if (p.startsWith('*') && p.endsWith('*') && p.length > 2)
      return <em key={key} className={em}>{inner(p.slice(1, -1), key)}</em>
    const m = p.match(MARK_RE)
    if (m) {
      const Tag = m[1]
      return <Tag key={key} className={MARK_CLASS[Tag] || undefined}>{inner(m[2], key)}</Tag>
    }
    return stripStrayMarks(p)
  })
}

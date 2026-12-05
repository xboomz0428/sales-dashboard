/**
 * aiText.js — AI 回覆裡的 HTML 標籤處理（純函式）
 *
 * 模型被要求輸出 Markdown，但常常夾帶 HTML：表格儲存格裡用 <br> 換行最常見，其次是
 * <b>/<strong>、<sub>/<sup>、<span style=…>、<p>、<ul><li>，甚至整個 <table>。
 * 畫面是自己解析 Markdown 再產生元件（不把模型的輸出當 HTML 直接塞進頁面，那樣不安全），
 * 所以沒處理到的標籤會原樣顯示成文字。這裡把它們統一轉掉：
 *
 *   normalizeAiMarkup(text)  給會排版的地方（AI 分析報告、PDF）：
 *       區塊結構轉成 Markdown（標題、清單、分隔線、表格、行內程式碼），行內排版轉成「行內標記」：
 *       <br>、<b>/<strong>、<i>/<em>、<u>、<mark>、<del>、<sub>、<sup> 各自變成一對私用字元包住的記號
 *       （例如 U+E000 "b" U+E001 … U+E000 "/b" U+E001），其餘已知標籤拆掉、只留文字。
 *       用私用字元而不用尖括號，是為了讓正文裡真的寫著「<b>」的文字（例如 &lt;b&gt; 解碼後）不會被當成標記。
 *       粗體／斜體不轉成星號，所以巢狀（<b>注意：<i>重要</i></b>）也不會多出星號。
 *       輸出交給 renderAiInline（畫面）或 escapedAiInlineToHtml（PDF）排版，不可直接顯示。
 *   aiTextToPlain(text)      給只顯示純文字的地方（問答泡泡、LINE、知識庫草稿、文案）：
 *       <br> 變成換行（表格列裡變成「／」以免把一列拆成兩行），其餘行內標籤（含 <b>、<i>、<code>）拆掉只留文字；
 *       模型自己寫的 Markdown（**x**）不動。
 *
 * 什麼才算標籤（避免誤傷正文）：
 *   ・只認標準的 HTML 標籤名稱，而且「<」後面要緊接名稱——「<15%」「a < b > c」「<客戶名稱>」都不算。
 *   ・單一字母的標籤（a、b、i、p、q、s、u）必須是小寫，而且同一段文字裡要找得到它的結束標籤，
 *     否則當成正文——「尺寸 <S>、<M>、<L>」「方案 <A> 與 <B>」不會被吃掉。
 *   ・以 ``` 包起來的程式碼區塊完全不處理。
 *   ・一個 <table>…</table>（不論寫成一行或多行、有無 thead/tbody）轉成連續的 Markdown 表格列，中間沒有空行。
 */

const O = '\uE000'   // 行內標記的開頭／結尾（私用字元；輸入裡原有的會先被拿掉）
const C = '\uE001'
const mark = (name, close) => `${O}${close ? '/' : ''}${name}${C}`
const BR = mark('br')
const TABLE_END = mark('tblend')   // 轉換過程中的暫時記號（HTML 表格結束的位置），不會出現在輸出裡

const KNOWN_TAGS = ('a|abbr|article|aside|b|big|blockquote|body|br|caption|center|cite|code|col|colgroup|dd|del|details|div|dl|dt|em|'
  + 'figcaption|figure|font|footer|h[1-6]|head|header|hr|html|i|img|ins|kbd|li|main|mark|nav|ol|p|pre|q|s|section|small|span|strike|'
  + 'strong|sub|summary|sup|table|tbody|td|tfoot|th|thead|title|tr|tt|u|ul|var').split('|')
const SINGLE_LETTER = KNOWN_TAGS.filter(n => n.length === 1)

const ATTRS = '(?:\\s[^<>]*)?'

// 依「什麼才算標籤」的規則，把 names 分成：多字母（不分大小寫）與這段文字裡可用的單字母（只認小寫）
function groups(names, single) {
  const multi = names.filter(n => n.length > 1)
  const one = names.filter(n => n.length === 1 && single.has(n))
  return [[multi, 'gi'], [one, 'g']].filter(([list]) => list.length)
}

// 取代開／關標籤；fn(整個標籤, '/' 或 '', 位置, 整行)
function replaceTags(s, names, single, fn) {
  for (const [list, flags] of groups(names, single)) {
    s = s.replace(new RegExp(`<(/?)(?:${list.join('|')})${ATTRS}/?>`, flags), fn)
  }
  return s
}

// 同一行內成對的標籤 → 前後加上 open／close；落單的（例如跨行）只把標籤拿掉，不留下半個記號
function wrapPairs(s, names, single, open, close) {
  for (const [list, flags] of groups(names, single)) {
    const alt = list.join('|')
    s = s.replace(new RegExp(`<(?:${alt})${ATTRS}>([\\s\\S]*?)</(?:${alt})\\s*>`, flags),
      (m, inner) => (inner.trim() ? `${open}${inner.trim()}${close}` : ''))
  }
  return replaceTags(s, names, single, () => '')
}

const ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", times: '×', divide: '÷', middot: '·', bull: '•', hellip: '…',
  mdash: '—', ndash: '–', rarr: '→', larr: '←', uarr: '↑', darr: '↓', deg: '°', plusmn: '±', le: '≤', ge: '≥', ne: '≠',
  yen: '¥', copy: '©', reg: '®', trade: '™', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', vert: '|', verbar: '|',
}

export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (m, code) => {
    if (code[0] === '#') {
      const n = code[1].toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      return Number.isFinite(n) && n > 31 && n <= 0x10ffff && n !== 0xe000 && n !== 0xe001 ? String.fromCodePoint(n) : m
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, code.toLowerCase()) ? ENTITIES[code.toLowerCase()] : m
  })
}

const isTableRow = (line) => /^\s*\|.*\|\s*$/.test(line)

// 一行文字裡的 HTML → Markdown＋行內標記（可能產生換行，例如 HTML 表格的每一列）
// keepCode：<code> 轉成反引號（排版用）；否則直接拆掉（純文字用）
function convertLine(line, single, keepCode) {
  let s = line
  if (s.indexOf('<') < 0) return s
  s = s.replace(/<br\s*\/?>/gi, BR)
  s = wrapPairs(s, ['i', 'em', 'cite', 'var'], single, mark('i'), mark('i', true))
  s = wrapPairs(s, ['b', 'strong'], single, mark('b'), mark('b', true))
  const tick = keepCode ? '`' : ''
  s = wrapPairs(s, ['code', 'kbd', 'tt'], single, tick, tick)
  s = replaceTags(s, ['s', 'strike', 'del'], single, (m, close) => mark('del', close))
  s = replaceTags(s, ['u', 'ins'], single, (m, close) => mark('u', close))
  s = replaceTags(s, ['mark'], single, (m, close) => mark('mark', close))
  s = replaceTags(s, ['sub'], single, (m, close) => mark('sub', close))
  s = replaceTags(s, ['sup'], single, (m, close) => mark('sup', close))
  // 標題：出現在行首才當成小標（結束後另起一行），其餘只留文字
  let headingOpen = false
  s = s.replace(new RegExp(`<(/?)h[1-6]${ATTRS}>`, 'gi'), (m, close, offset, whole) => {
    if (close) { const end = headingOpen ? '\n' : ''; headingOpen = false; return end }
    if (whole.slice(0, offset).trim()) return ''
    headingOpen = true
    return '### '
  })
  // 清單項目：行首的變成 Markdown 清單，行中的（多半在表格儲存格裡）變成換行＋圓點
  s = s.replace(new RegExp(`<(/?)li${ATTRS}>`, 'gi'), (m, close, offset, whole) =>
    (close ? '' : whole.slice(0, offset).replace(/<\/?(?:ul|ol)(?:\s[^<>]*)?>/gi, '').trim() ? `${BR}• ` : '- '))
  s = s.replace(new RegExp(`<hr${ATTRS}/?>`, 'gi'), '\n---\n')
  // HTML 表格 → Markdown 表格列
  s = s.replace(new RegExp(`<(/?)tr${ATTRS}>`, 'gi'), (m, close) => (close ? '\n' : '| '))
  s = s.replace(new RegExp(`<(/?)t[dh]${ATTRS}>`, 'gi'), (m, close) => (close ? ' | ' : ''))
  s = s.replace(new RegExp(`</table${ATTRS}>`, 'gi'), `\n${TABLE_END}\n`)   // 記下表格在哪裡結束（見 convertSegment）
  s = s.replace(new RegExp(`</?(?:table|thead|tbody|tfoot|caption|colgroup|col)${ATTRS}/?>`, 'gi'), '\n')
  // 區塊標籤：結束的地方換行
  s = replaceTags(s, ['p', 'div', 'blockquote', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'dd', 'dt', 'dl',
    'figure', 'figcaption', 'details', 'summary', 'center'], single, (m, close) => (close ? BR : ''))
  // 其餘已知標籤（span、font、a、ul、ol、small、img…）拆掉，只留文字
  return replaceTags(s, KNOWN_TAGS, single, () => '')
}

const MARK_NAMES = ['br', 'b', 'i', 'u', 'mark', 'del', 'sub', 'sup']
const MARK_SPLIT_RE = new RegExp(`${O}(/?)(${MARK_NAMES.join('|')})${C}`)
const ANY_MARK_RE = new RegExp(`${O}/?[a-z]*${C}`, 'g')
const PRIVATE_RE = /[\uE000\uE001]/g

function finishPiece(piece, keepMarks) {
  let s = piece
  // 行首行尾多出來的換行標記沒有意義（前後的空白保留）
  const trimEdges = (t) => t
    .replace(new RegExp(`^(\\s*)(?:${BR}\\s*)+`), '$1')
    .replace(new RegExp(`(?:\\s*${BR})+(\\s*)$`), '$1')
  const table = isTableRow(s)
  if (table) {
    // 表格列：每個儲存格邊緣的換行標記也拿掉（「| a<br> | b |」）；
    // 用實體寫的直線（&#124;）是儲存格的內容，換成全形，不能解碼後變成多一欄
    s = s.split('|').map(trimEdges).join('|').replace(/&(?:#124|#x7c|vert|verbar);/gi, '｜')
  } else {
    s = trimEdges(s)
  }
  if (!keepMarks) s = s.split(BR).join(table ? ' ／ ' : '\n').replace(ANY_MARK_RE, '')
  return decodeEntities(s)
}

// 程式碼區塊以外的一段文字
function convertSegment(seg, keepMarks) {
  let s = seg
  // script／style 連同內容移除（可能跨行）；只有開頭沒有結尾的，拿掉標籤本身
  s = s.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  s = s.replace(/<\/?(?:script|style)\b[^>]*>/gi, '')
  // 分成多行寫的 HTML 表格：先併成一行，下面才能逐列轉成 Markdown 表格
  s = s.replace(/<table\b[\s\S]*?<\/table\s*>/gi, (m) => m.replace(/\s*\n\s*/g, ' '))
  // 這段文字裡哪些單字母標籤可以當標籤看：找得到小寫的結束標籤才算
  const single = new Set(SINGLE_LETTER.filter(n => new RegExp(`</${n}\\s*>`).test(s)))
  const pieces = []
  for (const line of s.split('\n')) {
    // 轉換過程在行首行尾多產生的換行（表格、分隔線、標題的前後）不需要
    const converted = convertLine(line, single, keepMarks).replace(/^\n+|\n+$/g, '')
    let out = converted.split('\n').map(piece => (piece.trim() === TABLE_END ? TABLE_END : finishPiece(piece, keepMarks)))
    // 一行 HTML 轉出多行時（例如 <table><thead>…<tbody>…），中間轉出來的空行拿掉，
    // 否則表格列之間有空行，排版時會被拆成兩個表格
    if (out.length > 1) out = out.filter(piece => piece.trim())
    else if (out[0] === TABLE_END) out = ['']   // 整行只有一個落單的 </table>：和其他被拆掉的標籤一樣留下一個空行
    pieces.push(...out)
  }
  // 表格結束記號：前一行是表格列、後面緊接著又是表格列（同一行或下一行開始的另一個表格）時，
  // 換成一個空行，兩個表格才不會併成一個；其餘情況直接拿掉
  const done = []
  for (let i = 0; i < pieces.length; i++) {
    if (pieces[i] !== TABLE_END) { done.push(pieces[i]); continue }
    let j = i + 1
    while (j < pieces.length && pieces[j] === TABLE_END) j++
    if (done.length && isTableRow(done[done.length - 1]) && j < pieces.length && isTableRow(pieces[j])) done.push('')
  }
  return done.join('\n').replace(/\n{3,}/g, '\n\n')
}

function normalize(text, keepMarks) {
  const out = []
  let buf = []
  let inCode = false
  const flush = () => { if (buf.length) { out.push(convertSegment(buf.join('\n'), keepMarks)); buf = [] } }
  for (const line of String(text ?? '').replace(PRIVATE_RE, '').split('\n')) {
    const fence = line.trimStart().startsWith('```')
    if (fence && !inCode) flush()
    if (fence || inCode) out.push(line)
    else buf.push(line)
    if (fence) inCode = !inCode
  }
  flush()
  return out.join('\n')
}

/** 給會排版的地方：輸出 Markdown＋行內標記（br、b、i、u、mark、del、sub、sup），交給 renderAiInline／escapedAiInlineToHtml */
export function normalizeAiMarkup(text) {
  return normalize(text, true)
}

/** 給只顯示純文字的地方：所有標籤都拆掉（含 <b>、<i>、<code>），<br> 變成換行（表格列裡變成「／」） */
export function aiTextToPlain(text) {
  return normalize(text, false)
}

// ─── 行內排版：把一行文字解析成節點樹（畫面與 PDF 共用） ───────────────────────────
// 節點：字串（文字）、{ t: 'br' }、{ t: 'code', text }、{ t: 'b'|'i'|'u'|'mark'|'del'|'sub'|'sup', children }
// Markdown 的 ***x***、**x**、`x`、*x* 照舊辨識（規則與 v0.0.158 相同），行內標記可以和它們互相巢狀。

// 程式碼裡不做任何排版：換行標記換成空白，其餘標記拿掉
const codeText = (s) => s.split(BR).join(' ').replace(ANY_MARK_RE, '').replace(PRIVATE_RE, '')

const CODE_SLOT_RE = new RegExp(`${O}c\\d+${C}`, 'g')
const EVENT_SPLIT_RE = new RegExp(`${O}(/?)(${MARK_NAMES.join('|')}|c\\d+)${C}`)
const B_OPEN = mark('b'), B_CLOSE = mark('b', true), I_OPEN = mark('i'), I_CLOSE = mark('i', true)

/**
 * 一行文字 → 事件序列（文字、{open}、{close}、{t:'br'}、{t:'code'}）。不遞迴，長度再長也不會堆疊溢位。
 *   ① 行內程式碼 `x` 先整段取出、換成佔位記號——裡面的星號與標記都不當排版用
 *   ② Markdown 的粗體／斜體換成和 HTML 標籤同一套行內標記，順序是：***x*** → 單獨一顆星的 *x* → **x** → 剩下的 *x*。
 *      「x」都是不含星號的一段；先換掉的會變成標記（不含星號），所以 *甲 **乙** 丙* 與 **甲 *乙* 丙** 兩種包法都成立。
 *      湊不成對的星號（****、單獨一顆 *）原樣留著。
 *   ③ 依標記切開；巢狀是否正確交給 parseAiInline 的堆疊處理。
 */
function toEvents(s, out) {
  const codes = []
  let t = s.replace(CODE_SLOT_RE, '').replace(/`([^`]+)`/g, (m, inner) => {
    codes.push(codeText(inner))
    return `${O}c${codes.length - 1}${C}`
  })
  t = t.replace(/\*\*\*([^*]+)\*\*\*/g, `${B_OPEN}${I_OPEN}$1${I_CLOSE}${B_CLOSE}`)
  t = t.replace(/(^|[^*])\*(?!\*)([^*]+)\*(?!\*)/g, `$1${I_OPEN}$2${I_CLOSE}`)
  t = t.replace(/\*\*([^*]+)\*\*/g, `${B_OPEN}$1${B_CLOSE}`)
  t = t.replace(/\*([^*]+)\*/g, `${I_OPEN}$1${I_CLOSE}`)
  const parts = t.split(EVENT_SPLIT_RE)   // [文字, '/' 或 '', 名稱, 文字, …]
  for (let k = 0; k < parts.length; k += 3) {
    if (parts[k]) out.push(parts[k].replace(PRIVATE_RE, ''))
    if (k + 2 >= parts.length) continue
    const name = parts[k + 2], closing = !!parts[k + 1]
    if (name === 'br') out.push({ t: 'br' })
    else if (/^c\d+$/.test(name)) {
      const text = codes[Number(name.slice(1))]
      if (!closing && text != null) out.push({ t: 'code', text })
    } else out.push(closing ? { close: name } : { open: name })
  }
  return out
}

/**
 * 解析 normalizeAiMarkup 的輸出（一行）成節點樹。標記一定巢狀正確：
 * 關閉標記若不在目前開啟的範圍裡就忽略；關閉外層時，裡面還開著的一併關閉；結尾還開著的自動關閉。
 */
export function parseAiInline(text) {
  const root = { children: [] }
  const stack = [root]
  const push = (node) => {
    const kids = stack[stack.length - 1].children
    if (typeof node === 'string' && typeof kids[kids.length - 1] === 'string') kids[kids.length - 1] += node
    else if (node !== '') kids.push(node)
  }
  for (const ev of toEvents(String(text ?? ''), [])) {
    if (ev.open) {
      const node = { t: ev.open, children: [] }
      push(node)
      stack.push(node)
    } else if (ev.close) {
      let k = stack.length - 1
      while (k > 0 && stack[k].t !== ev.close) k--
      if (k > 0) stack.length = k
    } else push(ev)
  }
  return root.children
}

const HTML_TAG = { b: 'strong', i: 'em', u: 'u', mark: 'mark', del: 'del', sub: 'sub', sup: 'sup' }

function nodesToHtml(nodes) {
  return nodes.map(n => {
    if (typeof n === 'string') return n
    if (n.t === 'br') return '<br>'
    if (n.t === 'code') return `<code>${n.text}</code>`
    const tag = HTML_TAG[n.t]
    return tag ? `<${tag}>${nodesToHtml(n.children)}</${tag}>` : nodesToHtml(n.children)
  }).join('')
}

/**
 * PDF 用：文字（normalizeAiMarkup 的輸出）先經過 HTML 跳脫，再交給這裡把行內標記與 Markdown 行內格式
 * 轉成真正的標籤。產生的標籤只有固定的幾種、不帶屬性、而且一定成對：
 * <br>、<strong>、<em>、<code>、<u>、<mark>、<del>、<sub>、<sup>；文字部分維持跳脫後的樣子。
 */
export function escapedAiInlineToHtml(escaped) {
  return nodesToHtml(parseAiInline(escaped))
}

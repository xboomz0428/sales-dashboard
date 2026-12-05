/**
 * aiText.js — AI 回覆裡的 HTML 標籤處理（純函式）
 *
 * 模型被要求輸出 Markdown，但常常夾帶 HTML：表格儲存格裡用 <br> 換行最常見，其次是
 * <b>/<strong>、<sub>/<sup>、<span style=…>、<p>、<ul><li>，甚至整個 <table>。
 * 畫面是自己解析 Markdown 再產生元件（不把模型的輸出當 HTML 直接塞進頁面，那樣不安全），
 * 所以沒處理到的標籤會原樣顯示成文字。這裡把它們統一轉掉：
 *
 *   normalizeAiMarkup(text)  給會排版的地方（AI 分析報告、PDF）：
 *       能用 Markdown 表達的轉成 Markdown（粗體、斜體、行內程式碼、標題、清單、分隔線、表格），
 *       只留下少數「行內標記」交給排版程式處理：<br>、<u>、<mark>、<del>、<sub>、<sup>；其餘已知標籤拆掉、只留文字。
 *   aiTextToPlain(text)      給只顯示純文字的地方（問答泡泡、LINE、知識庫草稿、文案）：
 *       <br> 變成換行（表格列裡變成「／」以免把一列拆成兩行），行內標記拆掉只留文字。
 *       已知問題：<b>／<i>／<code> 目前和上面一樣轉成 **、*、反引號，沒有直接拆掉（待修）。
 *
 * 什麼才算標籤（避免誤傷正文）：
 *   ・只認標準的 HTML 標籤名稱，而且「<」後面要緊接名稱——「<15%」「a < b > c」「<客戶名稱>」都不算。
 *   ・單一字母的標籤（a、b、i、p、q、s、u）必須是小寫，而且同一段文字裡要找得到它的結束標籤，
 *     否則當成正文——「尺寸 <S>、<M>、<L>」「方案 <A> 與 <B>」不會被吃掉。
 *   ・以 ``` 包起來的程式碼區塊完全不處理。
 */

const O = ''   // 處理過程中暫時代表行內標記的私用字元，最後才換成正式寫法
const C = ''
const mark = (name, close) => `${O}${close ? '/' : ''}${name}${C}`
const BR = mark('br')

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

// 同一行內成對的標籤 → 前後加上 Markdown 記號；落單的（例如跨行）只把標籤拿掉，不留下半個記號
function wrapPairs(s, names, single, sign) {
  for (const [list, flags] of groups(names, single)) {
    const alt = list.join('|')
    s = s.replace(new RegExp(`<(?:${alt})${ATTRS}>([\\s\\S]*?)</(?:${alt})\\s*>`, flags),
      (m, inner) => (inner.trim() ? `${sign}${inner.trim()}${sign}` : ''))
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
      return Number.isFinite(n) && n > 31 && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, code.toLowerCase()) ? ENTITIES[code.toLowerCase()] : m
  })
}

const isTableRow = (line) => /^\s*\|.*\|\s*$/.test(line)

// 一行文字裡的 HTML → Markdown＋暫時標記（可能產生換行，例如 HTML 表格的每一列）
function convertLine(line, single) {
  let s = line
  if (s.indexOf('<') < 0) return s
  s = s.replace(/<br\s*\/?>/gi, BR)
  s = wrapPairs(s, ['i', 'em', 'cite', 'var'], single, '*')
  s = wrapPairs(s, ['b', 'strong'], single, '**')
  s = wrapPairs(s, ['code', 'kbd', 'tt'], single, '`')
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
  s = s.replace(new RegExp(`</?(?:table|thead|tbody|tfoot|caption|colgroup|col)${ATTRS}/?>`, 'gi'), '\n')
  // 區塊標籤：結束的地方換行
  s = replaceTags(s, ['p', 'div', 'blockquote', 'section', 'article', 'aside', 'header', 'footer', 'main', 'nav', 'dd', 'dt', 'dl',
    'figure', 'figcaption', 'details', 'summary', 'center'], single, (m, close) => (close ? BR : ''))
  // 其餘已知標籤（span、font、a、ul、ol、small、img…）拆掉，只留文字
  return replaceTags(s, KNOWN_TAGS, single, () => '')
}

const INLINE_MARKS = ['u', 'mark', 'del', 'sub', 'sup']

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
  if (keepMarks) {
    s = s.split(BR).join('<br>')
    for (const name of INLINE_MARKS) s = s.split(mark(name)).join(`<${name}>`).split(mark(name, true)).join(`</${name}>`)
  } else {
    s = s.split(BR).join(table ? ' ／ ' : '\n')
    for (const name of INLINE_MARKS) s = s.split(mark(name)).join('').split(mark(name, true)).join('')
  }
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
    const converted = convertLine(line, single).replace(/^\n+|\n+$/g, '')
    for (const piece of converted.split('\n')) pieces.push(finishPiece(piece, keepMarks))
  }
  return pieces.join('\n').replace(/\n{3,}/g, '\n\n')
}

function normalize(text, keepMarks) {
  const out = []
  let buf = []
  let inCode = false
  const flush = () => { if (buf.length) { out.push(convertSegment(buf.join('\n'), keepMarks)); buf = [] } }
  for (const line of String(text ?? '').replace(/[]/g, '').split('\n')) {
    const fence = line.trimStart().startsWith('```')
    if (fence && !inCode) flush()
    if (fence || inCode) out.push(line)
    else buf.push(line)
    if (fence) inCode = !inCode
  }
  flush()
  return out.join('\n')
}

/** 給會排版的地方：輸出 Markdown，另保留 <br>、<u>、<mark>、<del>、<sub>、<sup> 這幾種行內標記 */
export function normalizeAiMarkup(text) {
  return normalize(text, true)
}

/** 給只顯示純文字的地方：所有標籤都拆掉，<br> 變成換行（表格列裡變成「／」） */
export function aiTextToPlain(text) {
  return normalize(text, false)
}

/** 行內標記的比對式（排版程式切字串用） */
export const INLINE_MARK_SOURCE = '<br>|<(?:u|mark|del|sub|sup)>[^<]*<\\/(?:u|mark|del|sub|sup)>'

/** 沒有成對的行內標記（例如只有開頭沒有結尾）拿掉，避免顯示成文字 */
export function stripStrayMarks(s) {
  return String(s).replace(/<\/?(?:u|mark|del|sub|sup)>/g, '')
}

/**
 * PDF 用：文字先經過 HTML 跳脫之後，把保留下來的行內標記還原成真正的標籤。
 * 只還原 normalizeAiMarkup 產生的那幾種固定寫法（沒有屬性），其餘維持跳脫狀態。
 */
export function restoreMarksInEscapedHtml(escaped) {
  return String(escaped)
    .replace(/&lt;br&gt;/g, '<br>')
    .replace(/&lt;(u|mark|del|sub|sup)&gt;([^<&]*(?:&(?!lt;)[^<&]*)*)&lt;\/\1&gt;/g, '<$1>$2</$1>')
    .replace(/&lt;\/?(?:u|mark|del|sub|sup)&gt;/g, '')
}

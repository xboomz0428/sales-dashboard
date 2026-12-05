/**
 * erp-import.mjs — ERP 銷售資料自動匯入
 * ─────────────────────────────────────────────────────────────────────────────
 * 在本機（或排程）執行：讀取 ERP 匯出的 .xls → 解析 → 冪等寫入 Supabase sales_data。
 * 解析邏輯直接重用前端的 excelCore.parseBuffer，保證與手動上傳結果一致。
 *
 * 用法：
 *   node scripts/erp-import.mjs "\\\\Wsm_nas\\雲端共用硬碟\\ERP備份\\銷售數據\\20180101_20251231.xls"
 *   node scripts/erp-import.mjs <檔案路徑> --dry-run       # 只解析驗證，不寫入
 *   node scripts/erp-import.mjs <檔案路徑> --replace-all    # 清空整表後匯入（完整歷史檔用）
 *
 * 不帶 --replace-all 時為「檔案層級取代」：同檔名的舊資料會被新資料取代，
 * 其他檔案的資料保留。⚠️ 若新檔日期範圍與其他既有檔案重疊，會造成重複計算，
 * 此時請用 --replace-all 或先確認檔案切割不重疊。
 *
 * 需要 .env（repo 根目錄）：VITE_SUPABASE_URL、VITE_SUPABASE_SERVICE_KEY
 * Windows 排程：用工作排程器執行 erp-import.bat（見 scripts/README-ERP自動匯入.md）
 */
import { readFileSync, existsSync, statSync, readdirSync } from 'fs'
import { basename, resolve, dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { createClient } from '@supabase/supabase-js'
import { parseBuffer } from '../src/utils/excelCore.js'
import { deleteSalesChunked, deleteBatchRowsByStatus } from '../src/utils/salesDelete.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

// ── 讀 .env ──────────────────────────────────────────────────────────────────
function loadEnv() {
  const envPath = resolve(ROOT, '.env')
  if (!existsSync(envPath)) return
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const t = line.trim()
    if (!t || t.startsWith('#')) continue
    const i = t.indexOf('=')
    if (i < 1) continue
    const k = t.slice(0, i).trim(), v = t.slice(i + 1).trim()
    if (k && v && process.env[k] == null) process.env[k] = v
  }
}
loadEnv()

// ── 參數 ─────────────────────────────────────────────────────────────────────
const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const replaceAll = args.includes('--replace-all')
let filePath = args.find(a => !a.startsWith('--')) || process.env.ERP_FILE

if (!filePath) {
  console.error('❌ 請指定檔案或資料夾：node scripts/erp-import.mjs <xls 或資料夾> [--dry-run] [--replace-all]')
  process.exit(1)
}
if (!existsSync(filePath)) {
  console.error(`❌ 找不到路徑：${filePath}（NAS 未連線？）`)
  process.exit(1)
}
// 若給的是資料夾（例如 LCTool 匯出到的 NAS 資料夾），自動挑最新的 .xls/.xlsx
if (statSync(filePath).isDirectory()) {
  const dir = filePath
  const xls = readdirSync(dir)
    .filter(f => /\.xlsx?$/i.test(f) && !f.startsWith('~$'))
    .map(f => ({ f, m: statSync(join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m)
  if (!xls.length) { console.error(`❌ 資料夾內沒有 xls：${dir}`); process.exit(1) }
  filePath = join(dir, xls[0].f)
  console.log(`📁 資料夾模式：挑選最新檔 ${xls[0].f}`)
}

const SUPABASE_URL = process.env.VITE_SUPABASE_URL
const SERVICE_KEY  = process.env.VITE_SUPABASE_SERVICE_KEY
if (!dryRun && (!SUPABASE_URL || !SERVICE_KEY)) {
  console.error('❌ .env 缺少 VITE_SUPABASE_URL 或 VITE_SUPABASE_SERVICE_KEY')
  process.exit(1)
}

// ── 解析 ─────────────────────────────────────────────────────────────────────
const sourceFile = basename(filePath)
console.log(`📄 讀取 ${filePath}`)
const buf = readFileSync(filePath)
const { rows } = parseBuffer(new Uint8Array(buf).buffer)

if (!rows.length) { console.error('❌ 檔案無可解析的資料列'); process.exit(1) }

const byYear = {}
for (const r of rows) {
  if (!byYear[r.year]) byYear[r.year] = { rows: 0, subtotal: 0 }
  byYear[r.year].rows++
  byYear[r.year].subtotal += r.subtotal
}
console.log(`✅ 解析成功：${rows.length.toLocaleString()} 筆（${rows[0].date} ~ ${rows[rows.length - 1].date}）`)
for (const y of Object.keys(byYear).sort()) {
  console.log(`   ${y}：${byYear[y].rows.toLocaleString()} 筆，小計 ${Math.round(byYear[y].subtotal).toLocaleString()}`)
}

if (dryRun) { console.log('🔍 --dry-run：僅驗證解析，未寫入資料庫'); process.exit(0) }

// ── 寫入（與前端 importRowsToDb 相同的順序：登記批次→插新批次→資料庫驗證並原子切換→刪舊）──
// 資料庫的 sales_batches 登記每個批次是寫入中／生效／作廢，儀表板只讀生效批次；
// 所以就算最後刪舊資料沒刪完，也不會被重複計算。
const supabase = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
const batch = Date.now()
const CHUNK = 2000

const toDb = (r) => ({
  _key: r._key, date: r.date, year_month: r.yearMonth, year: r.year, month: r.month,
  channel: r.channel ?? '', channel_type: r.channelType ?? '', brand: r.brand ?? '',
  agent_type: r.agentType ?? '', product: r.product ?? '', order_id: r.orderId ?? '',
  customer: r.customer ?? '', quantity: r.quantity ?? 0, subtotal: r.subtotal ?? 0,
  total: r.total ?? 0, discount_rate: r.discountRate ?? 0,
  source_file: sourceFile, import_batch: batch,
})

{
  const { error } = await supabase.rpc('sales_batch_begin', { p_file: sourceFile, p_batch: batch })
  if (error) { console.error(`❌ 無法開始匯入（登記批次失敗）：${error.message}`); process.exit(1) }
}

// 放棄本批次：資料庫確認它是從「寫入中」被作廢，才刪它的資料列（已生效的批次絕不刪）。
// 單一 DELETE 刪上萬列會逾時，一律分段刪；沒刪完也不會被讀到。
async function rollback() {
  try {
    const { data: aborted, error } = await supabase.rpc('sales_batch_abort', { p_file: sourceFile, p_batch: batch })
    if (error) throw new Error(error.message)
    if (aborted !== true) { console.error(`⚠️ 批次 ${batch} 不是寫入中的狀態，沒有刪除它的資料。`); return }
    await deleteSalesChunked(supabase, sourceFile, { eqBatch: batch })
    await supabase.rpc('sales_batches_prune')
  } catch (e) { console.error(`⚠️ 還原本批次沒有完成：${e.message}。批次 ${batch} 的資料不會被儀表板採用，可到「工具 → 資料庫管理」清理。`) }
}

console.log(`⬆️  寫入資料庫（批次 ${batch}）…`)
let inserted = 0
for (let i = 0; i < rows.length; i += CHUNK) {
  const chunk = rows.slice(i, i + CHUNK).map(toDb)
  const { error } = await supabase.from('sales_data').insert(chunk)
  if (error) {
    console.error(`❌ 寫入失敗（第 ${i + 1} 筆起）：${error.message}，還原本批次…`)
    await rollback()
    process.exit(1)
  }
  inserted += chunk.length
  process.stdout.write(`\r   已寫入 ${inserted.toLocaleString()} / ${rows.length.toLocaleString()}`)
}
console.log()

// 驗證筆數並生效：資料庫點實際筆數，等於送出筆數才在同一個交易內作廢舊批次、生效新批次
{
  const { error: commitErr } = await supabase.rpc('sales_batch_commit', {
    p_file: sourceFile, p_batch: batch, p_expected_rows: rows.length, p_replace_all: replaceAll,
  })
  if (commitErr) {
    // 可能是驗證沒過，也可能其實成功了只是回應沒收到：先查這個批次實際的狀態
    const { data: reg, error: regErr } = await supabase.from('sales_batches').select('status')
      .eq('source_file', sourceFile).eq('import_batch', batch).maybeSingle()
    if (regErr) {
      console.error(`❌ 無法確認匯入結果（${commitErr.message}）。請先到儀表板確認資料是否已更新，不要立刻重跑。`)
      process.exit(1)
    }
    if (reg?.status !== 'active') {
      console.error(`❌ 驗證失敗：${commitErr.message}，還原本批次…`)
      await rollback()
      process.exit(1)
    }
  }
}
console.log(`✅ 驗證通過，新批次已生效：${rows.length.toLocaleString()} 筆`)

// 刪除舊資料（新批次已生效；這裡沒刪完只是多佔空間，儀表板不會讀到）。
// 只指名刪「登記為可刪」的批次，不用「除了本批以外全部刪」——別台電腦或瀏覽器可能同時在匯入。
//   一般模式：這個檔案已作廢的批次。
//   --replace-all：先請資料庫對帳（把沒登記過的舊資料登記進來），再刪所有檔案已作廢與來路不明的批次。
try {
  if (replaceAll) {
    await supabase.rpc('sales_batches_reconcile')
    await deleteBatchRowsByStatus(supabase, { statuses: ['retired', 'orphan'] })
  } else {
    await deleteBatchRowsByStatus(supabase, { sourceFile, statuses: ['retired'] })
  }
  await supabase.rpc('sales_batches_prune')
  console.log(replaceAll ? '🧹 已清除本批次以外的所有舊資料（--replace-all）' : `🧹 已清除「${sourceFile}」的舊批次資料`)
} catch (error) {
  console.error(`⚠️ 舊資料沒有清完：${error.message}。新批次已生效、儀表板數字正確；殘留的舊資料可到「工具 → 資料庫管理」清理。`)
}

const { count: finalCount } = await supabase
  .from('sales_data').select('*', { count: 'exact', head: true })
console.log(`🎉 完成。sales_data 目前共 ${finalCount?.toLocaleString() ?? '?'} 筆。`)
console.log('   （使用者下次開啟儀表板時會自動偵測資料變動並更新）')

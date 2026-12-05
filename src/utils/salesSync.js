/**
 * salesSync.js — 銷售資料「雲端檔案 → 資料庫」自動同步的判斷。
 *
 * 儀表板讀不到資料庫時會改讀雲端檔案（Storage）顯示。讀完之後要不要把檔案內容寫回資料庫：
 * 只有「連得上資料庫、而且確定裡面一筆都沒有」才寫（首次建置／資料庫被清空後的自動還原）。
 * 資料庫有資料但這次讀取失敗（逾時、忙碌）或根本連不上時，一律不寫——
 * 否則每次讀取失敗都會把所有檔案整批重匯一次：資料庫越忙越容易失敗、越失敗越重匯，
 * 匯到一半關掉分頁就會留下殘缺或重複的批次（2026-11-12 與 2026-12-05 的重複資料就是這樣來的）。
 *
 * @param manifest normalizeManifest() 整理過的生效批次清單；連不上資料庫或清單格式不對時為 null
 */
export function shouldSyncStorageToDb(manifest) {
  if (!manifest || !Array.isArray(manifest.batches)) return false
  // 四個條件都成立才算「確定是空的」：沒有生效批次、資料表沒有任何列、
  // 沒有正在寫入的批次（別的裝置可能正在匯入）、沒有尚未被採用的批次
  return manifest.batches.length === 0
    && manifest.tableHasRows === false
    && !Number(manifest.pending)
    && !Number(manifest.orphan)
}

/**
 * salesCache.js — IndexedDB 本地快取
 * 首次載入後把銷售資料存在瀏覽器（每個生效批次各存一份，鍵名見 utils/salesBatches.js），
 * 之後開頁先秒開快取，再向資料庫要生效批次清單，只重抓有變的批次。
 * 所有操作失敗都靜默降級（例如無痕模式），不影響主流程。
 */
const DB_NAME = 'sales-dashboard-cache'
const STORE   = 'kv'

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export async function cacheGet(key) {
  try {
    const db = await openDb()
    return await new Promise((resolve, reject) => {
      const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(key)
      rq.onsuccess = () => resolve(rq.result ?? null)
      rq.onerror = () => reject(rq.error)
    })
  } catch { return null }
}

export async function cacheSet(key, value) {
  try {
    const db = await openDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).put(value, key)
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
  } catch { /* 靜默失敗 */ }
}

/** 目前快取裡所有的鍵（讀不到時回空陣列） */
export async function cacheKeys() {
  try {
    const db = await openDb()
    return await new Promise((resolve, reject) => {
      const rq = db.transaction(STORE, 'readonly').objectStore(STORE).getAllKeys()
      rq.onsuccess = () => resolve(rq.result || [])
      rq.onerror = () => reject(rq.error)
    })
  } catch { return [] }
}

export async function cacheDel(key) {
  try {
    const db = await openDb()
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      tx.objectStore(STORE).delete(key)
      tx.oncomplete = resolve
      tx.onerror = () => reject(tx.error)
    })
  } catch { /* 靜默失敗 */ }
}

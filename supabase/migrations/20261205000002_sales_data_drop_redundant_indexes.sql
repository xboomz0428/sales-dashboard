-- sales_data：移除沒有在用與重複的索引（已於 2026-12-05 套用到正式庫）
-- 每寫入一列要同時維護表上所有索引；在最小規格的資料庫上，大量匯入時這是主要的寫入成本。
--   idx_sales_data_key          (_key)                       建立以來只被使用 3 次，程式與資料庫函式都沒有用 _key 當篩選條件
--   idx_sales_data_source       (source_file)                idx_sales_files_cover 的前綴，功能重複
--   idx_sales_data_source_batch (source_file, import_batch)  idx_sales_files_cover 的前綴，功能重複
-- 保留：sales_data_pkey (id)、idx_sales_data_date (date)、idx_sales_data_year (year)、
--       idx_sales_files_cover (source_file, import_batch, date, subtotal)
-- 需要還原時：
--   create index idx_sales_data_key          on public.sales_data using btree (_key);
--   create index idx_sales_data_source       on public.sales_data using btree (source_file);
--   create index idx_sales_data_source_batch on public.sales_data using btree (source_file, import_batch);
-- 同一次維護另外執行了 vacuum (full, analyze) public.sales_data 回收刪除資料後留下的空間（不屬於 migration，僅記錄）。

drop index if exists public.idx_sales_data_key;
drop index if exists public.idx_sales_data_source;
drop index if exists public.idx_sales_data_source_batch;

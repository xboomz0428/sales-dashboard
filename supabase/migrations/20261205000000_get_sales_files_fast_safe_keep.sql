-- get_sales_files：資料庫管理頁用的「依檔案彙總」函式
-- 1) 效能：原本對整張表做 count(distinct 批次)，需要排序且溢出到暫存檔（26 萬列約 6 秒，
--    與儀表板載入同時跑會逾時）。改成先依（檔案, 批次）彙總再合併，可走 idx_sales_files_cover 的 index-only scan。
-- 2) 安全：清理重複時要保留哪一批，改為「筆數最多的批次」（同筆數取最新）。
--    原本保留「最新批次」，但匯入中斷留下的最新批次可能是殘缺的，照舊規則清理會刪掉完整的那批。
--    latest_batch 欄位為了相容已上線的前端仍保留，值與 keep_batch 相同。
-- 3) 新增 batch_detail：各批次的筆數／日期範圍／金額，讓清理前看得到要刪什麼。

drop function if exists public.get_sales_files();

create function public.get_sales_files()
returns table (
  source_file text, rows bigint, batches bigint, latest_batch bigint,
  min_date text, max_date text, subtotal numeric,
  keep_batch bigint, keep_rows bigint, batch_detail jsonb
)
language sql
stable
set search_path to 'public'
as $function$
  with b as (
    select s.source_file as sf, coalesce(s.import_batch, 0) as batch,
           count(*) as n, min(s.date) as d1, max(s.date) as d2, sum(s.subtotal) as sub
    from sales_data s
    group by s.source_file, coalesce(s.import_batch, 0)
  )
  select
    coalesce(b.sf, '(未標記檔案)'),
    sum(b.n)::bigint,
    count(*)::bigint,
    (array_agg(b.batch order by b.n desc, b.batch desc))[1],
    min(b.d1),
    max(b.d2),
    round(sum(b.sub)),
    (array_agg(b.batch order by b.n desc, b.batch desc))[1],
    max(b.n)::bigint,
    jsonb_agg(jsonb_build_object(
      'batch', b.batch, 'rows', b.n, 'min_date', b.d1, 'max_date', b.d2, 'subtotal', round(b.sub)
    ) order by b.batch)
  from b
  group by b.sf
  order by min(b.d1)
$function$;

revoke execute on function public.get_sales_files() from public;
revoke execute on function public.get_sales_files() from anon;
grant execute on function public.get_sales_files() to authenticated;
grant execute on function public.get_sales_files() to service_role;

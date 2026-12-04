-- get_sales_files：修正「未標記批次（import_batch 為 null）」參與保留批次選擇的問題
-- 前一版把 null 批次當成 0 一起比筆數；若某檔案未標記批次的列最多，keep_batch 會是 0，
-- 前端拿 0 去清理時條件變成「刪掉 null 與所有不等於 0 的批次」＝整個檔案被刪光。
-- 本版：
--   keep_batch   只從實際存在的批次裡選（筆數最多、同筆數取最新）；
--                若未標記批次的列比它還多，無法判斷哪邊才完整 → 回 null（前端拒絕自動清理）。
--   latest_batch 相容已上線的舊前端：永遠回實際存在的批次（完全沒有才回 0），不會是 null。
--   batch_detail 未標記批次以 batch = 0 表示。

create or replace function public.get_sales_files()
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
    select s.source_file as sf, s.import_batch as batch,
           count(*) as n, min(s.date) as d1, max(s.date) as d2, sum(s.subtotal) as sub
    from sales_data s
    group by s.source_file, s.import_batch
  ),
  f as (
    select
      b.sf,
      sum(b.n)::bigint as total_rows,
      count(*)::bigint as batch_count,
      (array_agg(b.batch order by b.n desc, b.batch desc) filter (where b.batch is not null))[1] as best,
      max(b.n) filter (where b.batch is not null) as best_rows,
      coalesce(max(b.n) filter (where b.batch is null), 0) as null_rows,
      min(b.d1) as d1, max(b.d2) as d2, round(sum(b.sub)) as sub,
      jsonb_agg(jsonb_build_object(
        'batch', coalesce(b.batch, 0), 'rows', b.n, 'min_date', b.d1, 'max_date', b.d2, 'subtotal', round(b.sub)
      ) order by b.batch nulls first) as detail
    from b
    group by b.sf
  )
  select
    coalesce(f.sf, '(未標記檔案)'),
    f.total_rows,
    f.batch_count,
    coalesce(f.best, 0),
    f.d1,
    f.d2,
    f.sub,
    case when f.best is not null and f.null_rows <= f.best_rows then f.best end,
    case when f.best is not null and f.null_rows <= f.best_rows then f.best_rows::bigint end,
    f.detail
  from f
  order by f.d1
$function$;

revoke execute on function public.get_sales_files() from public;
revoke execute on function public.get_sales_files() from anon;
grant execute on function public.get_sales_files() to authenticated;
grant execute on function public.get_sales_files() to service_role;

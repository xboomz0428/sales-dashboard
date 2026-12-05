-- sales_batches：對帳規則與清單訊號的修正（接續 20261205000003）
--
-- 1. 對帳新增一條規則：生效批次的資料列「變少了」，而且同一個檔案有一個在它之後才寫入的來路不明批次
--    → 這是舊版匯入流程的特徵（寫完新批次、驗證通過後才開始刪舊批次，刪到一半逾時）。
--    舊批次作廢、改採用新批次。原本的做法是把舊批次的登記筆數改成剩下的筆數，等於默默採用殘缺的資料。
--    沒有較新的批次可換時才更新登記筆數（資料確實被刪了，沒有別的可顯示）。
-- 2. 清單的 needs_reconcile：生效批次的「第一筆或最後一筆」不見就視為需要對帳
--    （舊版流程從小 id 開始刪，第一筆在刪除一開始就會消失；原本只看最後一筆，要等整批刪光才發現）。
-- 3. 未登入者（anon）對 sales_batches 的資料表權限收回（原本只靠資料列權限擋，讀到 0 列）。

revoke all on public.sales_batches from anon;
-- 登入者只需要讀寫資料列；清空整張表、建立外鍵與觸發程序的權限不需要
revoke truncate, references, trigger on public.sales_batches from authenticated;

create or replace function public.sales_batches_reconcile()
returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_actual jsonb;
  r record; f record; best record;
  n_quiet integer; n_newer integer;
  v_retired jsonb := '[]'; v_promoted jsonb := '[]'; v_orphaned jsonb := '[]'; v_refreshed jsonb := '[]';
  v_waiting integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('public.sales_batches'));

  -- 資料表實況：每個（檔名, 批次）的筆數、id 範圍、最後寫入時間（整張表只掃這一次）
  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into v_actual
    from (select source_file, import_batch, count(*)::integer as n, min(id) as lo, max(id) as hi, max(created_at) as newest
            from sales_data
           where source_file is not null and import_batch is not null
           group by source_file, import_batch) t;

  -- 1. 資料表有、登記表沒有的批次 → 登記為來路不明；來路不明批次的筆數更新為實況
  for r in
    select a.source_file as sf, a.import_batch as batch, a.n, a.lo, a.hi,
           b.status, b.row_count, b.min_id, b.max_id
      from jsonb_to_recordset(v_actual) as a(source_file text, import_batch bigint, n integer, lo bigint, hi bigint, newest timestamptz)
      left join sales_batches b on b.source_file = a.source_file and b.import_batch = a.import_batch
  loop
    if r.status is null then
      insert into sales_batches (source_file, import_batch, status, row_count, min_id, max_id)
      values (r.sf, r.batch, 'orphan', r.n, r.lo, r.hi);
      v_orphaned := v_orphaned || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'rows', r.n);
    elsif r.status = 'orphan'
          and (r.row_count is distinct from r.n or r.min_id is distinct from r.lo or r.max_id is distinct from r.hi) then
      update sales_batches set row_count = r.n, min_id = r.lo, max_id = r.hi
       where source_file = r.sf and import_batch = r.batch;
    end if;
  end loop;

  -- 2. 生效批次
  for r in
    select b.source_file as sf, b.import_batch as batch, b.row_count, b.min_id, b.max_id, a.n, a.lo, a.hi
      from sales_batches b
      left join jsonb_to_recordset(v_actual) as a(source_file text, import_batch bigint, n integer, lo bigint, hi bigint, newest timestamptz)
        on a.source_file = b.source_file and a.import_batch = b.import_batch
     where b.status = 'active'
  loop
    if r.n is null then
      -- 已經沒有任何資料列
      update sales_batches set status = 'retired', retired_at = now()
       where source_file = r.sf and import_batch = r.batch;
      v_retired := v_retired || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'reason', 'no rows');
    elsif r.row_count is not null and r.n < r.row_count then
      -- 資料列變少了：同檔案有沒有在它之後才寫入的來路不明批次（id 全部大於它登記的最大 id）
      select count(*) filter (where a.newest < now() - interval '1 minute'), count(*)
        into n_quiet, n_newer
        from sales_batches o
        join jsonb_to_recordset(v_actual) as a(source_file text, import_batch bigint, n integer, lo bigint, hi bigint, newest timestamptz)
          on a.source_file = o.source_file and a.import_batch = o.import_batch
       where o.source_file = r.sf and o.status = 'orphan' and a.lo > r.max_id;
      if n_quiet > 0 then
        update sales_batches set status = 'retired', retired_at = now()
         where source_file = r.sf and import_batch = r.batch;
        v_retired := v_retired || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'reason', 'replaced');
      elsif n_newer > 0 then
        v_waiting := v_waiting + 1;   -- 較新的批次還在寫入，先不動，下次再判斷
      else
        update sales_batches set row_count = r.n, min_id = r.lo, max_id = r.hi
         where source_file = r.sf and import_batch = r.batch;
        v_refreshed := v_refreshed || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'rows', r.n);
      end if;
    elsif r.row_count is distinct from r.n or r.min_id is distinct from r.lo or r.max_id is distinct from r.hi then
      update sales_batches set row_count = r.n, min_id = r.lo, max_id = r.hi
       where source_file = r.sf and import_batch = r.batch;
      v_refreshed := v_refreshed || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'rows', r.n);
    end if;
  end loop;

  -- 3. 沒有生效批次的檔案：把來路不明且有資料的批次中筆數最多者（同筆數取最新）轉為生效，
  --    條件是它最後一筆寫入已經超過 1 分鐘（避免採用還在寫入中的批次）。作廢的批次永遠不會被轉回生效。
  for f in
    select distinct b.source_file as sf from sales_batches b
     where b.status = 'orphan' and coalesce(b.row_count, 0) > 0
       and not exists (select 1 from sales_batches x where x.source_file = b.source_file and x.status = 'active')
  loop
    select b.import_batch, b.row_count, a.newest
      into best
      from sales_batches b
      join jsonb_to_recordset(v_actual) as a(source_file text, import_batch bigint, n integer, lo bigint, hi bigint, newest timestamptz)
        on a.source_file = b.source_file and a.import_batch = b.import_batch
     where b.source_file = f.sf and b.status = 'orphan' and coalesce(b.row_count, 0) > 0
     order by b.row_count desc, b.import_batch desc
     limit 1;
    if best.newest is not null and best.newest < now() - interval '1 minute' then
      update sales_batches set status = 'active', activated_at = now()
       where source_file = f.sf and import_batch = best.import_batch;
      v_promoted := v_promoted || jsonb_build_object('source_file', f.sf, 'import_batch', best.import_batch, 'rows', best.row_count);
    else
      v_waiting := v_waiting + 1;
    end if;
  end loop;

  -- 4. 已作廢／來路不明且沒有任何列的登記 → 移除
  delete from sales_batches b
   where b.status in ('retired', 'orphan')
     and not exists (select 1 from sales_data s
                      where s.source_file = b.source_file and s.import_batch = b.import_batch);

  return json_build_object('retired', v_retired, 'promoted', v_promoted, 'orphaned', v_orphaned,
                           'refreshed', v_refreshed, 'waiting', v_waiting);
end
$function$;

create or replace function public.get_sales_manifest()
returns json
language sql
stable
set search_path to 'public'
as $function$
  select json_build_object(
    'batches', coalesce((
      select json_agg(json_build_object(
               'source_file', b.source_file, 'import_batch', b.import_batch,
               'row_count', b.row_count, 'min_id', b.min_id, 'max_id', b.max_id)
             order by b.source_file)
        from sales_batches b where b.status = 'active'), '[]'::json),
    'pending', (select count(*) from sales_batches where status = 'pending'),
    'retired', (select count(*) from sales_batches where status = 'retired'),
    'orphan',  (select count(*) from sales_batches where status = 'orphan'),
    'table_has_rows', exists (select 1 from sales_data),
    'needs_reconcile', (
      exists (select 1 from sales_batches b
               where b.status = 'active'
                 and (not exists (select 1 from sales_data s
                                   where s.id = b.max_id and s.source_file = b.source_file and s.import_batch = b.import_batch)
                   or not exists (select 1 from sales_data s
                                   where s.id = b.min_id and s.source_file = b.source_file and s.import_batch = b.import_batch)))
      or exists (select 1
                   from (select s.source_file, s.import_batch from sales_data s order by s.id desc limit 1) t
                  where t.source_file is not null and t.import_batch is not null
                    and not exists (select 1 from sales_batches b
                                     where b.source_file = t.source_file and b.import_batch = t.import_batch))
      or exists (select 1 from sales_batches b
                  where b.status = 'orphan' and coalesce(b.row_count, 0) > 0
                    and not exists (select 1 from sales_batches x
                                     where x.source_file = b.source_file and x.status = 'active'))
    )
  )
$function$;

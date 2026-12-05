-- sales_data：由資料庫強制執行批次登記的規則（接續 20261205000003、000005）
--
-- 前兩版讓「不登記批次的舊版程式」照樣能寫入，再靠對帳函式去猜它寫了什麼、要不要採用。
-- 那套猜測在邊界情況會出錯（採用到殘缺的批次、把舊的殘留資料當成有效資料加回來、清理時刪掉剛寫入的資料）。
-- 這一版改成不猜：不照規則來的寫入與刪除，資料庫直接拒絕。
--
--   寫入 sales_data：該（檔名, 批次）必須已登記為「寫入中」（先呼叫 sales_batch_begin）。
--   刪除 sales_data：不能刪到「生效」或「寫入中」批次的資料列（先作廢才能刪：sales_batch_commit 換批、
--                    sales_batch_abort 放棄、sales_file_retire 整檔刪除）。
--   修改 sales_data 的檔名／批次欄位、清空整張表：不允許。
--
-- 效果：舊版頁面（沒重新整理的分頁）與舊版匯入腳本的匯入、刪除會收到錯誤訊息、資料不變，
--       重新整理頁面／更新腳本後即可正常使用。登記表與資料表因此不會再各走各的，
--       對帳函式不再需要「採用來路不明的批次」的規則。
--
-- 例外：以資料庫擁有者身分直接下 SQL（維護用）不受限制。
-- 需要暫時停用（例如前端退回舊版）：
--   alter table public.sales_data disable trigger sales_data_batch_guard_ins;
--   alter table public.sales_data disable trigger sales_data_batch_guard_del;
--   alter table public.sales_data disable trigger sales_data_batch_guard_upd;
--   alter table public.sales_data disable trigger sales_data_batch_guard_trunc;

-- ── 1. 啟用前的一致性檢查（只檢查，不改任何資料）──────────────────────────────
-- 登記表建立之後、規則啟用之前，舊版前端仍可能匯入過（不會登記）。
-- 登記表必須與資料表現況完全一致才啟用規則：資料表裡每個（檔名, 批次）都登記為生效且筆數相符，
-- 登記表沒有其他狀態的批次。不一致就中止，先用 sales_batches_reconcile() 或人工處理。
do $$
begin
  if exists (select 1 from public.sales_data where source_file is null or import_batch is null) then
    raise exception 'sales_data 有未標記檔名或批次的列，請先清理再套用本 migration';
  end if;
  if exists (select 1 from public.sales_batches where status <> 'active') then
    raise exception '登記表有不是生效狀態的批次（匯入進行中或有殘留），請先處理再套用本 migration';
  end if;
  if exists (
    select 1
      from (select source_file, import_batch, count(*)::integer as n from public.sales_data group by source_file, import_batch) a
      full join public.sales_batches b on b.source_file = a.source_file and b.import_batch = a.import_batch
     where a.source_file is null or b.source_file is null or b.row_count is distinct from a.n
  ) then
    raise exception '登記表與 sales_data 現況不一致，請先對帳再套用本 migration';
  end if;
end $$;

-- ── 2. 寫入／刪除／修改的把關 ────────────────────────────────────────────────

create or replace function public.sales_data_guard_insert()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if current_user in ('postgres', 'supabase_admin') then
    return null;
  end if;
  if exists (
    select 1 from (select distinct source_file, import_batch from new_rows) x
     where not exists (select 1 from sales_batches b
                        where b.source_file = x.source_file and b.import_batch = x.import_batch
                          and b.status = 'pending')
  ) then
    raise exception '這次寫入的批次沒有在資料庫登記為「寫入中」，資料沒有寫入。可能原因：頁面或匯入腳本是舊版（請重新整理頁面、或更新腳本後再匯入），或這次匯入已被取消。'
      using errcode = '23514';
  end if;
  return null;
end
$function$;

create or replace function public.sales_data_guard_delete()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if current_user in ('postgres', 'supabase_admin') then
    return null;
  end if;
  if exists (
    select 1 from (select distinct source_file, import_batch from old_rows) x
      join sales_batches b on b.source_file = x.source_file and b.import_batch = x.import_batch
     where b.status in ('active', 'pending')
  ) then
    raise exception '不能直接刪除生效中或寫入中的銷售資料，資料沒有變動。若頁面或匯入腳本是舊版，請重新整理頁面、或更新腳本後再操作。'
      using errcode = '23514';
  end if;
  return null;
end
$function$;

create or replace function public.sales_data_guard_block()
returns trigger
language plpgsql
set search_path to 'public'
as $function$
begin
  if current_user in ('postgres', 'supabase_admin') then
    return null;
  end if;
  raise exception '不允許對銷售資料執行這個操作（修改檔名／批次欄位，或清空整張表）。' using errcode = '23514';
end
$function$;

drop trigger if exists sales_data_batch_guard_ins on public.sales_data;
create trigger sales_data_batch_guard_ins
  after insert on public.sales_data
  referencing new table as new_rows
  for each statement execute function public.sales_data_guard_insert();

drop trigger if exists sales_data_batch_guard_del on public.sales_data;
create trigger sales_data_batch_guard_del
  after delete on public.sales_data
  referencing old table as old_rows
  for each statement execute function public.sales_data_guard_delete();

drop trigger if exists sales_data_batch_guard_upd on public.sales_data;
create trigger sales_data_batch_guard_upd
  before update of source_file, import_batch on public.sales_data
  for each statement execute function public.sales_data_guard_block();

drop trigger if exists sales_data_batch_guard_trunc on public.sales_data;
create trigger sales_data_batch_guard_trunc
  before truncate on public.sales_data
  for each statement execute function public.sales_data_guard_block();

-- ── 3. 對帳函式簡化 ──────────────────────────────────────────────────────────
-- 有了上面的把關，登記表與資料表只會在「以資料庫擁有者身分直接改資料」時才對不上。對帳只做三件事：
--   ・資料表有、登記表沒有的批次 → 登記為「來路不明」（不採用、不會自動轉為生效；可在資料庫管理頁清掉）
--   ・生效批次已經沒有資料列 → 作廢；筆數或 id 範圍與實況不同 → 更新為實況
--   ・已作廢／來路不明且沒有任何列的登記 → 移除
create or replace function public.sales_batches_reconcile()
returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_actual jsonb;
  r record;
  v_retired jsonb := '[]'; v_orphaned jsonb := '[]'; v_refreshed jsonb := '[]';
begin
  perform pg_advisory_xact_lock(hashtext('public.sales_batches'));

  select coalesce(jsonb_agg(to_jsonb(t)), '[]'::jsonb) into v_actual
    from (select source_file, import_batch, count(*)::integer as n, min(id) as lo, max(id) as hi
            from sales_data
           where source_file is not null and import_batch is not null
           group by source_file, import_batch) t;

  for r in
    select a.source_file as sf, a.import_batch as batch, a.n, a.lo, a.hi,
           b.status, b.row_count, b.min_id, b.max_id
      from jsonb_to_recordset(v_actual) as a(source_file text, import_batch bigint, n integer, lo bigint, hi bigint)
      left join sales_batches b on b.source_file = a.source_file and b.import_batch = a.import_batch
  loop
    if r.status is null then
      insert into sales_batches (source_file, import_batch, status, row_count, min_id, max_id)
      values (r.sf, r.batch, 'orphan', r.n, r.lo, r.hi);
      v_orphaned := v_orphaned || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'rows', r.n);
    elsif r.status in ('active', 'orphan')
          and (r.row_count is distinct from r.n or r.min_id is distinct from r.lo or r.max_id is distinct from r.hi) then
      update sales_batches set row_count = r.n, min_id = r.lo, max_id = r.hi
       where source_file = r.sf and import_batch = r.batch;
      if r.status = 'active' then
        v_refreshed := v_refreshed || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'rows', r.n);
      end if;
    end if;
  end loop;

  for r in
    select b.source_file as sf, b.import_batch as batch
      from sales_batches b
     where b.status = 'active'
       and not exists (select 1 from jsonb_to_recordset(v_actual) as a(source_file text, import_batch bigint)
                        where a.source_file = b.source_file and a.import_batch = b.import_batch)
  loop
    update sales_batches set status = 'retired', retired_at = now()
     where source_file = r.sf and import_batch = r.batch;
    v_retired := v_retired || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch);
  end loop;

  delete from sales_batches b
   where b.status in ('retired', 'orphan')
     and not exists (select 1 from jsonb_to_recordset(v_actual) as a(source_file text, import_batch bigint)
                      where a.source_file = b.source_file and a.import_batch = b.import_batch);

  return json_build_object('retired', v_retired, 'orphaned', v_orphaned, 'refreshed', v_refreshed);
end
$function$;

-- 清單：needs_reconcile 只剩兩個訊號（都只會在直接改資料之後出現）
--   ・某個生效批次的第一筆或最後一筆已經不在資料表裡
--   ・資料表最新的一筆屬於沒登記過的批次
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
    )
  )
$function$;

revoke execute on function public.sales_data_guard_insert() from public, anon;
revoke execute on function public.sales_data_guard_delete() from public, anon;
revoke execute on function public.sales_data_guard_block() from public, anon;

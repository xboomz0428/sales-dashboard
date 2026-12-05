-- sales_batches：銷售資料的「批次登記表」＋原子切換
--
-- 問題：匯入是「寫入新批次 → 驗證 → 刪除舊批次」。刪除那一步若逾時，新舊兩批並存，
--       而讀取不分批次，儀表板金額就變成兩倍（2026-11-12、2026-12-05 都發生過）。
-- 做法：每個 (source_file, import_batch) 在這張表登記狀態：
--         pending  寫入中（尚未驗證，讀取不採用）
--         active   生效（每個檔案至多一個；儀表板只讀生效批次）
--         retired  作廢（等待刪除；讀取不採用；不會再被採用）
--         orphan   來路不明（不是經由登記流程寫入的批次；讀取不採用，也不自動刪除，
--                  只有在該檔案沒有任何生效批次時才可能被對帳程序轉為生效）
--       匯入驗證通過後，由 sales_batch_commit() 在同一個交易內把舊批次設為作廢、新批次設為生效。
--       之後舊批次的資料列刪得慢、刪到一半失敗，都不會再被讀到。
--       舊版前端或舊版匯入腳本不會登記批次；sales_batches_reconcile() 依資料表實況把登記表對回來。
-- 本檔只新增物件，不改動 sales_data 與既有函式；舊版前端照常運作。

create table if not exists public.sales_batches (
  source_file  text        not null,
  import_batch bigint      not null,
  status       text        not null check (status in ('pending', 'active', 'retired', 'orphan')),
  row_count    integer,                          -- 資料庫實際點到的筆數
  min_id       bigint,                           -- 該批次在 sales_data 的 id 範圍（讀取時用來切片）
  max_id       bigint,
  created_at   timestamptz not null default now(),
  activated_at timestamptz,
  retired_at   timestamptz,
  primary key (source_file, import_batch)
);

-- 每個檔案至多一個生效批次
create unique index if not exists sales_batches_one_active
  on public.sales_batches (source_file) where status = 'active';

alter table public.sales_batches enable row level security;

drop policy if exists "auth read sales_batches" on public.sales_batches;
create policy "auth read sales_batches"
  on public.sales_batches for select to authenticated using (true);

drop policy if exists "manager+ insert sales_batches" on public.sales_batches;
create policy "manager+ insert sales_batches"
  on public.sales_batches for insert to authenticated
  with check (get_my_role() = any (array['admin', 'manager']));

drop policy if exists "manager+ update sales_batches" on public.sales_batches;
create policy "manager+ update sales_batches"
  on public.sales_batches for update to authenticated
  using (get_my_role() = any (array['admin', 'manager']))
  with check (get_my_role() = any (array['admin', 'manager']));

drop policy if exists "manager+ delete sales_batches" on public.sales_batches;
create policy "manager+ delete sales_batches"
  on public.sales_batches for delete to authenticated
  using (get_my_role() = any (array['admin', 'manager']));

grant select, insert, update, delete on public.sales_batches to authenticated, service_role;

-- ── 回填：把目前 sales_data 裡的批次登記為生效 ────────────────────────────────
-- 只在「每個檔案恰好一個批次、沒有未標記的列」時自動回填；否則中止，交由人工先清理重複。
do $$
begin
  if exists (select 1 from public.sales_batches) then
    return;   -- 已回填過
  end if;
  if exists (select 1 from public.sales_data where source_file is null or import_batch is null) then
    raise exception 'sales_data 有未標記檔名或批次的列，請先清理再套用本 migration';
  end if;
  if exists (select 1 from public.sales_data group by source_file having count(distinct import_batch) > 1) then
    raise exception 'sales_data 有檔案存在多個批次，請先清理重複再套用本 migration';
  end if;
  insert into public.sales_batches (source_file, import_batch, status, row_count, min_id, max_id, activated_at)
  select source_file, import_batch, 'active', count(*)::integer, min(id), max(id), now()
  from public.sales_data
  group by source_file, import_batch;
end $$;

-- ── 共用：權限檢查與互斥鎖 ───────────────────────────────────────────────────

-- 會改動登記狀態的函式一律先檢查身分。資料列權限（RLS）擋下的 UPDATE 只會「影響 0 列」而不報錯，
-- 不明確檢查的話，沒有權限的人呼叫會得到看似成功的結果。
create or replace function public.sales_batches_assert_writer()
returns void
language plpgsql
stable
set search_path to 'public'
as $function$
begin
  if current_user in ('service_role', 'postgres', 'supabase_admin') then
    return;   -- 後端腳本、排程工作
  end if;
  if coalesce(get_my_role(), '') in ('admin', 'manager') then
    return;
  end if;
  raise exception '沒有修改銷售資料的權限' using errcode = '42501';
end
$function$;

-- 登記表的狀態變更一次只讓一個交易進行（避免兩個匯入同時切換時互相看不到對方）
create or replace function public.sales_batches_lock()
returns void
language sql
set search_path to 'public'
as $function$
  select pg_advisory_xact_lock(hashtext('public.sales_batches'))
$function$;

-- ── 匯入流程 ─────────────────────────────────────────────────────────────────

-- 開始匯入：登記為寫入中
create or replace function public.sales_batch_begin(p_file text, p_batch bigint)
returns void
language plpgsql
set search_path to 'public'
as $function$
begin
  perform sales_batches_assert_writer();
  if coalesce(p_file, '') = '' or p_batch is null or p_batch <= 0 then
    raise exception '檔名與批次編號不可為空';
  end if;
  insert into sales_batches (source_file, import_batch, status) values (p_file, p_batch, 'pending');
end
$function$;

-- 驗證並生效：實際筆數必須等於送出的筆數；通過後在同一交易內作廢舊批次、生效新批次。
-- p_replace_all = true 時，其他檔案的生效批次也一併作廢（ERP 全量取代用）。
-- 同一批次重複呼叫（例如回應遺失後重試）不會出錯，直接回報已生效。
create or replace function public.sales_batch_commit(
  p_file text, p_batch bigint, p_expected_rows integer, p_replace_all boolean default false)
returns json
language plpgsql
set search_path to 'public'
as $function$
declare
  st text; n bigint; lo bigint; hi bigint; retired json; c integer;
begin
  perform sales_batches_assert_writer();
  perform sales_batches_lock();

  select status into st from sales_batches
   where source_file = p_file and import_batch = p_batch;
  if st is null then
    raise exception '批次 % 尚未登記（%）', p_batch, p_file;
  end if;
  if st = 'active' then
    return json_build_object('status', 'active', 'already', true);
  end if;
  if st <> 'pending' then
    raise exception '批次 % 的狀態是 %，不能設為生效', p_batch, st;
  end if;

  select count(*), min(id), max(id) into n, lo, hi
    from sales_data where source_file = p_file and import_batch = p_batch;
  if n = 0 or p_expected_rows is null or n <> p_expected_rows then
    raise exception '寫入筆數不符（送出 %，實得 %）', p_expected_rows, n;
  end if;

  with r as (
    update sales_batches set status = 'retired', retired_at = now()
     where status = 'active'
       and (source_file = p_file or p_replace_all)
       and not (source_file = p_file and import_batch = p_batch)
    returning source_file, import_batch, row_count
  )
  select coalesce(json_agg(json_build_object(
           'source_file', source_file, 'import_batch', import_batch, 'row_count', row_count)), '[]'::json)
    into retired from r;

  update sales_batches
     set status = 'active', row_count = n, min_id = lo, max_id = hi, activated_at = now()
   where source_file = p_file and import_batch = p_batch and status = 'pending';
  get diagnostics c = row_count;
  if c <> 1 then
    raise exception '批次 % 沒有成功設為生效', p_batch;
  end if;

  return json_build_object('status', 'active', 'already', false, 'rows', n, 'retired', retired);
end
$function$;

-- 放棄匯入：寫入中 → 作廢。回傳 true 才代表這個批次確實從「寫入中」被作廢（呼叫端據此才可刪除該批資料列）；
-- 已生效或其他狀態的批次不受影響，回 false。
create or replace function public.sales_batch_abort(p_file text, p_batch bigint)
returns boolean
language plpgsql
set search_path to 'public'
as $function$
declare c integer;
begin
  perform sales_batches_assert_writer();
  perform sales_batches_lock();
  update sales_batches set status = 'retired', retired_at = now()
   where source_file = p_file and import_batch = p_batch and status = 'pending';
  get diagnostics c = row_count;
  return c > 0;
end
$function$;

-- 整檔刪除：該檔所有批次 → 作廢（儀表板立即不再讀到；資料列隨後再刪）。回傳被作廢的批次數。
create or replace function public.sales_file_retire(p_file text)
returns integer
language plpgsql
set search_path to 'public'
as $function$
declare c integer;
begin
  perform sales_batches_assert_writer();
  perform sales_batches_lock();
  update sales_batches set status = 'retired', retired_at = now()
   where source_file = p_file and status <> 'retired';
  get diagnostics c = row_count;
  return c;
end
$function$;

-- 清掉「已作廢或來路不明、且 sales_data 裡已經沒有任何列」的登記
create or replace function public.sales_batches_prune()
returns integer
language plpgsql
set search_path to 'public'
as $function$
declare c integer;
begin
  perform sales_batches_assert_writer();
  perform sales_batches_lock();
  delete from sales_batches b
   where b.status in ('retired', 'orphan')
     and not exists (select 1 from sales_data s
                      where s.source_file = b.source_file and s.import_batch = b.import_batch);
  get diagnostics c = row_count;
  return c;
end
$function$;

-- ── 對帳：依 sales_data 的實況把登記表對回來 ─────────────────────────────────
-- 舊版前端、舊版匯入腳本不會登記批次，而且會直接刪掉原本生效批次的資料列。這支函式處理那些情況：
--   1. 生效批次已經沒有任何列 → 作廢
--   2. 生效批次的筆數／id 範圍與實況不同 → 更新為實況
--   3. 資料表裡有、登記表沒有的批次 → 登記為「來路不明」（先不採用）
--   4. 某個檔案沒有任何生效批次、但有來路不明且有資料的批次 → 取筆數最多的（同筆數取最新）轉為生效，
--      條件是該批次最後一筆寫入已經超過 1 分鐘（避免把還在寫入中的批次拿來用）
--   5. 已作廢／來路不明且沒有任何列的登記 → 移除
-- 不帶參數、只套用固定規則，任何登入者都可觸發（儀表板開啟時發現登記與實況不符就會呼叫）。
-- 以定義者權限執行：檢視者沒有修改登記表的權限，但對帳必須在任何人開啟時都能完成。
create or replace function public.sales_batches_reconcile()
returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  r record; f record; best record;
  v_retired jsonb := '[]'; v_promoted jsonb := '[]'; v_orphaned jsonb := '[]'; v_refreshed jsonb := '[]';
  v_waiting integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('public.sales_batches'));

  for r in
    select coalesce(a.source_file, b.source_file) as sf,
           coalesce(a.import_batch, b.import_batch) as batch,
           a.n, a.lo, a.hi, a.newest,
           b.status, b.row_count, b.min_id, b.max_id
      from (select source_file, import_batch, count(*)::integer as n, min(id) as lo, max(id) as hi, max(created_at) as newest
              from sales_data
             where source_file is not null and import_batch is not null
             group by source_file, import_batch) a
      full join sales_batches b
        on b.source_file = a.source_file and b.import_batch = a.import_batch
  loop
    if r.status = 'active' and r.n is null then
      update sales_batches set status = 'retired', retired_at = now()
       where source_file = r.sf and import_batch = r.batch;
      v_retired := v_retired || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch);
    elsif r.status in ('active', 'orphan') and r.n is not null
          and (r.row_count is distinct from r.n or r.min_id is distinct from r.lo or r.max_id is distinct from r.hi) then
      update sales_batches set row_count = r.n, min_id = r.lo, max_id = r.hi
       where source_file = r.sf and import_batch = r.batch;
      v_refreshed := v_refreshed || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'rows', r.n);
    elsif r.status is null and r.n is not null then
      insert into sales_batches (source_file, import_batch, status, row_count, min_id, max_id)
      values (r.sf, r.batch, 'orphan', r.n, r.lo, r.hi);
      v_orphaned := v_orphaned || jsonb_build_object('source_file', r.sf, 'import_batch', r.batch, 'rows', r.n);
    end if;
  end loop;

  for f in
    select distinct b.source_file as sf from sales_batches b
     where b.status = 'orphan' and coalesce(b.row_count, 0) > 0
       and not exists (select 1 from sales_batches x where x.source_file = b.source_file and x.status = 'active')
  loop
    select b.import_batch, b.row_count,
           (select max(s.created_at) from sales_data s
             where s.source_file = b.source_file and s.import_batch = b.import_batch) as newest
      into best
      from sales_batches b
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

  delete from sales_batches b
   where b.status in ('retired', 'orphan')
     and not exists (select 1 from sales_data s
                      where s.source_file = b.source_file and s.import_batch = b.import_batch);

  return json_build_object('retired', v_retired, 'promoted', v_promoted, 'orphaned', v_orphaned,
                           'refreshed', v_refreshed, 'waiting', v_waiting);
end
$function$;

-- ── 讀取 ─────────────────────────────────────────────────────────────────────

-- 清單：目前生效的批次（儀表板據此決定要讀什麼、哪些本機快取還能用），一次查完。
-- needs_reconcile：登記與實況可能不符（都是幾次索引查詢就能判斷的訊號），為 true 時前端會先呼叫對帳再重讀清單：
--   ・某個生效批次的最後一筆已經不在資料表裡（被舊版流程刪掉）
--   ・資料表最新的一筆屬於沒登記過的批次（舊版流程寫入的）
--   ・某個檔案沒有生效批次，但有來路不明的批次等著被採用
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
                 and not exists (select 1 from sales_data s
                                  where s.id = b.max_id and s.source_file = b.source_file and s.import_batch = b.import_batch))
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

-- 讀一個生效批次在某段 id 範圍內的資料列（陣列的陣列，欄位順序同 get_sales_compact3）。
-- 回傳 json 而非 jsonb：同樣 2 萬列，組裝時間與資料量都約為 jsonb 的四到六成。
-- 批次不是生效狀態時回空陣列——作廢、寫入中、來路不明的資料永遠不會從這裡被讀到。
create or replace function public.get_sales_batch_slice(
  p_file text, p_batch bigint, p_from_id bigint, p_to_id bigint)
returns json
language sql
stable
set search_path to 'public'
as $function$
  select coalesce(json_agg(json_build_array(
    s.date,
    s.channel, s.channel_type, s.brand, s.agent_type, s.product,
    s.order_id, s.customer, s.quantity, s.subtotal, s.total, s.discount_rate
  ) order by s.id), '[]'::json)
  from sales_data s
  where s.id > p_from_id and s.id <= p_to_id
    and s.source_file = p_file and s.import_batch = p_batch
    and exists (select 1 from sales_batches b
                 where b.source_file = p_file and b.import_batch = p_batch and b.status = 'active')
$function$;

-- 權限：未登入者不可呼叫；登入者與後端腳本可呼叫（會改動狀態的函式內部另外檢查身分）
do $$
declare f text;
begin
  foreach f in array array[
    'public.sales_batches_assert_writer()',
    'public.sales_batches_lock()',
    'public.sales_batch_begin(text, bigint)',
    'public.sales_batch_commit(text, bigint, integer, boolean)',
    'public.sales_batch_abort(text, bigint)',
    'public.sales_file_retire(text)',
    'public.sales_batches_prune()',
    'public.sales_batches_reconcile()',
    'public.get_sales_manifest()',
    'public.get_sales_batch_slice(text, bigint, bigint, bigint)'
  ] loop
    execute format('revoke execute on function %s from public', f);
    execute format('revoke execute on function %s from anon', f);
    execute format('grant execute on function %s to authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

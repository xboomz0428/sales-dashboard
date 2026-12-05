-- 銷售資料的自動整理與健檢（接續 20261205000003–000007 的批次登記表）
--
-- 1. sales_active：只含「生效批次」資料列的檢視表。AI 直查明細與月報／週報腳本改查它，
--    作廢批次的資料列還沒刪掉時也不會被重複計算。
-- 2. sales_housekeeping()：把中斷太久的匯入作廢、刪掉作廢批次的資料列、清掉用不到的登記、對帳，並留下記錄。
--    每晚由 pg_cron 執行一次；資料庫管理頁的「立即整理」也是呼叫它。
-- 3. get_data_health()：資料庫管理頁的健檢資料（銷售批次現況、雲端備份檔與資料庫是否對得上、
--    發票／費用疑似重複、上次自動整理的結果）。只讀取、不修改任何資料。

-- ── 1. 只含生效資料的檢視表 ──────────────────────────────────────────────────
create or replace view public.sales_active
with (security_invoker = true)
as
  select s.*
    from public.sales_data s
   where exists (select 1 from public.sales_batches b
                  where b.source_file = s.source_file and b.import_batch = s.import_batch
                    and b.status = 'active');

revoke all on public.sales_active from public, anon, authenticated, service_role;
grant select on public.sales_active to authenticated, service_role, ai_readonly;

-- AI 查詢用的降權角色要能判斷哪些批次生效
grant select on public.sales_batches to ai_readonly;
drop policy if exists "ai_readonly read sales_batches" on public.sales_batches;
create policy "ai_readonly read sales_batches"
  on public.sales_batches for select to ai_readonly using (true);

-- AI 直查明細：一律查 sales_active；直接查 sales_data 會被退回並提示改查（前端會帶著這個訊息請模型重寫一次）
create or replace function public.ai_sql(q text)
returns jsonb language plpgsql security invoker set search_path = public as $fn$
declare
  qq text; result jsonb;
begin
  if auth.uid() is null then return jsonb_build_object('error', '未登入'); end if;
  qq := btrim(coalesce(q, ''));
  qq := regexp_replace(qq, ';\s*$', '');
  if length(qq) = 0 or length(qq) > 4000 then return jsonb_build_object('error', 'SQL 長度不合法'); end if;
  if qq !~* '^\s*(select|with)\M' then return jsonb_build_object('error', '只允許 SELECT 查詢'); end if;
  if position(';' in qq) > 0 then return jsonb_build_object('error', '不允許多重語句'); end if;
  if qq ~ '--' or qq ~ '/\*' or position('$' in qq) > 0 then return jsonb_build_object('error', '不允許註解或 $ 符號'); end if;
  if qq ~* '\m(insert|update|delete|merge|drop|alter|create|grant|revoke|truncate|copy|execute|call|do|vacuum|listen|notify|set|reset|show|prepare|deallocate|lock|refresh|reindex|cluster|comment|security|definer|pg_sleep|pg_read_file|pg_ls_dir|dblink|lo_import|lo_export)\M' then
    return jsonb_build_object('error', '包含不允許的關鍵字');
  end if;
  if qq ~* '\msales_data\M' then
    return jsonb_build_object('error', '請改查 sales_active（只含目前生效的銷售資料，欄位與 sales_data 相同），不要查 sales_data');
  end if;
  perform set_config('statement_timeout', '8000', true);
  perform set_config('transaction_read_only', 'on', true);
  set local role ai_readonly;
  execute format('select coalesce(jsonb_agg(t), ''[]''::jsonb) from (select * from (%s) x limit 200) t', qq) into result;
  reset role;
  return jsonb_build_object('rows', result);
exception when others then
  begin reset role; exception when others then null; end;
  return jsonb_build_object('error', SQLERRM);
end $fn$;

-- ── 2. 自動整理 ──────────────────────────────────────────────────────────────
create table if not exists public.housekeeping_log (
  id      bigint generated always as identity primary key,
  ran_at  timestamptz not null default now(),
  source  text        not null,          -- 'cron'（每晚排程）或 'manual'（資料庫管理頁按鈕）
  details jsonb       not null
);
alter table public.housekeeping_log enable row level security;
revoke all on public.housekeeping_log from public, anon, authenticated, service_role;
grant select on public.housekeeping_log to authenticated, service_role;
drop policy if exists "manager+ read housekeeping_log" on public.housekeeping_log;
create policy "manager+ read housekeeping_log"
  on public.housekeeping_log for select to authenticated
  using (get_my_role() = any (array['admin', 'manager']));

-- 一次整理：
--   ・「寫入中」超過 6 小時的批次視為中斷的匯入 → 作廢
--   ・作廢批次的資料列分段刪除（每段 5,000 列，總量不超過 p_max_rows；沒刪完下次再繼續）
--   ・已作廢／來路不明且沒有任何資料列的登記 → 移除
--   ・最後對帳一次（登記表對齊資料表實況）
-- 不會刪除生效或寫入中批次的資料，也不會刪除「來路不明」批次的資料（那是直接改資料庫留下的，交給人判斷）。
create or replace function public.sales_housekeeping(p_max_rows integer default 60000, p_source text default 'manual')
returns json
language plpgsql
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  r record;
  v_stale integer := 0; v_deleted integer := 0; v_chunk integer; v_pruned integer := 0;
  v_cap integer := greatest(0, least(coalesce(p_max_rows, 60000), 200000));
  v_left bigint; v_reconcile json; v_result json;
begin
  perform sales_batches_assert_writer();

  update sales_batches set status = 'retired', retired_at = now()
   where status = 'pending' and created_at < now() - interval '6 hours';
  get diagnostics v_stale = row_count;

  for r in select source_file, import_batch from sales_batches where status = 'retired' order by retired_at nulls first, import_batch loop
    loop
      exit when v_deleted >= v_cap;
      delete from sales_data
       where id in (select id from sales_data
                     where source_file = r.source_file and import_batch = r.import_batch
                     order by id limit least(5000, v_cap - v_deleted));
      get diagnostics v_chunk = row_count;
      v_deleted := v_deleted + v_chunk;
      exit when v_chunk = 0;
    end loop;
    exit when v_deleted >= v_cap;
  end loop;

  delete from sales_batches b
   where b.status in ('retired', 'orphan')
     and not exists (select 1 from sales_data s
                      where s.source_file = b.source_file and s.import_batch = b.import_batch);
  get diagnostics v_pruned = row_count;

  select count(*) into v_left
    from sales_data s join sales_batches b
      on b.source_file = s.source_file and b.import_batch = s.import_batch
   where b.status = 'retired';

  v_reconcile := sales_batches_reconcile();

  v_result := json_build_object(
    'stale_pending_retired', v_stale,
    'deleted_rows', v_deleted,
    'registrations_removed', v_pruned,
    'retired_rows_left', v_left,
    'reconcile', v_reconcile);

  insert into housekeeping_log (source, details)
  values (case when p_source = 'cron' then 'cron' else 'manual' end, v_result::jsonb);
  delete from housekeeping_log where id < (select max(id) from housekeeping_log) - 200;

  return v_result;
end
$function$;

revoke execute on function public.sales_housekeeping(integer, text) from public, anon;
grant execute on function public.sales_housekeeping(integer, text) to authenticated, service_role;

-- ── 3. 健檢（只讀）───────────────────────────────────────────────────────────
create or replace function public.get_data_health()
returns json
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_files text[]; v_active text[];
begin
  perform sales_batches_assert_writer();   -- 只給 admin／manager 與後端看（含檔名與發票內容）

  select coalesce(array_agg(regexp_replace(name, '^shared/', '') order by name), '{}') into v_files
    from storage.objects
   where bucket_id = 'sales-files' and name like 'shared/%'
     and name not like '%.rows.json' and name not like '%.emptyFolderPlaceholder';
  select coalesce(array_agg(source_file order by source_file), '{}') into v_active
    from sales_batches where status = 'active';

  return json_build_object(
    'sales', json_build_object(
      'active', coalesce((select json_agg(json_build_object('source_file', source_file, 'rows', row_count) order by source_file)
                            from sales_batches where status = 'active'), '[]'::json),
      'leftover', coalesce((select json_agg(json_build_object(
                              'source_file', b.source_file, 'import_batch', b.import_batch, 'status', b.status,
                              'created_at', b.created_at,
                              'rows', (select count(*) from sales_data s
                                        where s.source_file = b.source_file and s.import_batch = b.import_batch))
                            order by b.source_file, b.import_batch)
                            from sales_batches b where b.status <> 'active'), '[]'::json),
      'needs_reconcile', (get_sales_manifest() ->> 'needs_reconcile')::boolean
    ),
    'storage', json_build_object(
      'files', to_json(v_files),
      'active_without_backup', to_json(array(select f from unnest(v_active) f where f <> all (v_files) order by f)),
      'backup_without_active', to_json(array(select f from unnest(v_files) f where f <> all (v_active) order by f))
    ),
    'invoices', json_build_object(
      'same_invoice_no', coalesce((select json_agg(t) from (
          select invoice_no, count(*) as n, array_agg(month order by month) as months,
                 array_agg(store order by month) as stores, array_agg(amount order by month) as amounts
            from invoice_records where coalesce(invoice_no, '') <> ''
           group by invoice_no having count(*) > 1 order by invoice_no limit 50) t), '[]'::json),
      'same_month_party_amount', coalesce((select json_agg(t) from (
          select month, coalesce(nullif(tax_id, ''), store) as party, max(store) as store, amount, count(*) as n
            from invoice_records where coalesce(invoice_no, '') = ''
           group by month, coalesce(nullif(tax_id, ''), store), left(coalesce(note, ''), 9), amount
          having count(*) > 1 order by month desc limit 50) t), '[]'::json)
    ),
    'expenses', json_build_object(
      'same_month_item_amount', coalesce((select json_agg(t) from (
          select month, category, label, amount, count(*) as n
            from monthly_expenses
           group by month, category, label, amount, coalesce(note, '')
          having count(*) > 1 order by month desc limit 50) t), '[]'::json)
    ),
    'housekeeping', json_build_object(
      'scheduled', exists (select 1 from cron.job where jobname = 'sales-housekeeping-nightly' and active),
      'last', (select json_build_object('ran_at', ran_at, 'source', source, 'details', details)
                 from housekeeping_log order by id desc limit 1),
      'last_cron', (select json_build_object('ran_at', ran_at, 'details', details)
                      from housekeeping_log where source = 'cron' order by id desc limit 1)
    )
  );
end
$function$;

revoke execute on function public.get_data_health() from public, anon;
grant execute on function public.get_data_health() to authenticated, service_role;

-- ── 4. 每晚排程（台灣時間 03:00 ＝ UTC 19:00）────────────────────────────────
create extension if not exists pg_cron with schema pg_catalog;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'sales-housekeeping-nightly') then
    perform cron.unschedule('sales-housekeeping-nightly');
  end if;
  perform cron.schedule('sales-housekeeping-nightly', '0 19 * * *',
                        $job$select public.sales_housekeeping(60000, 'cron')$job$);
end $$;

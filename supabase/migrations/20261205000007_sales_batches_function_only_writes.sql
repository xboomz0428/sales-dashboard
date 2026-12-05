-- sales_batches：登記表只能經由資料庫函式修改（接續 20261205000006）
--
-- 000006 讓 sales_data 的寫入與刪除必須符合登記表的狀態，但登記表本身還能被直接修改：
-- 有管理員權限或後端金鑰的人若繞過儀表板、直接改登記狀態（例如把作廢或來路不明的批次改成生效、
-- 或先改成作廢再刪資料列再改回生效），就能繞過那些規則。
-- 這一版把直接寫入登記表的權限全部收回，狀態只能由下列函式改變，函式內各自檢查呼叫者身分與規則：
--   sales_batch_begin / sales_batch_commit / sales_batch_abort / sales_file_retire /
--   sales_batches_prune / sales_batches_reconcile
-- 這些函式改以定義者權限執行（呼叫者本身不再有寫入登記表的權限）。讀取權限不變。

-- ── 1. 呼叫者身分檢查：改看請求的身分（函式以定義者權限執行後，current_user 不再代表呼叫者）──
--   後端金鑰（service_role）→ 允許
--   登入者（authenticated）→ 角色須為 admin 或 manager
--   沒有任何請求身分（直接連資料庫下 SQL、排程工作）→ 連線身分須為資料庫擁有者
create or replace function public.sales_batches_assert_writer()
returns void
language plpgsql
stable
set search_path to 'public'
as $function$
declare
  v_role text := coalesce(auth.role(), '');
begin
  if v_role = 'service_role' then
    return;
  end if;
  if v_role = 'authenticated' and coalesce(get_my_role(), '') in ('admin', 'manager') then
    return;
  end if;
  if v_role = '' and session_user in ('postgres', 'supabase_admin') then
    return;
  end if;
  raise exception '沒有修改銷售資料的權限' using errcode = '42501';
end
$function$;

-- ── 2. 會改動登記狀態的函式改以定義者權限執行 ───────────────────────────────
alter function public.sales_batch_begin(text, bigint) security definer;
alter function public.sales_batch_commit(text, bigint, integer, boolean) security definer;
alter function public.sales_batch_abort(text, bigint) security definer;
alter function public.sales_file_retire(text) security definer;
alter function public.sales_batches_prune() security definer;
alter function public.sales_batch_begin(text, bigint) set search_path to 'public', 'pg_temp';
alter function public.sales_batch_commit(text, bigint, integer, boolean) set search_path to 'public', 'pg_temp';
alter function public.sales_batch_abort(text, bigint) set search_path to 'public', 'pg_temp';
alter function public.sales_file_retire(text) set search_path to 'public', 'pg_temp';
alter function public.sales_batches_prune() set search_path to 'public', 'pg_temp';

-- ── 3. 收回直接寫入登記表的權限（讀取保留）──────────────────────────────────
revoke insert, update, delete, truncate, references, trigger on public.sales_batches from authenticated, service_role, anon;
grant select on public.sales_batches to authenticated, service_role;

drop policy if exists "manager+ insert sales_batches" on public.sales_batches;
drop policy if exists "manager+ update sales_batches" on public.sales_batches;
drop policy if exists "manager+ delete sales_batches" on public.sales_batches;

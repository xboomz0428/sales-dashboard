-- get_sales_compact3：補登記。這支函式先前是直接建立在正式資料庫上、repo 裡沒有對應的 migration；
-- 內容與線上定義相同，套用本檔不會改變任何行為。
-- v0.0.158 起前端改用 get_sales_manifest／get_sales_batch_slice（只讀生效批次），這支函式只剩
-- 尚未重新整理頁面的舊版前端在使用；它讀的是整張表、不分批次。

create or replace function public.get_sales_compact3(p_from_id bigint, p_to_id bigint)
returns jsonb
language sql
stable
set search_path to 'public'
as $function$
  select coalesce(jsonb_agg(jsonb_build_array(
    s.date,
    s.channel, s.channel_type, s.brand, s.agent_type, s.product,
    s.order_id, s.customer, s.quantity, s.subtotal, s.total, s.discount_rate
  ) order by s.id), '[]'::jsonb)
  from sales_data s
  where s.id > p_from_id and s.id <= p_to_id
$function$;

-- 線上既有的授權（未登入者呼叫時受 sales_data 的資料列權限限制，讀不到任何列）
grant execute on function public.get_sales_compact3(bigint, bigint) to authenticated, anon, service_role;

do $migration$
declare
  definition text := pg_get_functiondef('public.merge_records_by_id(jsonb,jsonb,jsonb,text)'::regprocedure);
  anchor text := $anchor$      merged := case when n is not null and r is not null then public.merge_record_fields(b, n, r) end;$anchor$;
  replacement text := $replacement$      -- The request can arrive after the phone saved its last cloud base.
      -- Accept a decision on the identical pending request from the cloud.
      if p_key = 'serviceChangeRequests' and b is null
         and r->>'status' = 'pending'
         and n->>'status' in ('approved', 'rejected', 'superseded')
         and not (r ?| array['decidedAt', 'decidedBy'])
         and (n - array['status', 'decidedAt', 'decidedBy']) = (r - 'status') then
        merged := n;
      else
        merged := case when n is not null and r is not null then public.merge_record_fields(b, n, r) end;
      end if;$replacement$;
  pending jsonb := '[{"id":"test","status":"pending","proposed":{"price":100}}]';
  decided jsonb := '[{"id":"test","status":"approved","proposed":{"price":100},"decidedAt":"2026-11-29T08:00:00Z"}]';
  different jsonb := '[{"id":"test","status":"pending","proposed":{"price":200}}]';
begin
  if strpos(definition, replacement) = 0 then
    if strpos(definition, anchor) = 0 or strpos(definition, '40001') > 0 then
      raise exception 'Unexpected merge_records_by_id definition';
    end if;
    execute replace(definition, anchor, replacement);
  end if;
  if public.merge_records_by_id('[]', decided, pending, 'serviceChangeRequests') is distinct from decided then
    raise exception 'Identical pending request did not merge with its decision';
  end if;
  begin
    perform public.merge_records_by_id('[]', decided, different, 'serviceChangeRequests');
    raise exception using errcode = 'P0002', message = 'A different request should still conflict';
  exception when sqlstate 'P0001' then
    if sqlerrm not like '%same record in serviceChangeRequests%' then raise; end if;
  end;
end;
$migration$;

-- Return application-level merge conflicts immediately so PostgREST can release the database connection.
do $migration$
declare
  original text;
  patched text;
begin
  original := pg_get_functiondef('public.merge_records_by_id(jsonb,jsonb,jsonb,text)'::regprocedure);
  patched := replace(original, 'errcode = ''40001''', 'errcode = ''P0001''');
  if patched = original then
    if strpos(original, '40001') > 0 or strpos(original, 'P0001') = 0 then
      raise exception 'Unexpected merge_records_by_id definition';
    end if;
    return;
  end if;
  if strpos(patched, '40001') > 0 then
    raise exception 'Unexpected retryable conflict code remains in merge_records_by_id';
  end if;
  execute patched;
end;
$migration$;

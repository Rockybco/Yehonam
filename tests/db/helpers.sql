-- Tiny assertion helper. Results are kept in a table so run.sh can count them.
create table if not exists public._t (n serial primary key, name text, ok boolean, detail text);

create or replace function public._check(p_name text, p_ok boolean, p_detail text default '')
returns void language plpgsql as $$
begin
  insert into public._t(name, ok, detail) values (p_name, coalesce(p_ok, false), p_detail);
  raise notice '% %', case when coalesce(p_ok, false) then 'PASS' else 'FAIL' end, p_name
    || case when coalesce(p_ok, false) or p_detail = '' then '' else ' :: ' || p_detail end;
end $$;

-- Runs a statement and reports the SQLSTATE it raised ('00000' when it did not).
create or replace function public._sqlstate_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return '00000';
exception when others then
  return sqlstate;
end $$;

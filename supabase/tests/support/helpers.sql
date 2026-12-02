-- Shared helpers for supabase/tests/*.sql. The runner (scripts/test-database.mjs)
-- inserts this file where a test contains "-- @include support/helpers.sql",
-- inside that test's transaction, so it is rolled back with the test.

create schema tests;
grant usage on schema tests to anon, authenticated, service_role;

-- Act as an API caller for the rest of the transaction (until tests.logout()).
create function tests.login(p_user uuid) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  execute 'set local role authenticated';
end $$;

create function tests.login_as(p_role text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', json_build_object('role', p_role)::text, true);
  execute format('set local role %I', p_role);
end $$;

-- Back to the trusted migration context (call after `reset role`).
create function tests.logout() returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claims', '', true);
end $$;

create function tests.pass(p_label text) returns void language plpgsql as $$
begin
  raise notice 'PASS: %', p_label;
end $$;

create function tests.expect_denied(p_label text, p_pattern text, p_sql text, p_codes text[] default array['42501']) returns void language plpgsql as $$
begin
  begin
    execute p_sql;
  exception when others then
    if sqlstate = any(p_codes) and sqlerrm ~ p_pattern then
      perform tests.pass(p_label);
      return;
    end if;
    raise exception 'FAIL: % (unexpected error %: %)', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL: % (statement was allowed)', p_label;
end $$;

create function tests.expect_ok(p_label text, p_sql text) returns void language plpgsql as $$
begin
  execute p_sql;
  perform tests.pass(p_label);
exception when others then
  raise exception 'FAIL: % (% %)', p_label, sqlstate, sqlerrm;
end $$;

create function tests.expect_value(p_label text, p_sql text, p_expected text) returns void language plpgsql as $$
declare
  v_actual text;
begin
  execute p_sql into v_actual;
  if v_actual is distinct from p_expected then
    raise exception 'FAIL: % (expected %, got %)', p_label, p_expected, v_actual;
  end if;
  perform tests.pass(p_label);
end $$;

grant execute on all functions in schema tests to anon, authenticated, service_role;

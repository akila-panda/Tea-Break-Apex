-- Cleanings Da Savana: run once in Supabase → SQL Editor → New query → Run

-- One row per day: who's eating + who cleans. Names are copied in so history survives removals.
create table cleanup_days (
  day            date primary key,
  attendees      int[] not null default '{}',
  breakfast_id   int,
  breakfast_name text,
  lunch_id       int,
  lunch_name     text,
  generated_at   timestamptz,
  updated_at     timestamptz not null default now()
);

-- Read-only for the app; all writes go through the functions below
alter table cleanup_days enable row level security;
create policy "read cleanup" on cleanup_days for select to anon using (true);
alter publication supabase_realtime add table cleanup_days;

-- Rotation: among attendees (minus p_exclude), whoever went longest ago goes next.
-- Never-assigned first, ties alphabetical. Breakfast counts as earlier than lunch.
create function cleanup_pick(p_day date, p_att int[], p_exclude int[])
returns int language sql stable set search_path = public as $$
  select p.id
  from people p
  left join lateral (
    select max(k) as last from (
      select (d.day - date '2000-01-01') * 2     as k from cleanup_days d where d.day < p_day and d.breakfast_id = p.id
      union all
      select (d.day - date '2000-01-01') * 2 + 1 as k from cleanup_days d where d.day < p_day and d.lunch_id = p.id
    ) t
  ) h on true
  where p.id = any(p_att) and not (p.id = any(coalesce(p_exclude, '{}')))
  order by h.last nulls first, p.name
  limit 1
$$;

-- Today's row; created on first view with the previous day's attendance
create function cleanup_today(p_day date)
returns cleanup_days language plpgsql security definer set search_path = public as $$
declare r cleanup_days;
begin
  insert into cleanup_days (day, attendees)
  values (p_day, coalesce((select attendees from cleanup_days where day < p_day order by day desc limit 1), '{}'))
  on conflict (day) do nothing;
  select * into r from cleanup_days where day = p_day;
  return r;
end $$;

-- Writes b/l (and their names) onto the day's row
create function cleanup_assign(p_day date, b int, l int, gen boolean)
returns cleanup_days language plpgsql security definer set search_path = public as $$
declare r cleanup_days;
begin
  update cleanup_days set
    breakfast_id = b, breakfast_name = (select name from people where id = b),
    lunch_id = l,     lunch_name     = (select name from people where id = l),
    generated_at = case when gen then coalesce(generated_at, now()) else null end,
    updated_at = now()
  where day = p_day returning * into r;
  return r;
end $$;

-- Generate both assignments once per day (row lock stops double generation)
create function cleanup_generate(p_day date)
returns cleanup_days language plpgsql security definer set search_path = public as $$
declare r cleanup_days; b int; l int;
begin
  perform cleanup_today(p_day);
  select * into r from cleanup_days where day = p_day for update;
  if r.generated_at is not null or cardinality(r.attendees) = 0 then return r; end if;
  b := cleanup_pick(p_day, r.attendees, '{}');
  l := coalesce(cleanup_pick(p_day, r.attendees, array[b]), b);
  return cleanup_assign(p_day, b, l, true);
end $$;

-- Save attendance; repair only the assignment(s) that became invalid
create function cleanup_set_attendance(p_day date, p_att int[])
returns cleanup_days language plpgsql security definer set search_path = public as $$
declare r cleanup_days; att int[]; b int; l int;
begin
  att := coalesce(array(select id from people where active and id = any(p_att) order by id), '{}');
  perform cleanup_today(p_day);
  select * into r from cleanup_days where day = p_day for update;
  update cleanup_days set attendees = att, updated_at = now() where day = p_day returning * into r;
  if r.generated_at is null then return r; end if;
  if cardinality(att) = 0 then return cleanup_assign(p_day, null, null, false); end if;

  b := case when r.breakfast_id = any(att) then r.breakfast_id end;
  l := case when r.lunch_id     = any(att) then r.lunch_id     end;
  if b is not null and l is not null then return r; end if;   -- still valid (adding never changes)
  if b is null and l is null then
    b := cleanup_pick(p_day, att, '{}');
    l := coalesce(cleanup_pick(p_day, att, array[b]), b);
  elsif b is null then
    b := coalesce(cleanup_pick(p_day, att, array[l]), l);
  else
    l := coalesce(cleanup_pick(p_day, att, array[b]), b);
  end if;
  return cleanup_assign(p_day, b, l, true);
end $$;

-- Only the three entry points are callable from the app
revoke execute on function cleanup_pick(date, int[], int[]), cleanup_assign(date, int, int, boolean) from public, anon, authenticated;
revoke execute on function cleanup_today(date), cleanup_generate(date), cleanup_set_attendance(date, int[]) from public;
grant  execute on function cleanup_today(date), cleanup_generate(date), cleanup_set_attendance(date, int[]) to anon, authenticated;

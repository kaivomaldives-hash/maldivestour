-- Same-day weather updates (src/lib/reminders/weather-watch.ts, run by the
-- 5-minute cron). One row per trip and weather level already announced, so a
-- guest is told once for each worsening of the weather, never twice for the
-- same level. A row with trip_key 'baseline:<date>' holds the sea level seen
-- at the first check of that day.

create table if not exists public.weather_notices (
  trip_key   text not null,
  level      int  not null check (level between 0 and 3),
  sent_at    timestamptz not null default now(),
  primary key (trip_key, level)
);

-- Only the server (service role) reads or writes this table.
alter table public.weather_notices enable row level security;

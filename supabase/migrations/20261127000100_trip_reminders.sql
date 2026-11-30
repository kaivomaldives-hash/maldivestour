-- Automatic trip reminders for confirmed MTG transfers
-- (src/lib/reminders/trip-reminders.ts, run every few minutes by the
-- server cron in deploy/scripts/trip-reminders.sh).
--
-- One row per reminder that has gone out (or is going out right now).
-- The unique key is what makes every reminder go out only once: a run
-- claims a reminder by inserting its row first, and a second run (or two
-- runs at the same time) can't insert the same row again. A failed send
-- deletes its claim so the next run can try again while still in time.
--
-- trip_source: 'booking' = a website booking (bookings table),
--              'sheet'   = a row of the team Google Sheet.
-- trip_key:    booking id + leg for bookings; date|time|from|to|contact
--              for sheet rows, so a changed time counts as a new trip.
-- kind:        team_day_before / team_2h / team_1h (Telegram group),
--              guest_day_before (email to the guest).

create table if not exists public.trip_reminders (
  id           uuid primary key default gen_random_uuid(),
  trip_source  text not null check (trip_source in ('booking', 'sheet')),
  trip_key     text not null check (char_length(trip_key) <= 500),
  kind         text not null check (kind in ('team_day_before', 'team_2h', 'team_1h', 'guest_day_before')),
  booking_id   uuid references public.bookings(id) on delete cascade,
  trip_at      timestamptz,
  status       text not null default 'sending' check (status in ('sending', 'sent')),
  summary      text,
  created_at   timestamptz not null default now(),
  sent_at      timestamptz,
  unique (trip_source, trip_key, kind)
);

create index if not exists trip_reminders_booking_idx on public.trip_reminders(booking_id);

-- Only the server (service role) reads or writes this table.
alter table public.trip_reminders enable row level security;

-- The guest reminder email is also logged with the booking's other emails.
alter table booking_notifications drop constraint if exists booking_notifications_notification_type_check;
alter table booking_notifications add constraint booking_notifications_notification_type_check
  check (notification_type in ('admin_alert', 'customer_confirmation', 'customer_thank_you', 'customer_reminder'));

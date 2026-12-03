-- Follow-ups for confirmed transfers whose guest has not replied
-- (src/lib/bookings/follow-ups.ts, run by the 5-minute cron).
--
-- A confirmed booking is enrolled once (booking_id is the key). The stage
-- says which email went last: 0 none, 1 after 6 h, 2 after 12 h, 3 final
-- notice after 24 h, 4 cancel card sent to the owner after 36 h.
-- status: active (still chasing), replied (guest answered), stopped (owner
-- tapped Stop or Keep), cancelled (owner tapped Cancel), done (trip passed,
-- booking changed, or the trip is too close to chase).

create table if not exists public.booking_follow_ups (
  booking_id         uuid primary key references public.bookings(id) on delete cascade,
  status             text not null default 'active' check (status in ('active', 'replied', 'stopped', 'cancelled', 'done')),
  stage              int not null default 0 check (stage between 0 and 4),
  confirmed_at       timestamptz not null,
  last_sent_at       timestamptz,
  cancel_message_id  bigint,
  note               text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now()
);

create index if not exists booking_follow_ups_active_idx on public.booking_follow_ups(status) where status = 'active';

-- Only the server (service role) reads or writes this table.
alter table public.booking_follow_ups enable row level security;

-- Follow-up and cancellation emails are logged with the booking's other emails.
alter table booking_notifications drop constraint if exists booking_notifications_notification_type_check;
alter table booking_notifications add constraint booking_notifications_notification_type_check
  check (notification_type in ('admin_alert', 'customer_confirmation', 'customer_thank_you', 'customer_reminder', 'customer_follow_up', 'customer_cancellation'));

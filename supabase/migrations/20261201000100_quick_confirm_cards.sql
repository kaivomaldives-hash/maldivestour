-- One-tap booking confirmation from Telegram (src/lib/bookings/quick-confirm.ts).
-- When a new MTG transfer booking comes in, the bot posts the ready
-- confirmation to the owner's booking chat with a "Send confirmation"
-- button. One row per booking remembers that card, so it is posted once,
-- nudged once after 10 minutes, and sent once even if the button is tapped
-- twice (the tap claims the row by moving it from 'posted' to 'sending').

create table if not exists public.quick_confirm_cards (
  booking_id  uuid primary key references public.bookings(id) on delete cascade,
  chat_id     text not null,
  message_id  bigint,
  status      text not null default 'posted' check (status in ('posted', 'sending', 'sent', 'failed')),
  posted_at   timestamptz not null default now(),
  nudged_at   timestamptz,
  sent_at     timestamptz,
  sent_by     text,
  error       text
);

-- Only the server (service role) reads or writes this table.
alter table public.quick_confirm_cards enable row level security;

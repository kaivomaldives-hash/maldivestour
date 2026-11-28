-- Where each booking came from (first touch), so admin can see which channel
-- (Google search, Google Ads, a partner site, social...) brings bookings.
-- Captured in the visitor's browser on their first page view
-- (src/lib/analytics/attribution.ts), sent with the booking request, and
-- written by the server right after the booking row is created
-- (src/lib/bookings/attribution.ts). All nullable: older bookings, and
-- visitors whose browser blocks storage, simply have no source.

alter table bookings
  add column if not exists source_referrer      text,
  add column if not exists source_landing_page  text,
  add column if not exists utm_source           text,
  add column if not exists utm_medium           text,
  add column if not exists utm_campaign         text,
  add column if not exists gclid                text,
  add column if not exists source_first_seen_at timestamptz;

comment on column bookings.source_referrer is 'First outside page the visitor came from (first touch), if any.';
comment on column bookings.source_landing_page is 'First page the visitor landed on, path + query.';
comment on column bookings.gclid is 'Google Ads click id, when the visit came from an ad.';

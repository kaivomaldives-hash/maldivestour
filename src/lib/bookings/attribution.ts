import "server-only";

import type { BookingAttribution } from "@/lib/analytics/attribution";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_LEN = 500;

function clean(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return v ? v.slice(0, MAX_LEN) : null;
}

function cleanDate(value: unknown): string | null {
  const v = clean(value);
  if (!v) return null;
  const date = new Date(v);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Saves the visitor's first-touch source on a just-created booking. The
 * values come from the visitor's browser, so they are treated as untrusted
 * text: trimmed, length-capped and stored as-is (never rendered as HTML).
 * Best-effort: a failure here must never fail the booking itself.
 */
export async function saveBookingAttribution(bookingId: string, input: Partial<BookingAttribution> | null | undefined): Promise<void> {
  if (!input || typeof input !== "object") return;
  const row = {
    source_referrer: clean(input.referrer),
    source_landing_page: clean(input.landingPage),
    utm_source: clean(input.utmSource),
    utm_medium: clean(input.utmMedium),
    utm_campaign: clean(input.utmCampaign),
    gclid: clean(input.gclid),
    source_first_seen_at: cleanDate(input.firstSeenAt),
  };
  if (Object.values(row).every((v) => v === null)) return;

  try {
    const supabase = createAdminClient();
    // Same cast as src/lib/bookings/notifications.ts: the shared client type
    // is a placeholder (src/types/database.ts).
    const { error } = await supabase
      .from("bookings")
      .update(row as unknown as never)
      .eq("id", bookingId);
    if (error) console.error("saveBookingAttribution failed", error.message);
  } catch (err) {
    console.error("saveBookingAttribution failed", err);
  }
}

import "server-only";

import { getBookingByIdAdmin } from "@/lib/admin/bookings-repository";
import { sendBookingThankYouEmail } from "@/lib/bookings/notifications";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Automatic thank-you + review email, 2 hours after a confirmed transfer is
 * over (the return leg for a round trip). Same email, copy to the admin inbox
 * and "once only" guard (bookings.thank_you_email_sent_at) as the one sent
 * when an admin marks a booking completed.
 *
 * Off unless AUTO_THANK_YOU=on. Only trips that ended on or after
 * THANK_YOU_FROM (an ISO time, set when switching on) are thanked, so past
 * trips never get a late surprise email. A trip with a placeholder time
 * (00:00 or none) is treated as ending at 12:00 Maldives time. Nothing is
 * sent more than 24 hours after it was due.
 */

const HOURS_AFTER = 2;
const GIVE_UP_AFTER_HOURS = 24;
const MV_OFFSET = "+05:00";

type Row = {
  id: string;
  booking_reference: string;
  customer_name: string;
  customer_email: string;
  travel_date: string | null;
  travel_time: string | null;
  return_date: string | null;
  return_time: string | null;
};

/** When the trip is over: the last leg's pickup time, or 12:00 if none is set. */
function tripEnd(r: Row): Date | null {
  const date = r.return_date ?? r.travel_date;
  const time = r.return_date ? r.return_time : r.travel_time;
  if (!date) return null;
  const t = time && time.slice(0, 5) !== "00:00" ? time.slice(0, 5) : "12:00";
  const d = new Date(`${date}T${t}:00${MV_OFFSET}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export async function runAutoThankYous(options: { dryRun?: boolean; now?: Date } = {}) {
  const report = { enabled: false, sent: [] as string[], due: [] as string[], failed: [] as string[] };
  if (process.env.AUTO_THANK_YOU !== "on" || !process.env.THANK_YOU_FROM) return report;
  report.enabled = true;
  const now = options.now ?? new Date();
  const from = new Date(process.env.THANK_YOU_FROM);
  if (Number.isNaN(from.getTime())) return report;

  const admin = createAdminClient();
  const sinceDate = new Date(now.getTime() - 4 * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await admin
    .from("bookings")
    .select("id, booking_reference, customer_name, customer_email, travel_date, travel_time, return_date, return_time")
    .eq("status", "confirmed")
    .eq("product_type", "transfer_service")
    .is("thank_you_email_sent_at", null)
    .or(`travel_date.gte.${sinceDate},return_date.gte.${sinceDate}`)
    .returns<Row[]>();
  if (error) throw new Error(`Reading bookings for thank-you emails failed: ${error.message}`);

  for (const r of data ?? []) {
    if (!r.customer_email) continue;
    const end = tripEnd(r);
    if (!end || end < from) continue;
    const dueAt = end.getTime() + HOURS_AFTER * 3_600_000;
    if (now.getTime() < dueAt || now.getTime() > dueAt + GIVE_UP_AFTER_HOURS * 3_600_000) continue;
    report.due.push(r.booking_reference);
    if (options.dryRun) continue;

    // Claim the send, so two overlapping runs never email the guest twice.
    const { data: claimed } = await admin
      .from("bookings")
      .update({ thank_you_email_sent_at: new Date().toISOString() } as unknown as never)
      .eq("id", r.id)
      .is("thank_you_email_sent_at", null)
      .select("id")
      .maybeSingle<{ id: string }>();
    if (!claimed) continue;

    const booking = await getBookingByIdAdmin(r.id);
    if (!booking) {
      await admin.from("bookings").update({ thank_you_email_sent_at: null } as unknown as never).eq("id", r.id);
      continue;
    }
    await sendBookingThankYouEmail({
      bookingId: booking.id,
      bookingReference: booking.bookingReference,
      customerName: booking.customerName,
      customerEmail: booking.customerEmail,
      productTitle: booking.productTitle,
      source: booking.source,
    });
    const { data: sent } = await admin
      .from("booking_notifications")
      .select("id")
      .eq("booking_id", r.id)
      .eq("notification_type", "customer_thank_you")
      .eq("status", "sent")
      .limit(1)
      .maybeSingle<{ id: string }>();
    if (sent) report.sent.push(r.booking_reference);
    else {
      // The send failed: give the claim back so the next run tries again.
      await admin.from("bookings").update({ thank_you_email_sent_at: null } as unknown as never).eq("id", r.id);
      report.failed.push(r.booking_reference);
    }
  }
  return report;
}

import "server-only";

import { loadBooking, telegram, type CallbackQuery, type LoadedBooking } from "@/lib/bookings/quick-confirm";
import { renderEmail } from "@/lib/email-templates/repository";
import type { EmailTemplateKey } from "@/lib/email-templates/registry";
import { escapeHtml, sendResendEmail } from "@/lib/notifications/email";
import { isSheetConfigured, markTripSheetRowsCancelled } from "@/lib/reminders/google-sheet";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Chasing guests who have not answered a confirmation email (owner's rules,
 * 3 Dec 2026), for confirmed MTG transfer bookings:
 *
 *   6 h after the confirmation   follow-up email 1
 *   12 h                         follow-up email 2
 *   24 h                         final notice: "we will cancel in 12 hours"
 *   36 h                         Telegram card to the owner: Cancel now / Keep
 *
 * A guest has replied when the inbox holds a message from their address
 * newer than the confirmation (checked through the small Gmail Apps Script
 * in GMAIL_REPLY_CHECK_URL). If that check is not set up or fails, nothing
 * is sent: we never chase a guest we cannot check. Nothing is ever cancelled
 * without the owner's tap, and every email is followed by a Telegram note
 * with a Stop button for guests who answered on WhatsApp instead.
 *
 * Only bookings confirmed on or after FOLLOW_UP_FROM (an ISO time) are
 * chased, so old confirmations are left alone. Off unless FOLLOW_UPS=on.
 */

const HOUR = 60 * 60 * 1000;
const STAGE_AT = { 1: 6 * HOUR, 2: 12 * HOUR, 3: 24 * HOUR, 4: 36 * HOUR } as const;
/** After downtime, never send two stages within this time of each other. */
const MIN_GAP = 1 * HOUR;
/** Too close to the trip to chase or cancel: just tell the owner. */
const TRIP_TOO_CLOSE = 12 * HOUR;
const MV_OFFSET_MS = 5 * HOUR;

export function isFollowUpsOn(): boolean {
  return (
    process.env.FOLLOW_UPS === "on" &&
    Boolean(process.env.FOLLOW_UP_FROM && process.env.GMAIL_REPLY_CHECK_URL && process.env.GMAIL_REPLY_CHECK_TOKEN) &&
    Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID)
  );
}

type Admin = ReturnType<typeof createAdminClient>;

interface FollowUpRow {
  booking_id: string;
  status: string;
  stage: number;
  confirmed_at: string;
  last_sent_at: string | null;
  cancel_message_id: number | null;
}

const hhmm = (t: string | null) => (t && t.slice(0, 5) !== "00:00" ? t.slice(0, 5) : null);
function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y.slice(2)}`;
}
const properCase = (s: string) => (s === s.toUpperCase() ? s.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase()) : s);

/** When the trip starts (Maldives time), or the end of its day when no time is known. */
function tripStart(b: LoadedBooking): Date | null {
  if (!b.travel_date) return null;
  const time = hhmm(b.travel_time) ?? "23:59";
  const [y, mo, d] = b.travel_date.split("-").map(Number);
  const [h, mi] = time.split(":").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, mi) - MV_OFFSET_MS);
}

function tripDetailsHtml(b: LoadedBooking): string {
  const time = hhmm(b.travel_time);
  const guests = [`${b.adults} adult${b.adults === 1 ? "" : "s"}`, b.children ? `${b.children} child${b.children === 1 ? "" : "ren"}` : "", b.infants ? `${b.infants} infant${b.infants === 1 ? "" : "s"}` : ""].filter(Boolean).join(", ");
  const route = b.originTitle && b.destinationTitle ? `${b.originTitle} to ${b.destinationTitle}` : "Your transfer";
  const returnLine = b.return_date ? `<br/><strong>Return:</strong> ${escapeHtml(shortDate(b.return_date))}${hhmm(b.return_time) ? ` at ${escapeHtml(hhmm(b.return_time)!)}` : ""}` : "";
  return `<p><strong>${escapeHtml(route)}</strong><br/><strong>Date and Time:</strong> ${b.travel_date ? escapeHtml(shortDate(b.travel_date)) : "To be confirmed"}${time ? ` at ${escapeHtml(time)}` : ""}${returnLine}<br/><strong>Guests:</strong> ${escapeHtml(guests)}<br/><strong>Booking reference:</strong> ${escapeHtml(b.booking_reference)}</p>`;
}

/* ------------------------------------------------------------------ */
/* Has the guest replied?                                              */
/* ------------------------------------------------------------------ */

/**
 * Asks the Gmail Apps Script whether the inbox holds a message from this
 * address after `after`. Returns null when it could not be checked.
 */
export async function guestHasReplied(email: string, after: Date): Promise<boolean | null> {
  const url = process.env.GMAIL_REPLY_CHECK_URL;
  const token = process.env.GMAIL_REPLY_CHECK_TOKEN;
  if (!url || !token) return null;
  try {
    const target = new URL(url);
    target.searchParams.set("token", token);
    target.searchParams.set("from", email.trim().toLowerCase());
    target.searchParams.set("after", String(Math.floor(after.getTime() / 1000)));
    const res = await fetch(target, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(20_000) });
    const body = (await res.json().catch(() => null)) as { replied?: boolean; error?: string } | null;
    if (!res.ok || !body || typeof body.replied !== "boolean") return null;
    return body.replied;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

const STAGE_TEMPLATE: Record<1 | 2 | 3, EmailTemplateKey> = { 1: "follow_up_first", 2: "follow_up_second", 3: "follow_up_final" };

async function emailGuest(admin: Admin, b: LoadedBooking, template: EmailTemplateKey, type: "customer_follow_up" | "customer_cancellation"): Promise<boolean> {
  const email = await renderEmail(
    template,
    {
      first_name: properCase(b.customer_name.trim().split(/\s+/)[0] ?? b.customer_name),
      customer_name: properCase(b.customer_name),
      reference: b.booking_reference,
      route: b.originTitle && b.destinationTitle ? `${b.originTitle} to ${b.destinationTitle}` : "your transfer",
    },
    { trip_details: tripDetailsHtml(b) },
  );
  const cc = (process.env.BOOKING_EMAIL_CC ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter((e) => e && e.toLowerCase() !== b.customer_email.toLowerCase());
  const result = await sendResendEmail(b.customer_email, email.subject, email.html, { cc });
  const nowIso = new Date().toISOString();
  const { error } = await admin.from("booking_notifications").insert({
    booking_id: b.id,
    notification_type: type,
    recipient_email: b.customer_email,
    status: result.ok ? "sent" : "failed",
    provider_message_id: result.providerMessageId ?? null,
    error_message: result.ok ? null : (result.error ?? null),
    sent_at: result.ok ? nowIso : null,
  } as unknown as never);
  if (error) console.error("[follow-ups] failed to record booking_notifications row:", error.message);
  return result.ok;
}

const NOTE_TEXT: Record<1 | 2 | 3, string> = {
  1: "first follow-up (6 hours)",
  2: "second follow-up (12 hours)",
  3: "FINAL notice (24 hours): it will be cancelled in 12 hours without a reply",
};

async function notifyOwner(b: LoadedBooking, stage: 1 | 2 | 3): Promise<void> {
  await telegram("sendMessage", {
    chat_id: process.env.TELEGRAM_CHAT_ID,
    text: `📨 <b>${escapeHtml(b.booking_reference)}</b> (${escapeHtml(properCase(b.customer_name))}): sent ${NOTE_TEXT[stage]}.\nIf the guest already answered you on WhatsApp, tap Stop.`,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: "✋ Stop chasing", callback_data: `fu:stop:${b.id}` }]] },
  });
}

async function postCancelCard(b: LoadedBooking): Promise<number | null> {
  const text = [
    "⏳ <b>No reply after 36 hours</b>",
    `<b>Ref:</b> ${escapeHtml(b.booking_reference)}`,
    `<b>Guest:</b> ${escapeHtml(properCase(b.customer_name))} (${escapeHtml(b.customer_email)})`,
    `<b>Route:</b> ${escapeHtml(`${b.originTitle ?? "?"} → ${b.destinationTitle ?? "?"}`)}`,
    `<b>Date:</b> ${b.travel_date ? escapeHtml(shortDate(b.travel_date)) : "—"}${hhmm(b.travel_time) ? ` at ${hhmm(b.travel_time)}` : ""}`,
    "We sent 3 emails (6 h, 12 h, final notice) and the guest has not replied. Cancel the booking and tell the guest?",
  ].join("\n");
  const sent = await telegram<{ message_id: number }>("sendMessage", {
    chat_id: process.env.TELEGRAM_CHAT_ID,
    text,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [
          { text: "❌ Cancel booking", callback_data: `fu:cancel:${b.id}` },
          { text: "✅ Keep it", callback_data: `fu:keep:${b.id}` },
        ],
      ],
    },
  });
  return sent.ok && sent.result ? sent.result.message_id : null;
}

/* ------------------------------------------------------------------ */
/* The 5-minute run                                                    */
/* ------------------------------------------------------------------ */

export interface FollowUpReport {
  enrolled: number;
  sent: Array<{ ref: string; stage: number }>;
  cards: string[];
  replied: string[];
  skipped: string[];
}

export async function runFollowUps(options: { dryRun?: boolean } = {}): Promise<FollowUpReport> {
  const report: FollowUpReport = { enrolled: 0, sent: [], cards: [], replied: [], skipped: [] };
  if (!isFollowUpsOn()) return report;
  const dryRun = Boolean(options.dryRun);
  const admin = createAdminClient();
  const now = Date.now();
  const from = new Date(process.env.FOLLOW_UP_FROM!);
  if (Number.isNaN(from.getTime())) return report;

  // Enrol confirmed transfers whose confirmation went out since FOLLOW_UP_FROM.
  const { data: fresh } = await admin
    .from("bookings")
    .select("id, confirmation_email_sent_at")
    .eq("status", "confirmed")
    .eq("product_type", "transfer_service")
    .gte("confirmation_email_sent_at", from.toISOString())
    .returns<{ id: string; confirmation_email_sent_at: string }[]>();
  if (fresh?.length) {
    const { data: have } = await admin
      .from("booking_follow_ups")
      .select("booking_id")
      .in("booking_id", fresh.map((f) => f.id))
      .returns<{ booking_id: string }[]>();
    const known = new Set((have ?? []).map((h) => h.booking_id));
    const toAdd = fresh.filter((f) => !known.has(f.id));
    if (toAdd.length && !dryRun) {
      await admin.from("booking_follow_ups").insert(toAdd.map((f) => ({ booking_id: f.id, confirmed_at: f.confirmation_email_sent_at })) as unknown as never[]);
    }
    report.enrolled = toAdd.length;
  }

  const { data: active } = await admin.from("booking_follow_ups").select("*").eq("status", "active").returns<FollowUpRow[]>();
  for (const row of active ?? []) {
    const b = await loadBooking(admin, row.booking_id);
    const setStatus = async (status: string, note?: string) => {
      if (dryRun) return;
      await admin.from("booking_follow_ups").update({ status, note: note ?? null, updated_at: new Date().toISOString() } as unknown as never).eq("booking_id", row.booking_id);
    };
    if (!b) {
      await setStatus("done", "booking not found");
      continue;
    }
    // Cancelled, completed or edited by hand since: leave it alone.
    if (b.status !== "confirmed") {
      await setStatus("done", `booking is ${b.status}`);
      continue;
    }
    const start = tripStart(b);
    if (start && start.getTime() <= now) {
      await setStatus("done", "trip has started");
      continue;
    }

    const elapsed = now - new Date(row.confirmed_at).getTime();
    const next = (row.stage + 1) as 1 | 2 | 3 | 4;
    if (next > 4 || elapsed < STAGE_AT[next]) continue;
    if (row.last_sent_at && now - new Date(row.last_sent_at).getTime() < MIN_GAP) continue;

    // Too close to the trip to chase or cancel by email: the owner decides.
    if (start && start.getTime() - now < TRIP_TOO_CLOSE) {
      if (!dryRun) {
        await telegram("sendMessage", {
          chat_id: process.env.TELEGRAM_CHAT_ID,
          text: `⚠️ <b>${escapeHtml(b.booking_reference)}</b> (${escapeHtml(properCase(b.customer_name))}) still has not replied to the confirmation and the trip is less than 12 hours away. No more automatic emails will be sent. Please contact the guest yourself.`,
          parse_mode: "HTML",
        });
      }
      await setStatus("done", "trip too close to chase");
      report.skipped.push(`${b.booking_reference}: trip too close`);
      continue;
    }

    // Always ask the inbox first. If we cannot tell, do nothing this time.
    const replied = await guestHasReplied(b.customer_email, new Date(row.confirmed_at));
    if (replied === null) {
      report.skipped.push(`${b.booking_reference}: reply check failed`);
      continue;
    }
    if (replied) {
      await setStatus("replied");
      report.replied.push(b.booking_reference);
      continue;
    }

    if (next === 4) {
      report.cards.push(b.booking_reference);
      if (dryRun) continue;
      const messageId = await postCancelCard(b);
      await admin
        .from("booking_follow_ups")
        .update({ stage: 4, last_sent_at: new Date().toISOString(), cancel_message_id: messageId, updated_at: new Date().toISOString() } as unknown as never)
        .eq("booking_id", row.booking_id);
      continue;
    }

    report.sent.push({ ref: b.booking_reference, stage: next });
    if (dryRun) continue;
    // Claim the stage first so two runs can never send the same email.
    const { data: claimed } = await admin
      .from("booking_follow_ups")
      .update({ stage: next, last_sent_at: new Date().toISOString(), updated_at: new Date().toISOString() } as unknown as never)
      .eq("booking_id", row.booking_id)
      .eq("stage", row.stage)
      .eq("status", "active")
      .select("booking_id")
      .maybeSingle();
    if (!claimed) continue;
    const ok = await emailGuest(admin, b, STAGE_TEMPLATE[next], "customer_follow_up");
    if (!ok) {
      // Give the stage back so the next run retries.
      await admin.from("booking_follow_ups").update({ stage: row.stage, last_sent_at: row.last_sent_at } as unknown as never).eq("booking_id", row.booking_id);
      report.skipped.push(`${b.booking_reference}: email failed`);
      continue;
    }
    await notifyOwner(b, next);
  }
  return report;
}

/* ------------------------------------------------------------------ */
/* Button taps (callback_data "fu:<action>:<bookingId>")               */
/* ------------------------------------------------------------------ */

export async function handleFollowUpTap(query: CallbackQuery): Promise<void> {
  const answer = (text: string) => telegram("answerCallbackQuery", { callback_query_id: query.id, text, show_alert: text.length > 60 });
  const match = query.data?.match(/^fu:(stop|keep|cancel):([0-9a-f-]{36})$/);
  if (!match) return void (await answer("Unknown button."));
  if (String(query.message?.chat.id) !== process.env.TELEGRAM_CHAT_ID) return void (await answer("Not allowed here."));
  const [, action, bookingId] = match;
  const admin = createAdminClient();
  const who = query.from?.first_name || query.from?.username || "someone";
  const at = new Date(Date.now() + MV_OFFSET_MS).toISOString().slice(11, 16);

  const edit = async (suffix: string) => {
    if (!query.message) return;
    await telegram("editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: `${query.message.text ?? ""}\n\n${suffix}`,
      reply_markup: { inline_keyboard: [] },
    });
  };

  if (action === "stop" || action === "keep") {
    await admin
      .from("booking_follow_ups")
      .update({ status: "stopped", note: `${action} by ${who}`, updated_at: new Date().toISOString() } as unknown as never)
      .eq("booking_id", bookingId);
    await answer(action === "stop" ? "Stopped chasing this guest." : "Kept. No more follow-ups.");
    return void (await edit(`✋ Stopped by ${who} at ${at} (Maldives time). No more follow-ups for this booking.`));
  }

  // Cancel: claim the row so a double tap cancels once.
  const { data: claimed } = await admin
    .from("booking_follow_ups")
    .update({ status: "cancelled", note: `cancelled by ${who}`, updated_at: new Date().toISOString() } as unknown as never)
    .eq("booking_id", bookingId)
    .eq("status", "active")
    .select("booking_id")
    .maybeSingle();
  if (!claimed) return void (await answer("Already handled."));

  const b = await loadBooking(admin, bookingId);
  if (!b) return void (await answer("Booking not found."));
  await admin.from("bookings").update({ status: "cancelled" } as unknown as never).eq("id", bookingId);
  const emailed = await emailGuest(admin, b, "cancelled_no_reply", "customer_cancellation");

  let sheetLine = "";
  if (isSheetConfigured()) {
    try {
      const rows = await markTripSheetRowsCancelled(b.booking_reference);
      sheetLine = rows.length ? `\n📄 Marked Cancelled in the team sheet (row${rows.length > 1 ? "s" : ""} ${rows.join(", ")})` : "\n📄 No rows for this booking found in the team sheet.";
    } catch (err) {
      sheetLine = `\n⚠️ Could not mark the team sheet: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  await answer("Booking cancelled.");
  await edit(`❌ Cancelled by ${who} at ${at} (Maldives time). ${emailed ? "The guest has been told by email." : "⚠️ The cancellation email could not be sent: please tell the guest."}${sheetLine}`);
}

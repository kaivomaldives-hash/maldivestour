import "server-only";

import { sendBookingConfirmedEmail, type TransferBoatDetails } from "@/lib/bookings/notifications";
import { escapeHtml } from "@/lib/notifications/email";
import { addTripSheetRows, isSheetConfigured } from "@/lib/reminders/google-sheet";
import { getSiteUrl } from "@/lib/seo/site";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * One-tap confirmation for new MTG transfer bookings (owner's choice,
 * 1 Dec 2026: customers were lost when replies came late).
 *
 *  1. A new transfer booking is created -> postQuickConfirmCard() posts the
 *     ready confirmation to the booking chat (TELEGRAM_CHAT_ID) with a
 *     "Send confirmation" button and an "Open in admin" link.
 *  2. Tapping Send (Telegram calls /api/telegram/mtg-bot/) ->
 *     handleQuickConfirmTap() fills in the standard boat and captain where
 *     the booking has none, sets it to confirmed and sends the usual
 *     transfer confirmation email (copy to BOOKING_EMAIL_CC).
 *  3. Not tapped after 10 minutes -> nudgeQuickConfirmCards() (run by the
 *     5-minute cron) reminds once.
 *
 * Nothing goes to the customer without the tap. Off unless QUICK_CONFIRM=on.
 *
 * Standard boat (server settings, not in the code):
 *   DEFAULT_BOAT_NAME, DEFAULT_BOAT_SIZE, DEFAULT_BOAT_CONTACT,
 *   DEFAULT_CAPTAIN_NAME, DEFAULT_CAPTAIN_LICENSE, DEFAULT_BOAT_REGISTRATION
 */

const NUDGE_AFTER_MS = 10 * 60 * 1000;
/** The cron also posts cards a creation hook missed, for bookings this recent. */
const CATCH_UP_WINDOW_MS = 6 * 60 * 60 * 1000;

type Admin = ReturnType<typeof createAdminClient>;

interface BookingRow {
  id: string;
  booking_reference: string;
  product_type: string;
  source: string | null;
  status: string;
  customer_name: string;
  customer_email: string;
  customer_phone: string | null;
  customer_whatsapp: string | null;
  origin_location_id: string | null;
  destination_location_id: string | null;
  travel_date: string | null;
  travel_time: string | null;
  return_date: string | null;
  return_time: string | null;
  adults: number;
  children: number;
  infants: number;
  flight_number: string | null;
  special_requests: string | null;
  estimated_price: number | null;
  quoted_price: number | null;
  currency: string;
  payment_note: string | null;
  confirmation_email_sent_at: string | null;
  transfer_outbound_boat_name: string | null;
  transfer_outbound_boat_size: string | null;
  transfer_outbound_boat_contact: string | null;
  transfer_outbound_captain_name: string | null;
  transfer_outbound_captain_license: string | null;
  transfer_outbound_registration_number: string | null;
  transfer_return_boat_name: string | null;
  transfer_return_boat_size: string | null;
  transfer_return_boat_contact: string | null;
  transfer_return_captain_name: string | null;
  transfer_return_captain_license: string | null;
  transfer_return_registration_number: string | null;
}

export interface LoadedBooking extends BookingRow {
  originTitle: string | null;
  destinationTitle: string | null;
}

export function isQuickConfirmOn(): boolean {
  return process.env.QUICK_CONFIRM === "on" && Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID);
}

function defaultBoat(): TransferBoatDetails | null {
  const boatName = process.env.DEFAULT_BOAT_NAME?.trim();
  if (!boatName) return null;
  const get = (key: string) => process.env[key]?.trim() || null;
  return {
    boatName,
    boatSize: get("DEFAULT_BOAT_SIZE"),
    boatContact: get("DEFAULT_BOAT_CONTACT"),
    captainName: get("DEFAULT_CAPTAIN_NAME"),
    captainLicense: get("DEFAULT_CAPTAIN_LICENSE"),
    registrationNumber: get("DEFAULT_BOAT_REGISTRATION"),
  };
}

export async function loadBooking(admin: Admin, id: string): Promise<LoadedBooking | null> {
  const { data, error } = await admin.from("bookings").select("*").eq("id", id).maybeSingle<BookingRow>();
  if (error || !data) return null;
  const ids = [data.origin_location_id, data.destination_location_id].filter((v): v is string => Boolean(v));
  const titles = new Map<string, string>();
  if (ids.length) {
    const { data: nodes } = await admin.from("nodes").select("id, title").in("id", ids).returns<{ id: string; title: string }[]>();
    for (const n of nodes ?? []) titles.set(n.id, n.title);
  }
  return {
    ...data,
    originTitle: (data.origin_location_id && titles.get(data.origin_location_id)) || null,
    destinationTitle: (data.destination_location_id && titles.get(data.destination_location_id)) || null,
  };
}

/* ------------------------------------------------------------------ */
/* Telegram                                                            */
/* ------------------------------------------------------------------ */

export async function telegram<T = unknown>(method: string, body: Record<string, unknown>): Promise<{ ok: boolean; result?: T; error?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; result?: T; description?: string } | null;
    if (!res.ok || !json?.ok) return { ok: false, error: json?.description ?? `Telegram responded ${res.status}` };
    return { ok: true, result: json.result };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Unknown error calling Telegram" };
  }
}

function keyboard(bookingId: string) {
  return {
    inline_keyboard: [
      [{ text: "✅ Send confirmation", callback_data: `qc:send:${bookingId}` }],
      [{ text: "✏️ Change boat or price in admin", url: `${getSiteUrl()}/admin/bookings/${bookingId}` }],
    ],
  };
}

/* ------------------------------------------------------------------ */
/* The card                                                            */
/* ------------------------------------------------------------------ */

const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null);
function shortDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y.slice(2)}`;
}
function mvToday(): string {
  return new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function quickConfirmCardText(b: LoadedBooking, boat: TransferBoatDetails | null): string {
  const line = (label: string, value: string | null | undefined) => `<b>${label}:</b> ${escapeHtml(value || "—")}`;
  const total = b.quoted_price ?? b.estimated_price;
  const guests = [`${b.adults} adult${b.adults === 1 ? "" : "s"}`, b.children ? `${b.children} child${b.children === 1 ? "" : "ren"}` : "", b.infants ? `${b.infants} infant${b.infants === 1 ? "" : "s"}` : ""]
    .filter(Boolean)
    .join(", ");
  const usedBoat: TransferBoatDetails | null = b.transfer_outbound_boat_name
    ? {
        boatName: b.transfer_outbound_boat_name,
        boatSize: b.transfer_outbound_boat_size,
        boatContact: b.transfer_outbound_boat_contact,
        captainName: b.transfer_outbound_captain_name,
        captainLicense: b.transfer_outbound_captain_license,
        registrationNumber: b.transfer_outbound_registration_number,
      }
    : boat;

  const warnings: string[] = [];
  if (!usedBoat) warnings.push("No standard boat set on the server: confirm in admin instead.");
  if (b.travel_date && b.travel_date < mvToday()) warnings.push("The travel date has already passed.");
  if (!b.travel_time) warnings.push("No pickup time given.");
  if (/PRIVATE BOAT/i.test(b.special_requests ?? "")) warnings.push("Private boat requested.");
  if (total == null) warnings.push("No price worked out.");

  return [
    "🆕 <b>New MTG transfer booking</b>: tap Send to confirm it to the guest",
    line("Ref", b.booking_reference),
    line("Route", `${b.originTitle ?? "?"} → ${b.destinationTitle ?? "?"}`),
    line("Date", b.travel_date ? `${shortDate(b.travel_date)}${b.travel_time ? ` at ${hhmm(b.travel_time)}` : ""}` : null),
    b.return_date ? line("Return", `${shortDate(b.return_date)}${b.return_time ? ` at ${hhmm(b.return_time)}` : ""}`) : "",
    line("Guest", b.customer_name),
    line("Email", b.customer_email),
    line("Phone", [b.customer_whatsapp, b.customer_phone && b.customer_phone !== b.customer_whatsapp ? b.customer_phone : null].filter(Boolean).join(", ")),
    line("Guests", guests),
    line("Flight", b.flight_number),
    line("Price", total != null ? `${b.currency} ${total}${b.return_date ? " (round trip)" : ""}, cash USD or USDT` : null),
    line("Boat", usedBoat ? [usedBoat.boatName, usedBoat.boatSize, usedBoat.captainName && `captain ${usedBoat.captainName}`].filter(Boolean).join(", ") : null),
    b.special_requests ? line("Notes", b.special_requests) : "",
    ...warnings.map((w) => `⚠️ ${escapeHtml(w)}`),
  ]
    .filter(Boolean)
    .join("\n");
}

/**
 * Posts the confirm card for a new transfer booking, once. Never throws:
 * the booking is already saved when this runs.
 */
export async function postQuickConfirmCard(bookingId: string): Promise<void> {
  try {
    if (!isQuickConfirmOn()) return;
    const admin = createAdminClient();
    const chatId = process.env.TELEGRAM_CHAT_ID!;

    // Claim first, so the creation hook and the cron never post twice.
    const { data: claim, error: claimError } = await admin
      .from("quick_confirm_cards")
      .insert({ booking_id: bookingId, chat_id: chatId } as unknown as never)
      .select("booking_id")
      .maybeSingle();
    if (claimError || !claim) return;

    const b = await loadBooking(admin, bookingId);
    if (!b || b.product_type !== "transfer_service" || b.status !== "new" || b.confirmation_email_sent_at) {
      await admin.from("quick_confirm_cards").delete().eq("booking_id", bookingId);
      return;
    }

    const sent = await telegram<{ message_id: number }>("sendMessage", {
      chat_id: chatId,
      text: quickConfirmCardText(b, defaultBoat()),
      parse_mode: "HTML",
      disable_web_page_preview: true,
      reply_markup: keyboard(bookingId),
    });
    if (sent.ok && sent.result) {
      await admin.from("quick_confirm_cards").update({ message_id: sent.result.message_id } as unknown as never).eq("booking_id", bookingId);
    } else {
      console.error("[quick-confirm] posting the card failed:", sent.error);
      await admin.from("quick_confirm_cards").delete().eq("booking_id", bookingId);
    }
  } catch (err) {
    console.error("[quick-confirm] postQuickConfirmCard threw:", err instanceof Error ? err.message : String(err));
  }
}

/* ------------------------------------------------------------------ */
/* The tap                                                             */
/* ------------------------------------------------------------------ */

export interface CallbackQuery {
  id: string;
  data?: string;
  from?: { first_name?: string; username?: string };
  message?: { message_id: number; chat: { id: number }; text?: string };
}

function boatColumns(prefix: "outbound" | "return", boat: TransferBoatDetails): Record<string, string | null> {
  return {
    [`transfer_${prefix}_boat_name`]: boat.boatName,
    [`transfer_${prefix}_boat_size`]: boat.boatSize,
    [`transfer_${prefix}_boat_contact`]: boat.boatContact,
    [`transfer_${prefix}_captain_name`]: boat.captainName,
    [`transfer_${prefix}_captain_license`]: boat.captainLicense,
    [`transfer_${prefix}_registration_number`]: boat.registrationNumber,
  };
}

function boatOf(b: BookingRow, prefix: "outbound" | "return"): TransferBoatDetails | null {
  const r = b as unknown as Record<string, string | null>;
  const name = r[`transfer_${prefix}_boat_name`];
  if (!name) return null;
  return {
    boatName: name,
    boatSize: r[`transfer_${prefix}_boat_size`],
    boatContact: r[`transfer_${prefix}_boat_contact`],
    captainName: r[`transfer_${prefix}_captain_name`],
    captainLicense: r[`transfer_${prefix}_captain_license`],
    registrationNumber: r[`transfer_${prefix}_registration_number`],
  };
}

/** d/m/yy without leading zeros, as the team types dates in the sheet. */
function sheetDate(iso: string): string {
  const [y, m, d] = iso.split("-");
  return `${Number(d)}/${Number(m)}/${y.slice(2)}`;
}

/**
 * The confirmed booking as team-sheet rows (A–U): the arrival, and the
 * return as a second row for a round trip. Column H is "Confirm", so the
 * trip reminders pick them up, and the booking reference in P/U stops the
 * same trip from being reminded twice (website booking + sheet row).
 */
export function quickConfirmSheetRows(b: LoadedBooking, outbound: TransferBoatDetails, back: TransferBoatDetails | null): string[][] {
  const total = b.quoted_price ?? b.estimated_price;
  const amount = total != null ? `${b.currency} ${total}${b.return_date ? " return" : ""}` : "";
  const pax = [`${b.adults} adult${b.adults === 1 ? "" : "s"}`, b.children ? `${b.children} child${b.children === 1 ? "" : "ren"}` : "", b.infants ? `${b.infants} infant${b.infants === 1 ? "" : "s"}` : ""]
    .filter(Boolean)
    .join(" + ");
  const phone = b.customer_whatsapp || b.customer_phone || "";
  const firstName = b.customer_name.trim().split(/\s+/)[0] ?? "";
  const contact = [phone, firstName].filter(Boolean).join(" ");
  // The team writes "Airport" for Velana International Airport.
  const place = (title: string | null) => (title && /velana|airport/i.test(title) ? "Airport" : (title ?? ""));
  const from = place(b.originTitle);
  const to = place(b.destinationTitle);
  const row = (date: string, time: string | null, a: string, z: string, flight: string, boat: TransferBoatDetails, remarks: string, amt: string) => [
    "MTG",
    sheetDate(date),
    hhmm(time) ?? "",
    a,
    z,
    "",
    flight,
    "Confirm",
    "",
    "",
    boat.boatName ?? "",
    contact,
    "",
    "",
    "",
    remarks,
    b.customer_name,
    b.customer_email,
    pax,
    amt,
    b.booking_reference,
  ];
  const notes = b.special_requests ? `, ${b.special_requests}` : "";
  const rows: string[][] = [];
  if (b.travel_date) {
    rows.push(row(b.travel_date, b.travel_time, from, to, b.flight_number ?? "", outbound, `${b.booking_reference}, ${pax}, ${amount || "price to confirm"}, website booking${notes}`, amount));
  }
  if (b.return_date) {
    rows.push(
      row(b.return_date, b.return_time, to, from, "", back ?? outbound, `${b.booking_reference}, return of ${b.travel_date ? sheetDate(b.travel_date) : "arrival"}`, "Included in round trip"),
    );
  }
  return rows;
}

export async function handleQuickConfirmTap(query: CallbackQuery): Promise<void> {
  const answer = (text: string) => telegram("answerCallbackQuery", { callback_query_id: query.id, text, show_alert: text.length > 60 });
  const match = query.data?.match(/^qc:send:([0-9a-f-]{36})$/);
  if (!match) return void (await answer("Unknown button."));
  // Only taps from the booking chat count.
  if (String(query.message?.chat.id) !== process.env.TELEGRAM_CHAT_ID) return void (await answer("Not allowed here."));

  const bookingId = match[1];
  const admin = createAdminClient();
  const who = query.from?.first_name || query.from?.username || "someone";

  // Claim the card: a second tap finds it no longer 'posted'.
  const { data: claimed } = await admin
    .from("quick_confirm_cards")
    .update({ status: "sending" } as unknown as never)
    .eq("booking_id", bookingId)
    .in("status", ["posted", "failed"])
    .select("booking_id")
    .maybeSingle();
  if (!claimed) return void (await answer("Already sent or being sent."));

  const fail = async (reason: string) => {
    await admin.from("quick_confirm_cards").update({ status: "failed", error: reason.slice(0, 500) } as unknown as never).eq("booking_id", bookingId);
    await answer(`Not sent: ${reason}`);
  };

  const b = await loadBooking(admin, bookingId);
  if (!b) return fail("booking not found.");
  if (b.confirmation_email_sent_at) {
    await admin.from("quick_confirm_cards").update({ status: "sent" } as unknown as never).eq("booking_id", bookingId);
    return void (await answer("This booking was already confirmed."));
  }
  if (b.status === "cancelled") return fail("the booking is cancelled.");

  const standard = defaultBoat();
  const outbound = boatOf(b, "outbound") ?? standard;
  const back = b.return_date ? (boatOf(b, "return") ?? outbound) : null;
  if (!outbound) return fail("no standard boat is set on the server. Confirm it in admin.");

  const previousStatus = b.status;
  const update: Record<string, unknown> = { status: "confirmed" };
  if (!b.transfer_outbound_boat_name) Object.assign(update, boatColumns("outbound", outbound));
  if (back && !b.transfer_return_boat_name) Object.assign(update, boatColumns("return", back));
  const { error: updateError } = await admin.from("bookings").update(update as unknown as never).eq("id", bookingId);
  if (updateError) return fail(updateError.message);

  await sendBookingConfirmedEmail({
    bookingId: b.id,
    bookingReference: b.booking_reference,
    customerName: b.customer_name,
    customerEmail: b.customer_email,
    productTitle: b.originTitle && b.destinationTitle ? `${b.originTitle} to ${b.destinationTitle}` : "Transfer",
    originTitle: b.originTitle,
    destinationTitle: b.destinationTitle,
    travelDate: b.travel_date,
    travelTime: hhmm(b.travel_time),
    source: "transfer",
    returnDate: b.return_date,
    returnTime: hhmm(b.return_time),
    quotedPrice: b.quoted_price,
    estimatedPrice: b.estimated_price,
    currency: b.currency,
    paymentNote: b.payment_note,
    outboundBoat: outbound,
    returnBoat: back,
  });

  // sendBookingConfirmedEmail never throws; it marks success on the booking.
  const { data: after } = await admin.from("bookings").select("confirmation_email_sent_at").eq("id", bookingId).maybeSingle<{ confirmation_email_sent_at: string | null }>();
  if (!after?.confirmation_email_sent_at) {
    await admin.from("bookings").update({ status: previousStatus } as unknown as never).eq("id", bookingId);
    return fail("the email could not be sent. Try again, or confirm in admin.");
  }

  const nowIso = new Date().toISOString();
  await admin.from("quick_confirm_cards").update({ status: "sent", sent_at: nowIso, sent_by: who, error: null } as unknown as never).eq("booking_id", bookingId);
  await answer("Confirmation sent ✅");

  // Record the trip in the team sheet (owner's request, 1 Dec 2026).
  let sheetLine: string;
  if (!isSheetConfigured()) {
    sheetLine = "⚠️ Not added to the team sheet: the sheet is not connected.";
  } else {
    try {
      const rows = quickConfirmSheetRows(b, outbound, back);
      const rowNumbers = await addTripSheetRows(rows);
      sheetLine = `📄 Added to the team sheet in date order (row${rowNumbers.length > 1 ? "s" : ""} ${rowNumbers.join(" and ")})`;
    } catch (err) {
      sheetLine = `⚠️ Not added to the team sheet: ${err instanceof Error ? err.message : String(err)}. Please add it by hand.`;
    }
  }

  if (query.message) {
    const at = new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString().slice(11, 16);
    await telegram("editMessageText", {
      chat_id: query.message.chat.id,
      message_id: query.message.message_id,
      text: `${quickConfirmCardText(b, outbound)}\n\n✅ <b>Confirmation sent</b> by ${escapeHtml(who)} at ${at} (Maldives time)\n${escapeHtml(sheetLine)}`,
      parse_mode: "HTML",
      disable_web_page_preview: true,
    });
  }
}

/* ------------------------------------------------------------------ */
/* Cron: catch up and nudge                                            */
/* ------------------------------------------------------------------ */

export async function runQuickConfirmChecks(): Promise<{ posted: number; nudged: number }> {
  const report = { posted: 0, nudged: 0 };
  if (!isQuickConfirmOn()) return report;
  const admin = createAdminClient();

  // Cards a creation hook missed (e.g. Telegram was down for a moment).
  const since = new Date(Date.now() - CATCH_UP_WINDOW_MS).toISOString();
  const { data: recent } = await admin
    .from("bookings")
    .select("id")
    .eq("status", "new")
    .eq("product_type", "transfer_service")
    .is("confirmation_email_sent_at", null)
    .gte("created_at", since)
    .returns<{ id: string }[]>();
  const recentIds = (recent ?? []).map((r) => r.id);
  if (recentIds.length) {
    const { data: carded } = await admin.from("quick_confirm_cards").select("booking_id").in("booking_id", recentIds).returns<{ booking_id: string }[]>();
    const have = new Set((carded ?? []).map((c) => c.booking_id));
    for (const id of recentIds.filter((id) => !have.has(id))) {
      await postQuickConfirmCard(id);
      report.posted++;
    }
  }

  // One reminder 10 minutes after a card nobody tapped.
  const before = new Date(Date.now() - NUDGE_AFTER_MS).toISOString();
  const { data: waiting } = await admin
    .from("quick_confirm_cards")
    .select("booking_id, chat_id, message_id")
    .eq("status", "posted")
    .is("nudged_at", null)
    .lte("posted_at", before)
    .returns<{ booking_id: string; chat_id: string; message_id: number | null }[]>();
  for (const card of waiting ?? []) {
    const { data: b } = await admin.from("bookings").select("status, booking_reference, customer_name").eq("id", card.booking_id).maybeSingle<{ status: string; booking_reference: string; customer_name: string }>();
    await admin.from("quick_confirm_cards").update({ nudged_at: new Date().toISOString() } as unknown as never).eq("booking_id", card.booking_id);
    if (!b || b.status !== "new") continue;
    await telegram("sendMessage", {
      chat_id: card.chat_id,
      text: `⏰ <b>${escapeHtml(b.booking_reference)}</b> (${escapeHtml(b.customer_name)}) is still not confirmed. The guest is waiting: tap Send above.`,
      parse_mode: "HTML",
      ...(card.message_id ? { reply_parameters: { message_id: card.message_id, allow_sending_without_reply: true } } : {}),
      reply_markup: keyboard(card.booking_id),
    });
    report.nudged++;
  }
  return report;
}

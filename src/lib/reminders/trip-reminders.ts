import "server-only";

import { airportTrip, boatPhotoHtml, signboardPhotoHtml } from "@/lib/bookings/email-photos";
import { privateBoatOffer, privateBoatOfferHtml } from "@/lib/bookings/private-boat-offer";
import { transferPaymentText } from "@/lib/bookings/transfer-price";
import { renderEmail } from "@/lib/email-templates/repository";
import { escapeHtml, sendResendEmail } from "@/lib/notifications/email";
import { isSheetConfigured, readTripSheetRows } from "@/lib/reminders/google-sheet";
import { seaForecast } from "@/lib/reminders/sea-forecast";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Automatic reminders for confirmed MTG (maldivestour.guide) transfers.
 * The team group also gets maldives-transfers.com (MST) trips from the team
 * sheet, labelled MST (owner's choice, 1 Dec 2026). Guest emails only ever
 * go to MTG website bookings.
 *
 * Where trips come from (owner's choice, 27 Nov 2026: both):
 *   - website bookings: transfer bookings with status "confirmed";
 *   - the team Google Sheet "Male Atoll Activities", Sheet1: rows whose
 *     status (column H) is "Confirm". Rows for MTG or MST (column A, or an
 *     MST-xxxxxx reference) are used; rows for other companies (Chill...)
 *     are skipped, and so are rows that repeat a website booking's reference.
 *
 * What goes out, all in Maldives time (UTC+5):
 *   - Team Telegram group (TELEGRAM_TRANSFER_CHAT_ID): the day before the
 *     trip (from 09:00), 2 hours before and 1 hour before.
 *   - Guest email (website bookings only, the sheet has no emails): the day
 *     before the trip (from 09:00), with the USD cash / USDT reminder. Only
 *     when TRIP_REMINDER_GUEST_EMAILS=on, so nothing reaches a customer
 *     until the owner switches it on.
 *
 * Each reminder goes out once: it is claimed in `trip_reminders` (unique
 * per trip and kind) before sending; a failed send gives the claim back so
 * the next run, a few minutes later, tries again while still in time.
 * A reminder whose moment has passed (e.g. a trip confirmed 90 minutes
 * before) is skipped, never sent late.
 */

const MV_OFFSET_MS = 5 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
/** The day-before reminders go out from this hour (Maldives time). */
const DAY_BEFORE_FROM_HOUR = 9;

export type ReminderKind = "team_day_before" | "team_2h" | "team_1h" | "guest_day_before";

export interface Trip {
  source: "booking" | "sheet";
  /** Which business the trip belongs to: MTG, or MST (maldives-transfers.com). */
  brand: "MTG" | "MST";
  key: string;
  bookingId: string | null;
  reference: string | null;
  /** YYYY-MM-DD, Maldives date. */
  date: string;
  /** HH:MM, Maldives time, or null when not known. */
  time: string | null;
  from: string;
  to: string;
  guestName: string | null;
  guestCount: string | null;
  /** What to collect / payment status, for the team. */
  payment: string | null;
  flight: string | null;
  boat: string | null;
  boatContact: string | null;
  contact: string | null;
  /** Shown to the team only (sheet rows never get guest emails). */
  email: string | null;
  phone: string | null;
  /** The other half of a round trip, e.g. { label: "Return", text: "06/12/26 08:00, Anantara Dhigu → Airport" }. */
  otherLeg: { label: "Return" | "Arrival"; text: string } | null;
  notes: string | null;
  guestEmail: string | null;
  guestFirstName: string | null;
  paymentText: string | null;
}

export interface DueReminder {
  kind: ReminderKind;
  trip: Trip;
}

export interface RunReport {
  now: string;
  dryRun: boolean;
  bookingsChecked: number;
  sheetRowsChecked: number;
  sheetError: string | null;
  due: Array<{ kind: ReminderKind; source: string; date: string; time: string | null; route: string; guest: string | null }>;
  sent: number;
  alreadySent: number;
  failed: Array<{ kind: ReminderKind; route: string; error: string }>;
  notConfigured: string[];
}

/* ------------------------------------------------------------------ */
/* Dates and times                                                     */
/* ------------------------------------------------------------------ */

/** Maldives calendar date (YYYY-MM-DD) and hour for a moment. */
export function mvParts(at: Date): { date: string; hour: number } {
  const local = new Date(at.getTime() + MV_OFFSET_MS);
  return { date: local.toISOString().slice(0, 10), hour: local.getUTCHours() };
}

function addDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The trip's start as a real moment, or null without a time. */
export function tripStart(trip: Pick<Trip, "date" | "time">): Date | null {
  if (!trip.time) return null;
  const [h, m] = trip.time.split(":").map(Number);
  const [y, mo, d] = trip.date.split("-").map(Number);
  return new Date(Date.UTC(y, mo - 1, d, h, m) - MV_OFFSET_MS);
}

/** 29/11/26, matching the confirmation emails and the team sheet. */
export function shortDate(isoDate: string): string {
  const [y, m, d] = isoDate.split("-");
  return `${d}/${m}/${y.slice(2)}`;
}

/** d/m/yy or d/m/yyyy (the sheet's column B) to YYYY-MM-DD. */
export function parseSheetDate(value: string): string | null {
  const m = value.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const iso = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  // Reject impossible dates like 31/2.
  return new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) === iso ? iso : null;
}

/** "9:00", "14:30", "9.30", "10:25 AM", "6 PM" to HH:MM; null if unreadable. */
export function parseSheetTime(value: string): string | null {
  const m = value.trim().match(/^(\d{1,2})(?:[:.](\d{2}))?(?::\d{2})?\s*([ap])?\.?\s*m?\.?$/i);
  if (!m) return null;
  let hour = Number(m[1]);
  const minute = m[2] ? Number(m[2]) : 0;
  const ampm = m[3]?.toLowerCase();
  if (!m[2] && !ampm) return null; // a bare number is not a time
  if (ampm === "p" && hour < 12) hour += 12;
  if (ampm === "a" && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
}

/* ------------------------------------------------------------------ */
/* Which reminders are due                                             */
/* ------------------------------------------------------------------ */

export function dueKinds(trip: Trip, now: Date): ReminderKind[] {
  const kinds: ReminderKind[] = [];
  const { date: today, hour } = mvParts(now);
  const start = tripStart(trip);
  if (start && now >= start) return kinds;

  if (trip.date === addDays(today, 1) && hour >= DAY_BEFORE_FROM_HOUR) {
    kinds.push("team_day_before");
    if (trip.guestEmail) kinds.push("guest_day_before");
  }
  if (start) {
    const left = start.getTime() - now.getTime();
    if (left <= 2 * HOUR_MS && left > HOUR_MS) kinds.push("team_2h");
    if (left <= HOUR_MS && left > 0) kinds.push("team_1h");
  }
  return kinds;
}

/* ------------------------------------------------------------------ */
/* Website bookings                                                    */
/* ------------------------------------------------------------------ */

interface BookingRow {
  id: string;
  booking_reference: string;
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
  quoted_price: number | null;
  estimated_price: number | null;
  currency: string | null;
  transfer_outbound_boat_name: string | null;
  transfer_outbound_boat_contact: string | null;
  transfer_return_boat_name: string | null;
  transfer_return_boat_contact: string | null;
}

function guestCountText(adults: number, children: number, infants: number): string {
  const parts = [`${adults} adult${adults === 1 ? "" : "s"}`];
  if (children) parts.push(`${children} child${children === 1 ? "" : "ren"}`);
  if (infants) parts.push(`${infants} infant${infants === 1 ? "" : "s"}`);
  return parts.join(", ");
}

/** 14:30:00 -> 14:30. A saved time of 00:00 means "no time given", so it is treated as unknown. */
function hhmm(time: string | null): string | null {
  const t = time ? time.slice(0, 5) : null;
  return t && t !== "00:00" ? t : null;
}

/** RICHMOND -> Richmond (guests often type their name in capitals). */
function properCase(name: string): string {
  return name === name.toUpperCase() ? name.toLowerCase().replace(/(^|[\s'-])(\p{L})/gu, (_m, a: string, b: string) => a + b.toUpperCase()) : name;
}

async function loadBookingTrips(admin: ReturnType<typeof createAdminClient>, dates: string[]): Promise<Trip[]> {
  const list = dates.join(",");
  const { data, error } = await admin
    .from("bookings")
    .select(
      "id, booking_reference, customer_name, customer_email, customer_phone, customer_whatsapp, origin_location_id, destination_location_id, travel_date, travel_time, return_date, return_time, adults, children, infants, flight_number, special_requests, quoted_price, estimated_price, currency, transfer_outbound_boat_name, transfer_outbound_boat_contact, transfer_return_boat_name, transfer_return_boat_contact",
    )
    .eq("status", "confirmed")
    .eq("product_type", "transfer_service")
    .or(`travel_date.in.(${list}),return_date.in.(${list})`)
    .returns<BookingRow[]>();
  if (error) throw new Error(`Reading bookings failed: ${error.message}`);
  const rows = data ?? [];

  const locationIds = [...new Set(rows.flatMap((r) => [r.origin_location_id, r.destination_location_id]).filter((v): v is string => Boolean(v)))];
  const titles = new Map<string, string>();
  if (locationIds.length) {
    const { data: nodes } = await admin.from("nodes").select("id, title").in("id", locationIds).returns<{ id: string; title: string }[]>();
    for (const n of nodes ?? []) titles.set(n.id, n.title);
  }

  const trips: Trip[] = [];
  for (const r of rows) {
    const origin = (r.origin_location_id && titles.get(r.origin_location_id)) || "Pickup to be confirmed";
    const destination = (r.destination_location_id && titles.get(r.destination_location_id)) || "Drop-off to be confirmed";
    const contact = [r.customer_whatsapp && `WhatsApp ${r.customer_whatsapp}`, r.customer_phone && r.customer_phone !== r.customer_whatsapp ? r.customer_phone : null]
      .filter(Boolean)
      .join(", ") || null;
    const roundTrip = Boolean(r.return_date);
    const total = r.quoted_price ?? r.estimated_price ?? null;
    const common = {
      source: "booking" as const,
      brand: "MTG" as const,
      bookingId: r.id,
      reference: r.booking_reference,
      guestName: properCase(r.customer_name),
      guestCount: guestCountText(r.adults, r.children, r.infants),
      payment: total != null ? `${r.currency ?? "USD"} ${total}${roundTrip ? " (round trip)" : ""}, cash USD or USDT` : null,
      contact,
      email: r.customer_email || null,
      phone: [r.customer_whatsapp, r.customer_phone && r.customer_phone !== r.customer_whatsapp ? r.customer_phone : null].filter(Boolean).join(", ") || null,
      notes: r.special_requests,
      guestEmail: r.customer_email || null,
      guestFirstName: properCase(r.customer_name.trim().split(/\s+/)[0] || r.customer_name),
      paymentText: transferPaymentText(total, r.currency ?? "USD", roundTrip),
    };
    if (r.travel_date) {
      trips.push({
        ...common,
        key: `${r.id}:outbound`,
        date: r.travel_date,
        time: hhmm(r.travel_time),
        from: origin,
        to: destination,
        flight: r.flight_number,
        boat: r.transfer_outbound_boat_name,
        boatContact: r.transfer_outbound_boat_contact,
        otherLeg: r.return_date
          ? { label: "Return", text: `${shortDate(r.return_date)}${r.return_time ? ` ${hhmm(r.return_time)}` : ""}, ${destination} → ${origin}` }
          : null,
      });
    }
    if (r.return_date) {
      trips.push({
        ...common,
        key: `${r.id}:return`,
        date: r.return_date,
        time: hhmm(r.return_time),
        from: destination,
        to: origin,
        flight: null,
        boat: r.transfer_return_boat_name ?? r.transfer_outbound_boat_name,
        boatContact: r.transfer_return_boat_contact ?? r.transfer_outbound_boat_contact,
        otherLeg: r.travel_date
          ? { label: "Arrival", text: `${shortDate(r.travel_date)}${r.travel_time ? ` ${hhmm(r.travel_time)}` : ""}, ${origin} → ${destination}` }
          : null,
      });
    }
  }
  return trips.filter((t) => dates.includes(t.date));
}

/* ------------------------------------------------------------------ */
/* Team Google Sheet                                                   */
/* ------------------------------------------------------------------ */

const cell = (row: string[], index: number) => (row[index] ?? "").replace(/\s+/g, " ").trim();

function contactEmail(contact: string | null): string | null {
  return contact?.match(/[^\s()<>,;]+@[^\s()<>,;]+\.[a-z]{2,}/i)?.[0] ?? null;
}

/** The phone number in column L, e.g. "971 55 494 0873" from "971 55 494 0873 Benjamin". */
function contactPhone(contact: string | null): string | null {
  const m = contact?.replace(/\S+@\S+/g, " ").match(/\+?\d[\d\s\-()]{5,}\d/);
  return m ? m[0].trim() : null;
}

/** Who a sheet row is for: the phone digits, else the first word of the name. */
function contactKey(contact: string): string | null {
  const digits = (contactPhone(contact) ?? "").replace(/\D/g, "");
  if (digits.length >= 7) return digits;
  const word = contact.replace(/\S+@\S+/g, " ").match(/[A-Za-zÀ-ÿ]{3,}/)?.[0];
  return word ? word.toLowerCase() : null;
}

const placeKey = (place: string) => place.toLowerCase().replace(/[^a-z0-9]/g, "");
function samePlace(a: string, b: string): boolean {
  const x = placeKey(a);
  const y = placeKey(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x) || (x.length >= 6 && y.length >= 6 && x.slice(0, 6) === y.slice(0, 6));
}

/**
 * The other half of a round trip in the sheet: a row for the same guest
 * (same phone, or same name) going the opposite way, the nearest one
 * within 60 days after (the return) or before (the arrival).
 */
export function findSheetOtherLeg(trip: Trip, rows: string[][]): Trip["otherLeg"] {
  const key = trip.contact ? contactKey(trip.contact) : null;
  if (!key) return null;
  const tripDay = new Date(`${trip.date}T00:00:00Z`).getTime();
  let best: { gap: number; label: "Return" | "Arrival"; text: string } | null = null;
  for (const row of rows) {
    const date = parseSheetDate(cell(row, 1));
    const from = cell(row, 3);
    const to = cell(row, 4);
    const contact = cell(row, 11);
    if (!date || !contact || contactKey(contact) !== key) continue;
    if (!samePlace(from, trip.to) || !samePlace(to, trip.from)) continue;
    const gapDays = (new Date(`${date}T00:00:00Z`).getTime() - tripDay) / 86_400_000;
    if (gapDays === 0 || Math.abs(gapDays) > 60) continue;
    const time = parseSheetTime(cell(row, 2));
    const candidate = {
      gap: Math.abs(gapDays),
      label: gapDays > 0 ? ("Return" as const) : ("Arrival" as const),
      text: `${shortDate(date)}${time ? ` ${time}` : ""}, ${from} → ${to}`,
    };
    if (!best || candidate.gap < best.gap) best = candidate;
  }
  return best ? { label: best.label, text: best.text } : null;
}

/** Sheet1 columns: A company, B date, C time, D from, E to, G flight note,
 * H status, I payment, K boat, L contact, P remarks, and (from 1 Dec 2026)
 * Q guest name, R email, S pax, T amount, U booking ref. */
export function sheetRowToTrip(row: string[], dates: string[], bookingRefs: string[]): Trip | null {
  const company = cell(row, 0).toUpperCase();
  if (company && company !== "MTG" && company !== "MST") return null;
  const allText = row.join(" ");
  const mstRef = allText.match(/\bMST-\d+/i)?.[0]?.toUpperCase() ?? null;
  const brand: Trip["brand"] = company === "MST" || mstRef ? "MST" : "MTG";
  if (bookingRefs.some((ref) => allText.includes(ref))) return null;
  if (!/^confirm/i.test(cell(row, 7))) return null;

  const date = parseSheetDate(cell(row, 1));
  if (!date || !dates.includes(date)) return null;
  const from = cell(row, 3);
  const to = cell(row, 4);
  if (!from && !to) return null;

  const time = parseSheetTime(cell(row, 2));
  const contact = cell(row, 11) || null;
  const remarks = cell(row, 15) || null;
  const flight = cell(row, 6) || null;
  const count = `${remarks ?? ""} ${flight ?? ""}`.match(/(\d+)\s*(pax|adults?|people|persons?|guests?)\b/i);
  // A name written after the phone number in column L, e.g. "33 758795635 Triki".
  const nameInContact = contact
    ?.replace(/\S+@\S+/g, " ")
    .replace(/[+\d()\-.·\s]+/g, " ")
    .trim();
  const remarkParts = (remarks ?? "").split(/[,;]/).map((p) => p.trim()).filter(Boolean);
  // A name in the remarks, e.g. "Guilherme Ramos x4".
  const nameInRemarks = remarkParts.map((p) => p.match(/^([A-Za-zÀ-ÿ'.-]+(?: [A-Za-zÀ-ÿ'.-]+)+)\s*x\s*\d+$/)?.[1]).find(Boolean);
  // Payment: column I, plus remarks such as "330 cash", "PAID", "260 return".
  const paymentParts = [cell(row, 8), ...remarkParts.filter((p) => !/^MST-/i.test(p) && /\b(paid|cash|usdt|usd|eur)\b|\$|\b\d+\s*(return|one way)\b|\b\d{2,5}\b(?!\s*(pax|adults?|kids?|child|children|infants?)\b)/i.test(p))];
  const guessedPayment = [...new Set(paymentParts.filter(Boolean))].join(", ") || null;
  // Columns Q–U (added 1 Dec 2026) win over anything guessed from L and P.
  const sheetName = cell(row, 16) || null;
  const sheetEmail = cell(row, 17) || null;
  const sheetPax = cell(row, 18) || null;
  const sheetAmount = cell(row, 19) || null;
  const sheetRef = cell(row, 20) || null;

  return {
    source: "sheet",
    brand,
    key: [date, time ?? cell(row, 2), from, to, contact ?? ""].join("|").toLowerCase(),
    bookingId: null,
    reference: sheetRef ?? mstRef,
    date,
    time,
    from: from || "—",
    to: to || "—",
    guestName: sheetName ?? nameInRemarks ?? (nameInContact && /[a-z]/i.test(nameInContact) ? nameInContact : null),
    guestCount:
      (sheetPax && /^\d+$/.test(sheetPax) ? `${sheetPax} pax` : sheetPax) ??
      remarkParts.find((p) => /\d+\s*(adults?|pax|kids?|child|children|people|persons?|guests?)\b/i.test(p)) ??
      (count ? `${count[1]} ${count[2].toLowerCase()}` : null) ??
      remarkParts.map((p) => p.match(/\sx\s*(\d+)$/i)?.[1]).filter(Boolean).map((n) => `${n} guests`)[0] ??
      null,
    payment: sheetAmount ?? guessedPayment,
    flight,
    boat: cell(row, 10) || null,
    boatContact: null,
    contact,
    email: sheetEmail ?? contactEmail(contact),
    phone: contactPhone(contact),
    otherLeg: null,
    notes: remarks,
    guestEmail: null,
    guestFirstName: null,
    paymentText: null,
  };
}

/* ------------------------------------------------------------------ */
/* Sending                                                             */
/* ------------------------------------------------------------------ */

const TEAM_HEADINGS: Record<Exclude<ReminderKind, "guest_day_before">, string> = {
  team_day_before: "🗓 Transfer TOMORROW",
  team_2h: "⏰ Transfer in 2 HOURS",
  team_1h: "🚤 Transfer in 1 HOUR",
};

export function teamMessage(kind: Exclude<ReminderKind, "guest_day_before">, trip: Trip): string {
  const line = (label: string, value: string | null) => `<b>${label}:</b> ${escapeHtml(value || "—")}`;
  return [
    `<b>${trip.brand} · ${TEAM_HEADINGS[kind]}</b>`,
    line("Date", shortDate(trip.date)),
    line("Time", trip.time ?? "to be confirmed"),
    line("From", trip.from),
    line("To", trip.to),
    line("Guest", trip.guestName),
    line("Guests", trip.guestCount),
    line("Flight", trip.flight),
    line("Boat", [trip.boat, trip.boatContact].filter(Boolean).join(", ") || null),
    line("Contact", trip.contact),
    trip.email && !trip.contact?.includes(trip.email) ? line("Email", trip.email) : "",
    trip.payment ? line("Amount", trip.payment) : "",
    trip.otherLeg ? line(trip.otherLeg.label === "Return" ? "Return trip" : "Arrival trip", trip.otherLeg.text) : "",
    trip.reference ? line("Ref", trip.reference) : "",
    trip.notes ? line("Notes", trip.notes) : "",
    trip.source === "sheet" ? `<i>${trip.brand} · from the team sheet</i>` : "<i>MTG · website booking</i>",
  ]
    .filter(Boolean)
    .join("\n");
}

async function sendTelegram(chatId: string, text: string): Promise<{ ok: boolean; error?: string }> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { ok: false, error: "TELEGRAM_BOT_TOKEN is not configured" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    if (!res.ok || body?.ok === false) return { ok: false, error: body?.description ?? `Telegram responded ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Unknown error calling Telegram" };
  }
}

export async function guestEmail(trip: Trip): Promise<{ subject: string; html: string }> {
  const lines: Array<[string, string | null]> = [
    ["Date and Time", `${shortDate(trip.date)}${trip.time ? ` at ${trip.time}` : " (pickup time to be confirmed)"}`],
    ["Guests", trip.guestCount],
    ["Flight", trip.flight],
    ["Boat Name", trip.boat],
    ["Boat contact number", trip.boatContact],
  ];
  const tripDetails = `<p><strong>${escapeHtml(`${trip.from} to ${trip.to}`)}</strong><br/>
    ${lines
      .filter(([, v]) => v)
      .map(([label, v]) => `<strong>${label}:</strong> ${escapeHtml(v as string)}<br/>`)
      .join("\n    ")}</p>`;
  // Tomorrow's sea forecast: a plain line when calm, a highlighted warning
  // with the private-boat offer when choppy or rough.
  const [sea, offer] = await Promise.all([seaForecast(trip.date), trip.bookingId ? privateBoatOffer(trip.bookingId) : Promise.resolve(null)]);
  let seaBlock = "";
  if (sea?.level === "calm") {
    seaBlock = `<p><strong>Sea forecast for ${escapeHtml(shortDate(trip.date))}:</strong> calm (${escapeHtml(sea.summary)}).</p>`;
  } else if (sea) {
    const offerText = privateBoatOfferHtml(offer, escapeHtml);
    seaBlock = `<div style="background:#fff4e5;border-left:4px solid #e08a00;padding:10px 14px;margin:12px 0"><p style="margin:0 0 6px"><strong>⚠ Sea forecast for ${escapeHtml(shortDate(trip.date))}: ${sea.level === "rough" ? "rough sea expected" : "choppy sea expected"}</strong> (${escapeHtml(sea.summary)}). The boat can be bumpy and some guests may feel uncomfortable, especially children and anyone prone to sea sickness.</p>${offerText ? `<p style="margin:0">${offerText}</p>` : ""}</div>`;
  }
  return renderEmail(
    "transfer_reminder",
    {
      first_name: trip.guestFirstName,
      customer_name: trip.guestName,
      reference: trip.reference,
      route: `${trip.from} to ${trip.to}`,
    },
    {
      trip_details: tripDetails + seaBlock + boatPhotoHtml(trip.boat) + (airportTrip(trip.from) ? signboardPhotoHtml() : ""),
      payment: trip.paymentText ? `<p><strong>${escapeHtml(trip.paymentText)}</strong></p>` : "",
    },
  );
}

async function deliver(admin: ReturnType<typeof createAdminClient>, kind: ReminderKind, trip: Trip, teamChatId: string): Promise<{ ok: boolean; error?: string }> {
  if (kind !== "guest_day_before") {
    let text = teamMessage(kind, trip);
    const sea = await seaForecast(trip.date);
    if (sea && sea.level !== "calm") {
      text += `\n<b>${sea.level === "rough" ? "⚠ ROUGH SEA" : "⚠ Choppy sea"}:</b> ${escapeHtml(sea.summary)}. Tell the guest, and offer the private 15-seater boat.`;
    }
    return sendTelegram(teamChatId, text);
  }

  const email = await guestEmail(trip);
  // A copy goes to the team inbox (TRIP_REMINDER_CC_EMAIL, comma-separated).
  const cc = (process.env.TRIP_REMINDER_CC_EMAIL ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter((e) => e && e.toLowerCase() !== trip.guestEmail!.toLowerCase());
  const result = await sendResendEmail(trip.guestEmail!, email.subject, email.html, { cc });
  if (trip.bookingId) {
    const nowIso = new Date().toISOString();
    const { error } = await admin.from("booking_notifications").insert({
      booking_id: trip.bookingId,
      notification_type: "customer_reminder",
      recipient_email: trip.guestEmail,
      status: result.ok ? "sent" : "failed",
      provider_message_id: result.providerMessageId ?? null,
      error_message: result.ok ? null : (result.error ?? null),
      sent_at: result.ok ? nowIso : null,
    } as unknown as never);
    if (error) console.error("[reminders] failed to record booking_notifications row:", error.message);
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* One run                                                             */
/* ------------------------------------------------------------------ */

/** Confirmed trips on the given dates: website bookings plus the team sheet, merged. */
export async function collectTrips(
  admin: ReturnType<typeof createAdminClient>,
  dates: string[],
): Promise<{ bookingTrips: Trip[]; sheetTrips: Trip[]; sheetRowsChecked: number; sheetError: string | null }> {
  const bookingTrips = await loadBookingTrips(admin, dates);
  const bookingRefs = [...new Set(bookingTrips.map((t) => t.reference).filter((v): v is string => Boolean(v)))];

  let sheetTrips: Trip[] = [];
  let sheetRowsChecked = 0;
  let sheetError: string | null = null;
  if (isSheetConfigured()) {
    try {
      const rows = await readTripSheetRows();
      sheetRowsChecked = rows.length;
      const seen = new Set<string>();
      for (const row of rows) {
        const trip = sheetRowToTrip(row, dates, bookingRefs);
        if (trip && !seen.has(trip.key)) {
          seen.add(trip.key);
          trip.otherLeg = findSheetOtherLeg(trip, rows);
          sheetTrips.push(trip);
        }
      }
    } catch (err) {
      sheetError = err instanceof Error ? err.message : String(err);
      sheetTrips = [];
    }
  }

  // A sheet row typed in by hand without the booking reference (same day,
  // same phone number) is the same trip as the website booking: show the
  // booking's full details once, and take the time from the sheet when the
  // booking only has a placeholder 00:00.
  const lastDigits = (v: string | null | undefined) => (v ?? "").replace(/\D/g, "").slice(-8);
  sheetTrips = sheetTrips.filter((s) => {
    const sKey = lastDigits(contactPhone(s.contact));
    if (sKey.length < 7) return true;
    const match = bookingTrips.find(
      (b) => b.date === s.date && (b.phone ?? "").split(",").some((p) => lastDigits(p) === sKey) && samePlace(b.from, s.from) && samePlace(b.to, s.to),
    );
    if (!match) return true;
    if ((!match.time || match.time === "00:00") && s.time) match.time = s.time;
    return false;
  });
  return { bookingTrips, sheetTrips, sheetRowsChecked, sheetError };
}

export async function runTripReminders(options: { now?: Date; dryRun?: boolean } = {}): Promise<RunReport> {
  const now = options.now ?? new Date();
  const dryRun = Boolean(options.dryRun);
  const admin = createAdminClient();
  const today = mvParts(now).date;
  const dates = [today, addDays(today, 1)];

  const teamChatId = process.env.TELEGRAM_TRANSFER_CHAT_ID ?? "";
  const guestEmailsOn = process.env.TRIP_REMINDER_GUEST_EMAILS === "on";
  const notConfigured: string[] = [];
  if (!teamChatId) notConfigured.push("TELEGRAM_TRANSFER_CHAT_ID (team group reminders are off)");
  if (!process.env.TELEGRAM_BOT_TOKEN) notConfigured.push("TELEGRAM_BOT_TOKEN");
  if (!guestEmailsOn) notConfigured.push("TRIP_REMINDER_GUEST_EMAILS=on (guest emails are off)");
  if (!isSheetConfigured()) notConfigured.push("GOOGLE_SERVICE_ACCOUNT_EMAIL/GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY (team sheet is not read)");

  const { bookingTrips, sheetTrips, sheetRowsChecked, sheetError } = await collectTrips(admin, dates);

  const due: DueReminder[] = [];
  for (const trip of [...bookingTrips, ...sheetTrips]) {
    for (const kind of dueKinds(trip, now)) {
      if (kind === "guest_day_before" ? guestEmailsOn : Boolean(teamChatId && process.env.TELEGRAM_BOT_TOKEN)) due.push({ kind, trip });
    }
  }

  const report: RunReport = {
    now: now.toISOString(),
    dryRun,
    bookingsChecked: bookingTrips.length,
    sheetRowsChecked,
    sheetError,
    due: due.map(({ kind, trip }) => ({ kind, source: trip.source, date: trip.date, time: trip.time, route: `${trip.from} → ${trip.to}`, guest: trip.guestName })),
    sent: 0,
    alreadySent: 0,
    failed: [],
    notConfigured,
  };
  if (dryRun) return report;

  for (const { kind, trip } of due) {
    const start = tripStart(trip);
    const { data: claim, error: claimError } = await admin
      .from("trip_reminders")
      .insert({
        trip_source: trip.source,
        trip_key: trip.key,
        kind,
        booking_id: trip.bookingId,
        trip_at: start?.toISOString() ?? null,
        summary: `${shortDate(trip.date)} ${trip.time ?? ""} ${trip.from} → ${trip.to}`.slice(0, 300),
      } as unknown as never)
      .select("id")
      .maybeSingle<{ id: string }>();
    if (claimError) {
      if (claimError.code === "23505") report.alreadySent++;
      else report.failed.push({ kind, route: `${trip.from} → ${trip.to}`, error: claimError.message });
      continue;
    }
    if (!claim) continue;

    let result: { ok: boolean; error?: string };
    try {
      result = await deliver(admin, kind, trip, teamChatId);
    } catch (err) {
      result = { ok: false, error: err instanceof Error ? err.message : String(err) };
    }

    if (result.ok) {
      report.sent++;
      await admin.from("trip_reminders").update({ status: "sent", sent_at: new Date().toISOString() } as unknown as never).eq("id", claim.id);
    } else {
      report.failed.push({ kind, route: `${trip.from} → ${trip.to}`, error: result.error ?? "unknown error" });
      // Give the claim back so the next run can try again while still in time.
      await admin.from("trip_reminders").delete().eq("id", claim.id);
    }
  }
  return report;
}

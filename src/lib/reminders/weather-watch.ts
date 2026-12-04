import "server-only";

import { privateBoatOffer, privateBoatOfferHtml } from "@/lib/bookings/private-boat-offer";
import { renderEmail } from "@/lib/email-templates/repository";
import { escapeHtml, sendResendEmail } from "@/lib/notifications/email";
import { seaForecast, type SeaForecast } from "@/lib/reminders/sea-forecast";
import { collectTrips, mvParts, shortDate, tripStart, type Trip } from "@/lib/reminders/trip-reminders";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * Same-day weather watch, run by the 5-minute cron when WEATHER_WATCH=on.
 *
 * Two sources: our own sea forecast (src/lib/reminders/sea-forecast.ts) and
 * the Maldives Meteorological Service's public alerts (white, yellow, orange,
 * red). They combine into one level:
 *   0 calm, 1 choppy (or a Yellow alert), 2 rough (or an Orange alert),
 *   3 severe (a Red alert).
 * At the first check of the day the sea-only level is saved as the baseline
 * (guests were already warned about it the day before). After that, whenever
 * the level goes above both the baseline and what a trip was last told, each
 * guest whose trip has not started yet gets an immediate weather email, and
 * the team group gets one Telegram message. Each level is announced once.
 */

const MET_BASE = "https://interlink.meteorology.gov.mv/api";
const ALERT_RANK: Record<string, { name: string; rank: number }> = {
  "red-alert": { name: "Red", rank: 4 },
  "orange-alert": { name: "Orange", rank: 3 },
  "yellow-alert": { name: "Yellow", rank: 2 },
  "white-alert": { name: "White", rank: 1 },
  "green-alert": { name: "Green", rank: 0 },
};

interface MetAlertInfo {
  name: string;
  rank: number;
  text: string;
}
interface MetForecastInfo {
  sea: string | null;
  waves: string | null;
  advisory: string | null;
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { cache: "no-store", headers: { "User-Agent": "Mozilla/5.0" }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

const textOf = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The highest-ranked current alert (white to red), with a short description. */
async function metAlert(): Promise<MetAlertInfo | null> {
  try {
    const data = (await getJson(`${MET_BASE}/dashboard`)) as { alerts?: Array<Record<string, unknown>>; allAlerts?: Array<Record<string, unknown>> };
    const alerts = [...(data.alerts ?? []), ...(data.allAlerts ?? [])];
    let best: MetAlertInfo | null = null;
    for (const a of alerts) {
      const info = ALERT_RANK[textOf(a.level)] ?? { name: "White", rank: 1 };
      const text = [a.title, a.headline, a.event, a.name, a.description, a.message, a.text].map(textOf).find(Boolean) ?? "";
      if (!best || info.rank > best.rank) best = { ...info, text: text.slice(0, 280) };
    }
    return best && best.rank >= 1 ? best : null;
  } catch {
    return null;
  }
}

/** The Met Service's own forecast for Hulhulé (Malé airport). */
async function metForecast(): Promise<MetForecastInfo | null> {
  try {
    const data = (await getJson(`${MET_BASE}/general`)) as { forecasts?: Array<{ en?: Record<string, unknown> }> };
    const en = data.forecasts?.[0]?.en;
    if (!en) return null;
    const advisory = textOf(en.advisory);
    return { sea: textOf(en.sea) || null, waves: textOf(en.wave_height) || null, advisory: advisory && !/^nil\.?$/i.test(advisory) ? advisory : null };
  } catch {
    return null;
  }
}

export interface WeatherNow {
  /** Sea forecast only: 0 calm, 1 choppy, 2 rough. */
  seaLevel: 0 | 1 | 2;
  /** Sea forecast and Met Service alerts together, 0 to 3. */
  level: 0 | 1 | 2 | 3;
  alert: MetAlertInfo | null;
  sea: SeaForecast | null;
  met: MetForecastInfo | null;
}

export async function weatherNow(date: string): Promise<WeatherNow> {
  const [sea, alert, met] = await Promise.all([seaForecast(date), metAlert(), metForecast()]);
  const seaLevel = (sea?.level === "rough" ? 2 : sea?.level === "choppy" ? 1 : 0) as 0 | 1 | 2;
  const alertLevel = alert ? (alert.rank >= 4 ? 3 : alert.rank === 3 ? 2 : alert.rank === 2 ? 1 : 0) : 0;
  return { seaLevel, level: Math.max(seaLevel, alertLevel) as 0 | 1 | 2 | 3, alert, sea, met };
}

/** One plain sentence about the conditions, shared by the email and the team message. */
function conditionsText(w: WeatherNow): string {
  const parts: string[] = [];
  if (w.alert && w.alert.rank >= 2) parts.push(`The Maldives Meteorological Service has issued a ${w.alert.name} alert${w.alert.text ? `: ${w.alert.text}` : ""}`);
  if (w.sea) parts.push(`forecast ${w.sea.summary}`);
  if (w.met?.sea) parts.push(`Met Service sea forecast: ${w.met.sea.replace(/\.$/, "")}${w.met.waves ? `, waves ${w.met.waves.replace(/\.$/, "")}` : ""}`);
  if (w.met?.advisory) parts.push(`advisory: ${w.met.advisory.replace(/\.$/, "")}`);
  return parts.join(". ") + (parts.length ? "." : "");
}

const LEVEL_LABEL = ["calm", "choppy", "rough", "severe"] as const;
const LEVEL_STYLE = [
  "background:#eef7ee;border-left:4px solid #3a9d4a",
  "background:#fff8e1;border-left:4px solid #e6b800",
  "background:#fff4e5;border-left:4px solid #e08a00",
  "background:#fdecea;border-left:4px solid #d32f2f",
] as const;

function noticeHtml(w: WeatherNow, offerText: string): string {
  const head =
    w.level >= 3
      ? "Weather alert for today: severe conditions"
      : w.level === 2
        ? "Weather update for today: the sea is rough"
        : "Weather update for today: the sea is choppy";
  const advice =
    w.level >= 3
      ? "We will not operate during a Red alert. Our team will contact you about your transfer, and you do not need to do anything now."
      : "The boat can be bumpy, and some guests may feel uncomfortable, especially children and anyone prone to sea sickness.";
  return `<div style="${LEVEL_STYLE[w.level]};padding:10px 14px;margin:12px 0"><p style="margin:0 0 6px"><strong>${escapeHtml(head)}.</strong> ${escapeHtml(conditionsText(w))}</p><p style="margin:0 0 ${offerText ? "6px" : "0"}">${escapeHtml(advice)}</p>${offerText && w.level < 3 ? `<p style="margin:0">${offerText}</p>` : ""}</div>`;
}

function tripBlock(trip: Trip): string {
  const lines: Array<[string, string | null]> = [
    ["Date and Time", `${shortDate(trip.date)}${trip.time ? ` at ${trip.time}` : ""}`],
    ["Boat Name", trip.boat],
    ["Boat contact number", trip.boatContact],
  ];
  return `<p><strong>${escapeHtml(`${trip.from} to ${trip.to}`)}</strong><br/>${lines
    .filter(([, v]) => v)
    .map(([label, v]) => `<strong>${label}:</strong> ${escapeHtml(v as string)}<br/>`)
    .join("")}</p>`;
}

export interface WeatherWatchReport {
  enabled: boolean;
  level: number | null;
  baseline: number | null;
  emailed: string[];
  telegram: boolean;
  failed: string[];
}

export async function runWeatherWatch(options: { now?: Date; dryRun?: boolean } = {}): Promise<WeatherWatchReport> {
  const report: WeatherWatchReport = { enabled: false, level: null, baseline: null, emailed: [], telegram: false, failed: [] };
  if (process.env.WEATHER_WATCH !== "on") return report;
  report.enabled = true;
  const now = options.now ?? new Date();
  const dryRun = Boolean(options.dryRun);
  const today = mvParts(now).date;
  const admin = createAdminClient();

  const weather = await weatherNow(today);
  report.level = weather.level;

  // Baseline: the sea-only level at the first check of the day.
  const baselineKey = `baseline:${today}`;
  const { data: baselineRow } = await admin.from("weather_notices").select("level").eq("trip_key", baselineKey).maybeSingle<{ level: number }>();
  let baseline = baselineRow?.level;
  if (baseline === undefined) {
    baseline = weather.seaLevel;
    if (!dryRun) await admin.from("weather_notices").insert({ trip_key: baselineKey, level: baseline } as unknown as never);
  }
  report.baseline = baseline;
  if (weather.level <= baseline) return report;

  const { bookingTrips, sheetTrips } = await collectTrips(admin, [today]);
  const upcoming = [...bookingTrips, ...sheetTrips].filter((t) => {
    const start = tripStart(t);
    return t.date === today && (!start || start.getTime() > now.getTime());
  });
  const cc = (process.env.TRIP_REMINDER_CC_EMAIL ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  const affected: Trip[] = [];

  for (const trip of upcoming) {
    const { data: last } = await admin.from("weather_notices").select("level").eq("trip_key", trip.key).order("level", { ascending: false }).limit(1).maybeSingle<{ level: number }>();
    if (weather.level <= Math.max(baseline, last?.level ?? 0)) continue;
    affected.push(trip);
    if (dryRun) {
      report.emailed.push(`${trip.reference ?? trip.key} (dry)`);
      continue;
    }
    const { error: claimError } = await admin.from("weather_notices").insert({ trip_key: trip.key, level: weather.level } as unknown as never);
    if (claimError) continue; // already announced at this level

    if (trip.source !== "booking" || !trip.guestEmail) continue;
    try {
      const offer = weather.level < 3 && trip.bookingId ? await privateBoatOffer(trip.bookingId) : null;
      const email = await renderEmail(
        "weather_update",
        { first_name: trip.guestFirstName, customer_name: trip.guestName, reference: trip.reference, route: `${trip.from} to ${trip.to}` },
        { trip_details: tripBlock(trip), weather_notice: noticeHtml(weather, privateBoatOfferHtml(offer, escapeHtml)) },
      );
      const result = await sendResendEmail(trip.guestEmail, email.subject, email.html, { cc: cc.filter((e) => e.toLowerCase() !== trip.guestEmail!.toLowerCase()) });
      if (trip.bookingId) {
        await admin.from("booking_notifications").insert({
          booking_id: trip.bookingId,
          notification_type: "customer_reminder",
          recipient_email: trip.guestEmail,
          status: result.ok ? "sent" : "failed",
          provider_message_id: result.providerMessageId ?? null,
          error_message: result.ok ? null : (result.error ?? null),
          sent_at: result.ok ? new Date().toISOString() : null,
        } as unknown as never);
      }
      if (result.ok) report.emailed.push(trip.reference ?? trip.key);
      else {
        report.failed.push(`${trip.reference ?? trip.key}: ${result.error ?? "send failed"}`);
        await admin.from("weather_notices").delete().eq("trip_key", trip.key).eq("level", weather.level); // try again next run
      }
    } catch (err) {
      report.failed.push(`${trip.reference ?? trip.key}: ${err instanceof Error ? err.message : String(err)}`);
      await admin.from("weather_notices").delete().eq("trip_key", trip.key).eq("level", weather.level);
    }
  }

  // One team message per day and level, listing the trips still to run.
  const chatId = process.env.TELEGRAM_TRANSFER_CHAT_ID;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (affected.length && chatId && token && !dryRun) {
    const { error: teamClaim } = await admin.from("weather_notices").insert({ trip_key: `team:${today}`, level: weather.level } as unknown as never);
    if (!teamClaim) {
      const head = weather.level >= 3 ? "🔴 WEATHER ALERT (Red)" : weather.level === 2 ? "🟠 ROUGH SEA update" : "🟡 Choppy sea update";
      const list = affected.map((t) => `• ${t.brand} ${t.time ?? "?"} ${escapeHtml(t.from)} → ${escapeHtml(t.to)}${t.guestName ? ` (${escapeHtml(t.guestName)})` : ""}`).join("\n");
      const text = `<b>${head}</b> — ${LEVEL_LABEL[weather.level]}\n${escapeHtml(conditionsText(weather))}\n\nTrips still to run today:\n${list}\n\nWebsite guests were emailed. Please WhatsApp the MST and sheet guests, and offer the private 15-seater boat.`;
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
      }).catch(() => null);
      report.telegram = Boolean(res?.ok);
      if (!res?.ok) await admin.from("weather_notices").delete().eq("trip_key", `team:${today}`).eq("level", weather.level);
    }
  }
  return report;
}

const AIRPORT = /airport|velana|hulhul/i;

/**
 * Departure check: 6 hours before any trip that ends at the airport, when the
 * sea is rough (level 2) or worse, the team group gets one Telegram message to
 * ask the guest for an earlier time (bad weather makes the crossing slower).
 * Trips added later than 6 hours ahead are checked at the next run. Sent once
 * per trip and weather level.
 */
export async function runDepartureWeather(options: { now?: Date; dryRun?: boolean } = {}): Promise<{ alerted: string[] }> {
  const out = { alerted: [] as string[] };
  if (process.env.WEATHER_WATCH !== "on") return out;
  const now = options.now ?? new Date();
  const chatId = process.env.TELEGRAM_TRANSFER_CHAT_ID;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!chatId || !token) return out;

  const today = mvParts(now).date;
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  const tomorrow = d.toISOString().slice(0, 10);

  const admin = createAdminClient();
  const { bookingTrips, sheetTrips } = await collectTrips(admin, [today, tomorrow]);
  const SIX_HOURS = 6 * 3600_000;
  const departures = [...bookingTrips, ...sheetTrips].filter((t) => {
    const start = tripStart(t);
    if (!start || !AIRPORT.test(t.to)) return false;
    return start.getTime() > now.getTime() && start.getTime() - now.getTime() <= SIX_HOURS;
  });

  for (const trip of departures) {
    const weather = await weatherNow(trip.date);
    if (weather.level < 2) continue;
    const key = `depart:${trip.key}`;
    const { data: last } = await admin.from("weather_notices").select("level").eq("trip_key", key).order("level", { ascending: false }).limit(1).maybeSingle<{ level: number }>();
    if (last && last.level >= weather.level) continue;
    if (options.dryRun) {
      out.alerted.push(`${trip.reference ?? trip.key} (dry)`);
      continue;
    }
    const { error: claim } = await admin.from("weather_notices").insert({ trip_key: key, level: weather.level } as unknown as never);
    if (claim) continue;

    const head = weather.level >= 3 ? "🔴 SEVERE WEATHER" : "🟠 ROUGH SEA";
    const lines = [
      `<b>${head} — departure at ${trip.time}</b>`,
      `${trip.brand} ${shortDate(trip.date)} ${trip.time}: ${escapeHtml(trip.from)} → ${escapeHtml(trip.to)}`,
      `Guest: ${escapeHtml(trip.guestName ?? "—")}${trip.guestCount ? ` · ${escapeHtml(trip.guestCount)}` : ""}`,
      `Flight: ${escapeHtml(trip.flight ?? "—")}`,
      `Contact: ${escapeHtml(trip.phone ?? trip.contact ?? "—")}${trip.email ? ` · ${escapeHtml(trip.email)}` : ""}`,
      ``,
      escapeHtml(conditionsText(weather)),
      ``,
      `The crossing will take longer than usual. Please ask the guest to leave earlier (about 30–60 min) so they reach the airport in time, and offer the private 15-seater boat.`,
    ];
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: lines.join("\n"), parse_mode: "HTML", disable_web_page_preview: true }),
    }).catch(() => null);
    if (res?.ok) out.alerted.push(trip.reference ?? trip.key);
    else await admin.from("weather_notices").delete().eq("trip_key", key).eq("level", weather.level);
  }
  return out;
}

/**
 * The day-before weather message for the team group: from 09:00 Maldives time
 * (with the day-before reminders), once per day, when there are trips
 * tomorrow. Tomorrow's sea forecast, the Met Service alerts and forecast, and
 * the trips that will run.
 */
export async function runDayBeforeWeather(options: { now?: Date; dryRun?: boolean } = {}): Promise<{ sent: boolean; date: string | null }> {
  if (process.env.WEATHER_WATCH !== "on") return { sent: false, date: null };
  const now = options.now ?? new Date();
  const { date: today, hour } = mvParts(now);
  if (hour < 9) return { sent: false, date: null };
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  const tomorrow = d.toISOString().slice(0, 10);

  const chatId = process.env.TELEGRAM_TRANSFER_CHAT_ID;
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!chatId || !token) return { sent: false, date: tomorrow };

  const admin = createAdminClient();
  const { bookingTrips, sheetTrips } = await collectTrips(admin, [tomorrow]);
  const trips = [...bookingTrips, ...sheetTrips].filter((t) => t.date === tomorrow).sort((a, b) => (a.time ?? "99").localeCompare(b.time ?? "99"));
  if (!trips.length) return { sent: false, date: tomorrow };
  if (options.dryRun) return { sent: false, date: tomorrow };

  const { error: claim } = await admin.from("weather_notices").insert({ trip_key: `daybefore:${tomorrow}`, level: 0 } as unknown as never);
  if (claim) return { sent: false, date: tomorrow };

  const weather = await weatherNow(tomorrow);
  const head = weather.level >= 3 ? "🔴" : weather.level === 2 ? "🟠" : weather.level === 1 ? "🟡" : "🟢";
  const list = trips.map((t) => `• ${t.brand} ${t.time ?? "?"} ${escapeHtml(t.from)} → ${escapeHtml(t.to)}${t.guestName ? ` (${escapeHtml(t.guestName)})` : ""}`).join("\n");
  const advice =
    weather.level >= 2
      ? "Warn the guests and offer the private 15-seater boat."
      : weather.level === 1
        ? "Choppy sea: mention the 15-seater boat if a guest asks."
        : "No weather action needed.";
  const text = `<b>${head} Weather for tomorrow ${shortDate(tomorrow)}</b> — ${LEVEL_LABEL[weather.level]}\n${weather.sea || weather.alert || weather.met ? escapeHtml(conditionsText(weather)) : "Forecast not available."}\n\nTrips tomorrow:\n${list}\n\n${advice}`;
  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true }),
  }).catch(() => null);
  if (!res?.ok) {
    await admin.from("weather_notices").delete().eq("trip_key", `daybefore:${tomorrow}`).eq("level", 0);
    return { sent: false, date: tomorrow };
  }
  return { sent: true, date: tomorrow };
}

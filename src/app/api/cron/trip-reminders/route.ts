import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { runFollowUps } from "@/lib/bookings/follow-ups";
import { runQuickConfirmChecks } from "@/lib/bookings/quick-confirm";
import { runAutoThankYous } from "@/lib/bookings/thank-you-auto";
import { runTripReminders } from "@/lib/reminders/trip-reminders";
import { runDayBeforeWeather, runDepartureWeather, runWeatherWatch } from "@/lib/reminders/weather-watch";

/**
 * Called every 5 minutes by the server's cron (deploy/scripts/trip-reminders.sh)
 * to send due trip reminders. Protected by CRON_SECRET:
 *   curl -X POST -H "Authorization: Bearer $CRON_SECRET" http://127.0.0.1:3000/api/cron/trip-reminders/
 *
 * ?dry=1    shows what is due right now without sending or marking anything.
 * ?chats=1  lists the Telegram groups the bot has seen recently, to find the
 *           team group's chat id during setup (send any message in the group first).
 */
export const dynamic = "force-dynamic";

function authorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function listTelegramChats() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return { error: "TELEGRAM_BOT_TOKEN is not configured" };
  const res = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, { cache: "no-store" });
  const body = (await res.json().catch(() => null)) as {
    ok?: boolean;
    description?: string;
    result?: Array<Record<string, { chat?: { id: number; title?: string; type?: string } } | undefined>>;
  } | null;
  if (!body?.ok) return { error: body?.description ?? `Telegram responded ${res.status}` };
  const chats = new Map<number, { id: number; title: string; type: string }>();
  for (const update of body.result ?? []) {
    for (const value of Object.values(update)) {
      const chat = typeof value === "object" && value ? value.chat : undefined;
      if (chat && chat.type !== "private") chats.set(chat.id, { id: chat.id, title: chat.title ?? "", type: chat.type ?? "" });
    }
  }
  return { chats: [...chats.values()] };
}

export async function POST(request: Request) {
  if (!authorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { searchParams } = new URL(request.url);

  if (searchParams.get("chats") === "1") return NextResponse.json(await listTelegramChats());

  try {
    const dryRun = searchParams.get("dry") === "1";
    const report = await runTripReminders({ dryRun });
    // Same 5-minute tick: post missed one-tap confirm cards, nudge untapped ones.
    const quickConfirm = dryRun ? null : await runQuickConfirmChecks().catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    const followUps = await runFollowUps({ dryRun }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    const thankYou = await runAutoThankYous({ dryRun }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    const weather = await runWeatherWatch({ dryRun }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    const weatherDayBefore = await runDayBeforeWeather({ dryRun }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    const weatherDeparture = await runDepartureWeather({ dryRun }).catch((err: unknown) => ({ error: err instanceof Error ? err.message : String(err) }));
    return NextResponse.json({ ...report, quickConfirm, followUps, thankYou, weather, weatherDayBefore, weatherDeparture });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("[reminders] run failed:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

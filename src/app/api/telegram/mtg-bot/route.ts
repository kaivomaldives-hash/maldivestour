import { timingSafeEqual } from "node:crypto";

import { NextResponse } from "next/server";

import { handleFollowUpTap } from "@/lib/bookings/follow-ups";
import { handleQuickConfirmTap } from "@/lib/bookings/quick-confirm";

/**
 * Telegram calls this when someone taps a button on a bot message
 * (setWebhook with secret_token = TELEGRAM_WEBHOOK_SECRET, allowed_updates
 * ["callback_query"]; see deploy/README.md "One-tap booking confirmation").
 * Telegram only needs a 200 back; any problem is shown on the button.
 */
export const dynamic = "force-dynamic";

function fromTelegram(request: Request): boolean {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = Buffer.from(request.headers.get("x-telegram-bot-api-secret-token") ?? "");
  const want = Buffer.from(secret);
  return given.length === want.length && timingSafeEqual(given, want);
}

export async function POST(request: Request) {
  if (!fromTelegram(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const update = (await request.json().catch(() => null)) as { callback_query?: Parameters<typeof handleQuickConfirmTap>[0] } | null;
  if (update?.callback_query) {
    try {
      const query = update.callback_query;
      if (query.data?.startsWith("fu:")) await handleFollowUpTap(query);
      else await handleQuickConfirmTap(query);
    } catch (err) {
      console.error("[telegram] button handling failed:", err instanceof Error ? err.message : String(err));
    }
  }
  return NextResponse.json({ ok: true });
}

import "server-only";

import { privateBoatPrice } from "@/lib/bookings/transfer-price";
import { getSiteUrl } from "@/lib/seo/site";
import { createAdminClient } from "@/lib/supabase/admin";

/**
 * The private (15-seater) boat offer shown in confirmation and reminder
 * emails: PRIVATE_BOAT_MULTIPLIER x the route's shared adult price, per boat,
 * one way, the same figure the route page shows. Null when the booking is
 * already a private boat, or the route has no shared price.
 */
export interface PrivateBoatOffer {
  price: number;
  currency: string;
  routeUrl: string | null;
}

export async function privateBoatOffer(bookingId: string): Promise<PrivateBoatOffer | null> {
  try {
    const admin = createAdminClient();
    const { data: booking } = await admin
      .from("bookings")
      .select("transfer_service_id, special_requests")
      .eq("id", bookingId)
      .maybeSingle<{ transfer_service_id: string | null; special_requests: string | null }>();
    if (!booking?.transfer_service_id) return null;
    if (/private boat/i.test(booking.special_requests ?? "")) return null;

    const { data: service } = await admin
      .from("transfer_services")
      .select("price, currency, shared_or_private, route_id")
      .eq("id", booking.transfer_service_id)
      .maybeSingle<{ price: number | null; currency: string | null; shared_or_private: string | null; route_id: string }>();
    if (!service || service.price == null || service.shared_or_private === "private") return null;

    const { data: node } = await admin.from("nodes").select("slug").eq("id", service.route_id).maybeSingle<{ slug: string }>();
    return {
      price: privateBoatPrice(Number(service.price)),
      currency: service.currency ?? "USD",
      routeUrl: node ? `${getSiteUrl()}/maldives/transfers/${node.slug}/` : null,
    };
  } catch {
    return null;
  }
}

/** The one-paragraph offer: what the larger boat is, its price, how to ask. */
export function privateBoatOfferHtml(offer: PrivateBoatOffer | null, escape: (s: string) => string): string {
  if (!offer) return "";
  const link = offer.routeUrl ? ` (<a href="${escape(offer.routeUrl)}">see the private boat on our website</a>)` : "";
  return `A larger, more stable private 15-seater boat, just for your group, is available for ${escape(offer.currency)} ${offer.price} per boat, one way${link}. Reply to this email or WhatsApp us and we will arrange it.`;
}

/**
 * Google Analytics 4 / Google Ads events. Everything here is a no-op
 * unless the matching build-time ID is set (NEXT_PUBLIC_GA_ID for GA4,
 * NEXT_PUBLIC_GADS_ID + NEXT_PUBLIC_GADS_CONVERSION_LABEL for an Ads
 * conversion), and unless the gtag script actually loaded
 * (src/components/analytics/site-analytics.tsx).
 */

export const GA_ID = process.env.NEXT_PUBLIC_GA_ID || "";
export const GADS_ID = process.env.NEXT_PUBLIC_GADS_ID || "";
export const GADS_CONVERSION_LABEL = process.env.NEXT_PUBLIC_GADS_CONVERSION_LABEL || "";

type GtagParams = Record<string, string | number | boolean | undefined>;

declare global {
  interface Window {
    gtag?: (...args: unknown[]) => void;
  }
}

export function trackEvent(name: string, params: GtagParams = {}): void {
  if (typeof window === "undefined" || !window.gtag) return;
  window.gtag("event", name, params);
}

/**
 * A submitted booking request: a GA4 `booking_request` event, plus a
 * Google Ads conversion when that is switched on.
 */
export function trackBookingRequest(details: { route: string; value: number | null; currency: string; source: "transfer" | "inquiry" }): void {
  const value = details.value && details.value > 0 ? details.value : undefined;
  trackEvent("booking_request", { route: details.route, value, currency: details.currency, booking_type: details.source });
  if (GADS_ID && GADS_CONVERSION_LABEL) {
    trackEvent("conversion", { send_to: `${GADS_ID}/${GADS_CONVERSION_LABEL}`, value, currency: details.currency });
  }
}

/**
 * First-touch booking attribution: where a visitor first came from
 * (referrer, landing page, UTM tags, Google Ads click id). Captured once,
 * on the first page view, kept in the visitor's own browser (first-party
 * localStorage, never sent anywhere until they submit a booking request),
 * and attached to every booking/inquiry so admin can see which channel
 * brought it. A later visit only fills in a gclid if the first one had
 * none, so a paid click after an organic first visit still counts for
 * Google Ads.
 *
 * Browser-only module (touches window/localStorage); every function is a
 * safe no-op on the server or when storage is blocked.
 */

export interface BookingAttribution {
  referrer: string | null;
  landingPage: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  gclid: string | null;
  firstSeenAt: string | null;
}

const STORAGE_KEY = "mtg_first_touch";
const MAX_LEN = 500;

function clip(value: string | null | undefined): string | null {
  const v = (value ?? "").trim();
  return v ? v.slice(0, MAX_LEN) : null;
}

function read(): BookingAttribution | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as BookingAttribution) : null;
  } catch {
    return null;
  }
}

function write(value: BookingAttribution) {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(value));
  } catch {
    // storage blocked (private mode etc.) — attribution is best-effort
  }
}

/** Only an outside referrer is a "source"; our own pages are not. */
function externalReferrer(): string | null {
  try {
    if (!document.referrer) return null;
    const ref = new URL(document.referrer);
    return ref.host === window.location.host ? null : clip(document.referrer);
  } catch {
    return null;
  }
}

/** Call on every page view; records the first touch once. */
export function captureFirstTouch(): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const gclid = clip(params.get("gclid"));
  const existing = read();

  if (existing) {
    if (gclid && !existing.gclid) write({ ...existing, gclid });
    return;
  }

  write({
    referrer: externalReferrer(),
    landingPage: clip(window.location.pathname + window.location.search),
    utmSource: clip(params.get("utm_source")),
    utmMedium: clip(params.get("utm_medium")),
    utmCampaign: clip(params.get("utm_campaign")),
    gclid,
    firstSeenAt: new Date().toISOString(),
  });
}

/** The stored first touch, to send with a booking request. */
export function getAttribution(): BookingAttribution | null {
  if (typeof window === "undefined") return null;
  return read();
}

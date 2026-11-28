"use client";

import Script from "next/script";
import { useEffect } from "react";

import { captureFirstTouch } from "@/lib/analytics/attribution";
import { GA_ID, GADS_ID, trackEvent } from "@/lib/analytics/gtag";

/**
 * Sitewide, once in the root layout:
 * - records the visitor's first-touch source (always on, first-party only);
 * - loads Google's gtag.js only when a GA4 or Google Ads ID is set at build
 *   time, so with no IDs nothing third-party is added to the page;
 * - sends `whatsapp_click` / `phone_click` events for any WhatsApp or tel:
 *   link anywhere on the site (one delegated listener, no per-link wiring).
 */
export function SiteAnalytics() {
  useEffect(() => {
    captureFirstTouch();

    function onClick(event: MouseEvent) {
      const link = (event.target as Element | null)?.closest?.("a[href]");
      if (!link) return;
      const href = link.getAttribute("href") ?? "";
      const page = window.location.pathname;
      if (/^https?:\/\/(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com)\//i.test(href) || href.startsWith("whatsapp:")) {
        trackEvent("whatsapp_click", { page });
      } else if (href.startsWith("tel:")) {
        trackEvent("phone_click", { page });
      }
    }
    document.addEventListener("click", onClick, { capture: true });
    return () => document.removeEventListener("click", onClick, { capture: true });
  }, []);

  const primaryId = GA_ID || GADS_ID;
  if (!primaryId) return null;

  const configs = [GA_ID, GADS_ID].filter(Boolean).map((id) => `gtag('config', ${JSON.stringify(id)});`).join("\n");

  return (
    <>
      <Script src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(primaryId)}`} strategy="afterInteractive" />
      <Script id="gtag-init" strategy="afterInteractive">
        {`window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
window.gtag = gtag;
gtag('js', new Date());
${configs}`}
      </Script>
    </>
  );
}

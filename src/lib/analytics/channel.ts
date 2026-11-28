/**
 * A short, human label for where a booking came from, from its stored
 * first-touch fields — e.g. "Google Ads", "Google search", "facebook /
 * social", "tripadvisor.com", "Direct". Null when nothing was recorded
 * (older bookings, or storage blocked in the visitor's browser).
 */
export function describeChannel(source: {
  referrer: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  gclid: string | null;
  landingPage: string | null;
}): string | null {
  const { referrer, utmSource, utmMedium, gclid, landingPage } = source;
  if (gclid || /^(cpc|ppc|paid)/i.test(utmMedium ?? "")) return "Google Ads";
  if (utmSource) return utmMedium ? `${utmSource} / ${utmMedium}` : utmSource;
  if (referrer) {
    let host = "";
    try {
      host = new URL(referrer).hostname.replace(/^www\./, "");
    } catch {
      return referrer.slice(0, 60);
    }
    if (/(^|\.)google\./.test(host)) return "Google search";
    if (/(^|\.)bing\.com$/.test(host)) return "Bing search";
    if (/(^|\.)(duckduckgo|yahoo|yandex|baidu|ecosia)\./.test(host)) return `${host} (search)`;
    if (/(^|\.)(facebook|fb|instagram|tiktok|youtube|pinterest|linkedin|t)\.(com|co|me)$/.test(host) || host === "l.facebook.com" || host === "lm.facebook.com")
      return `${host} (social)`;
    if (/chatgpt\.com|openai\.com|perplexity\.ai|gemini\.google|claude\.ai|copilot\.microsoft/.test(host)) return `${host} (AI)`;
    return host;
  }
  if (landingPage) return "Direct";
  return null;
}

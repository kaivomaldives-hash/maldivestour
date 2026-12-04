/**
 * Every email whose wording staff can edit in Admin -> Email Templates.
 * The text here is the built-in default; a saved version in the
 * `email_templates` table replaces it. Pure data, safe for client code.
 */

import { buttonHtml, type TemplateValues } from "@/lib/email-templates/render";

export type EmailTemplateKey =
  | "booking_request"
  | "booking_confirmed"
  | "transfer_confirmed"
  | "booking_thank_you"
  | "transfer_reminder"
  | "follow_up_first"
  | "follow_up_second"
  | "follow_up_final"
  | "weather_update"
  | "cancelled_no_reply"
  | "holiday_confirmed"
  | "auth_confirmation"
  | "auth_recovery"
  | "auth_invite";

export interface PlaceholderDef {
  name: string;
  description: string;
  /** Ready-made HTML (details table, buttons): put it on its own line. */
  block?: boolean;
}

export interface EmailTemplateDef {
  key: EmailTemplateKey;
  name: string;
  description: string;
  group: "Bookings" | "Accounts";
  /** Null when the subject is fixed on the server (sign-in emails). */
  defaultSubject: string | null;
  fixedSubject?: string;
  defaultBody: string;
  placeholders: PlaceholderDef[];
  /** Example values for the preview and test emails. */
  sample: TemplateValues;
  sampleBlocks: Record<string, string>;
}

const CONTACT = `For reservations or changes, contact our reservation team: contact@maldivestour.guide or WhatsApp +960 779 4332.`;

const SAMPLE_DETAILS = `<p><strong>Reference:</strong> MTG-2026-000123<br/><strong>Product:</strong> Velana International Airport to Club Med Kani Maldives<br/>Requested date: 2026-12-20<br/><strong>Guests:</strong> 2 adults</p><p>Estimated total: USD 220 (2 adults × USD 110)</p>`;

const FOLLOW_UP_SAMPLE_TRIP = `<p><strong>Velana International Airport to Club Med Kani Maldives</strong><br/><strong>Date and Time:</strong> 20/12/26 at 14:30<br/><strong>Guests:</strong> 2 adults<br/><strong>Booking reference:</strong> MTG-2026-000123</p>`;
const FOLLOW_UP_PLACEHOLDERS: PlaceholderDef[] = [
  { name: "first_name", description: "Customer's first name" },
  { name: "customer_name", description: "Customer's full name" },
  { name: "reference", description: "Booking reference" },
  { name: "route", description: "e.g. Velana International Airport to Club Med Kani Maldives" },
  { name: "trip_details", description: "Route, date and time, guests and reference", block: true },
];
const FOLLOW_UP_SAMPLE = { first_name: "Anna", customer_name: "Anna Smith", reference: "MTG-2026-000123", route: "Velana International Airport to Club Med Kani Maldives" };
const FOLLOW_UP_SIGN_OFF = `Thank you,
Reservation Team, Maldives Tour Guide

> +960 779 4332
contact@maldivestour.guide
https://maldivestour.guide/`;

/** The emails sent when a guest has not answered a confirmation (see src/lib/bookings/follow-ups.ts). */
const FOLLOW_UP_TEMPLATES: EmailTemplateDef[] = [
  {
    key: "follow_up_first",
    name: "No reply: first follow-up (6 hours)",
    description: "Sent automatically 6 hours after a confirmation email if the guest has not replied.",
    group: "Bookings",
    defaultSubject: "Please confirm your transfer — {{reference}}",
    defaultBody: `Dear {{first_name}},

We sent you the confirmation for your transfer a few hours ago and have not heard back yet. Please reply to this email, or WhatsApp us on +960 779 4332, to say that you have seen it and that the details are correct.

{{trip_details}}

${FOLLOW_UP_SIGN_OFF}`,
    placeholders: FOLLOW_UP_PLACEHOLDERS,
    sample: FOLLOW_UP_SAMPLE,
    sampleBlocks: { trip_details: FOLLOW_UP_SAMPLE_TRIP },
  },
  {
    key: "follow_up_second",
    name: "No reply: second follow-up (12 hours)",
    description: "Sent automatically 12 hours after a confirmation email if the guest has still not replied.",
    group: "Bookings",
    defaultSubject: "Reminder: please confirm your transfer — {{reference}}",
    defaultBody: `Dear {{first_name}},

This is a second reminder. We are holding a boat for you and still need you to reply to confirm your transfer. A short "confirmed" reply to this email, or a WhatsApp message to +960 779 4332, is enough.

{{trip_details}}

If anything needs to change (flight, time or number of guests), please tell us in your reply.

${FOLLOW_UP_SIGN_OFF}`,
    placeholders: FOLLOW_UP_PLACEHOLDERS,
    sample: FOLLOW_UP_SAMPLE,
    sampleBlocks: { trip_details: FOLLOW_UP_SAMPLE_TRIP },
  },
  {
    key: "follow_up_final",
    name: "No reply: final notice (24 hours)",
    description: "Sent automatically 24 hours after a confirmation email: warns that the booking will be cancelled in 12 hours without a reply.",
    group: "Bookings",
    defaultSubject: "Final notice: your transfer will be cancelled in 12 hours — {{reference}}",
    defaultBody: `Dear {{first_name}},

We have not heard from you since we confirmed your transfer. To keep the boat free for other guests, **we will cancel this booking in 12 hours if we do not hear from you.**

If you still want to travel, please reply "confirmed" to this email or WhatsApp us on +960 779 4332.

{{trip_details}}

${FOLLOW_UP_SIGN_OFF}`,
    placeholders: FOLLOW_UP_PLACEHOLDERS,
    sample: FOLLOW_UP_SAMPLE,
    sampleBlocks: { trip_details: FOLLOW_UP_SAMPLE_TRIP },
  },
  {
    key: "weather_update",
    name: "Weather update (same day)",
    description: "Sent automatically on the day of the trip when the sea forecast gets worse, or the Maldives Meteorological Service issues a yellow, orange or red alert.",
    group: "Bookings",
    defaultSubject: "Weather update for your transfer today — {{reference}}",
    defaultBody: `Dear {{first_name}},

{{weather_notice}}

{{trip_details}}

If you have any questions, or would like to change your transfer, please reply to this email or WhatsApp us on +960 779 4332.

${FOLLOW_UP_SIGN_OFF}`,
    placeholders: [...FOLLOW_UP_PLACEHOLDERS, { name: "weather_notice", description: "The coloured weather message, with the Met Service alert and the larger-boat offer", block: true }],
    sample: FOLLOW_UP_SAMPLE,
    sampleBlocks: {
      trip_details: FOLLOW_UP_SAMPLE_TRIP,
      weather_notice: `<div style="background:#fff4e5;border-left:4px solid #e08a00;padding:10px 14px"><p style="margin:0"><strong>Weather update for today:</strong> the sea has become rough (waves up to 1.2 m, wind up to 32 km/h). The Maldives Meteorological Service has issued a Yellow alert. The boat can be bumpy. A larger private 15-seater boat is available for USD 460 per boat, one way.</p></div>`,
    },
  },
  {
    key: "cancelled_no_reply",
    name: "Cancelled: no reply",
    description: "Sent when you tap Cancel on a booking whose guest never replied to the confirmation and the follow-ups.",
    group: "Bookings",
    defaultSubject: "Your transfer has been cancelled — {{reference}}",
    defaultBody: `Dear {{first_name}},

Because we did not receive a reply, we have cancelled the transfer below and released the boat.

{{trip_details}}

If you still want to travel, please tell us on WhatsApp +960 779 4332 or by reply to this email and we will check availability again. There is nothing to pay.

${FOLLOW_UP_SIGN_OFF}`,
    placeholders: FOLLOW_UP_PLACEHOLDERS,
    sample: FOLLOW_UP_SAMPLE,
    sampleBlocks: { trip_details: FOLLOW_UP_SAMPLE_TRIP },
  },
];

export const EMAIL_TEMPLATES: EmailTemplateDef[] = [
  {
    key: "booking_request",
    name: "Booking request received",
    description: "Sent to the customer as soon as they send a booking request (transfers, activities, stays and other inquiries).",
    group: "Bookings",
    defaultSubject: "Booking request received — {{reference}}",
    defaultBody: `Hi {{customer_name}},

We've received your booking request. Our team will review availability and follow up shortly. This is a request, not a confirmed booking yet.

{{booking_details}}

Questions in the meantime? WhatsApp us on +960 779 4332.

— Maldives Tour Guide (MTG)`,
    placeholders: [
      { name: "customer_name", description: "Customer's full name" },
      { name: "first_name", description: "Customer's first name" },
      { name: "reference", description: "Booking reference, e.g. MTG-2026-000123" },
      { name: "product", description: "What they asked for" },
      { name: "booking_details", description: "Reference, product, date, guests, estimated price and their notes", block: true },
    ],
    sample: { customer_name: "Anna Smith", first_name: "Anna", reference: "MTG-2026-000123", product: "Velana International Airport to Club Med Kani Maldives" },
    sampleBlocks: { booking_details: SAMPLE_DETAILS },
  },
  {
    key: "booking_confirmed",
    name: "Booking confirmed",
    description: "Sent to the customer when you set a booking to Confirmed (all bookings except transfers that have boat details).",
    group: "Bookings",
    defaultSubject: "Booking confirmed — {{reference}}",
    defaultBody: `Hi {{customer_name}},

Good news — your booking is now **confirmed**.

{{booking_details}}

Questions in the meantime? WhatsApp us on +960 779 4332 or reply to this email.

— Maldives Tour Guide (MTG)`,
    placeholders: [
      { name: "customer_name", description: "Customer's full name" },
      { name: "first_name", description: "Customer's first name" },
      { name: "reference", description: "Booking reference" },
      { name: "product", description: "What was booked" },
      { name: "booking_details", description: "Reference, booking, pickup and drop-off, date and status", block: true },
    ],
    sample: { customer_name: "Anna Smith", first_name: "Anna", reference: "MTG-2026-000123", product: "Sunset Fishing Trip" },
    sampleBlocks: {
      booking_details: `<p><strong>Reference:</strong> MTG-2026-000123<br/><strong>Booking:</strong> Sunset Fishing Trip<br/><strong>Date/time:</strong> 2026-12-20 at 17:00<br/><strong>Status:</strong> Confirmed</p>`,
    },
  },
  {
    key: "transfer_confirmed",
    name: "Transfer confirmed (with boat details)",
    description: "Sent to the customer when you confirm a transfer booking and have filled in the boat details.",
    group: "Bookings",
    defaultSubject: "Booking confirmed — {{reference}}",
    defaultBody: `Dear {{first_name}},

Your booking is confirmed as below.

{{trip_details}}

## How to find us?
**Meeting point 1:** Our guide will wait for you at the arrival gate with our signboard (Maldives Tour Guide) as on the logo. It will be a crowded area and there will be lots of signboards, so if you cannot find our guide, please go to meeting point 2.
**Meeting point 2:** The Airport Help desk on the left of the arrival exit. You can make a free call to us from the desk (+960 779 4332).
**Meeting point 3:** Airport Counter C8.
You can also find the hotel staff with their signboard. They will help you contact us, or ask your hotel staff to contact us directly.

## Payment
{{payment}}

**Please bring US dollars in cash.** Our rates are in US dollars (USD). There is no ATM and no US dollar cash withdrawal at Velana International Airport, so please bring enough USD cash with you.

> **Note:** We do not accept card payments on the boat. Speedboat transfers depend on the weather, especially on our 24-foot boats. May to October is the rainy season and the weather can change suddenly. Before travelling, please check the Maldives Meteorological Service website for updates. We will not run a scheduled transfer if a weather alert is issued for that time.

> Please read our transfer terms and conditions: https://maldivestour.guide/terms-and-conditions/transfers/

If you wish to change the timings or have any questions, please do not hesitate to contact us.

${CONTACT}

Thank you, and we wish you a safe journey.
Reservation Team

> +960 779 4332
contact@maldivestour.guide
https://maldivestour.guide/
Andhaleebuge, GA. Maamendhoo, Maldives`,
    placeholders: [
      { name: "first_name", description: "Customer's first name" },
      { name: "customer_name", description: "Customer's full name" },
      { name: "reference", description: "Booking reference" },
      { name: "route", description: "e.g. Velana International Airport to Club Med Kani Maldives" },
      { name: "trip_details", description: "Route, date and time, boat and captain for arrival (and departure if booked)", block: true },
      { name: "payment", description: "Total amount with the cash / USDT payment note, plus any extra note you write on the booking", block: true },
    ],
    sample: { first_name: "Anna", customer_name: "Anna Smith", reference: "MTG-2026-000123", route: "Velana International Airport to Club Med Kani Maldives" },
    sampleBlocks: {
      trip_details: `<p><strong>Velana International Airport to Club Med Kani Maldives</strong><br/><strong>Date and Time:</strong> 20/12/26 at 14:30<br/><strong>Boat Name:</strong> Blue Marlin<br/><strong>Boat Size:</strong> 32 ft<br/><strong>Captain Name:</strong> Ahmed</p>`,
      payment: `<p><strong>Your total amount is USD 440, payable in cash (USD) or crypto (USDT). We do not accept card payments on boats. You may also pay separately for each way.</strong></p>`,
    },
  },
  {
    key: "booking_thank_you",
    name: "Thank you and review request",
    description: "Sent to the customer (copy to you) when you set a booking to Completed. Asks for a review on the website and Google.",
    group: "Bookings",
    defaultSubject: "Thank you for travelling with us — {{reference}}",
    defaultBody: `Dear {{first_name}},

Thank you for travelling with us! We hope you enjoyed your {{product}} (booking {{reference}}) and that everything went smoothly.

Your feedback helps us improve and helps other travellers plan their trip. Could you spare a minute to tell us how it went?

{{review_buttons}}

Follow {{brand}} for Maldives tips, photos and special offers:

{{social_icons}}

We'd love to welcome you back. Questions or plans for your next trip? WhatsApp us on +960 779 4332 or reply to this email.

Warm regards,
{{brand}}
https://maldivestour.guide/`,
    placeholders: [
      { name: "first_name", description: "Customer's first name" },
      { name: "customer_name", description: "Customer's full name" },
      { name: "product", description: "What they booked" },
      { name: "reference", description: "Booking reference" },
      { name: "brand", description: "Maldives Tour Guide (MTG), or Maldives Fishing for fishing bookings" },
      { name: "review_buttons", description: "Buttons: review on our website (when the product has reviews) and on Google", block: true },
      { name: "social_icons", description: "Social media icons", block: true },
    ],
    sample: { first_name: "Anna", customer_name: "Anna Smith", product: "Velana International Airport to Club Med Kani Maldives", reference: "MTG-2026-000123", brand: "Maldives Tour Guide (MTG)" },
    sampleBlocks: {
      review_buttons: `<p>${buttonHtml("https://maldivestour.guide/", "Review your trip on our website")}${buttonHtml("https://g.page/r/CXFuVWSvn2TTEAE/review", "Leave a Google review", "#1a73e8")}</p>`,
      social_icons: `<p>(social media icons)</p>`,
    },
  },
  {
    key: "transfer_reminder",
    name: "Transfer reminder (day before)",
    description: "Sent automatically to the guest the day before a confirmed transfer (website bookings only). Reminds them to bring USD cash.",
    group: "Bookings",
    defaultSubject: "Reminder: your transfer tomorrow — {{reference}}",
    defaultBody: `Dear {{first_name}},

This is a friendly reminder of your speedboat transfer tomorrow.

{{trip_details}}

## Payment
**Please bring US dollars (USD) in cash, or pay in crypto (USDT).** We do not accept card payments on the boat. There is no ATM and no US dollar cash withdrawal at Velana International Airport, so please bring enough USD cash with you.

{{payment}}

## How to find us?
**Meeting point 1:** Our guide will wait for you at the arrival gate with our signboard (Maldives Tour Guide). If you cannot find our guide, please go to meeting point 2.
**Meeting point 2:** The Airport Help desk on the left of the arrival exit. You can make a free call to us from the desk (+960 779 4332).
**Meeting point 3:** Airport Counter C8.

> **Note:** Speedboat transfers depend on the weather. We will not run a scheduled transfer if a weather alert is issued for that time; we will contact you if anything changes.

If your flight or timings change, please let us know on WhatsApp +960 779 4332 as soon as possible.

${CONTACT}

Thank you, and we wish you a safe journey.
Reservation Team, Maldives Tour Guide

> +960 779 4332
contact@maldivestour.guide
https://maldivestour.guide/`,
    placeholders: [
      { name: "first_name", description: "Customer's first name" },
      { name: "customer_name", description: "Customer's full name" },
      { name: "reference", description: "Booking reference" },
      { name: "route", description: "e.g. Velana International Airport to Club Med Kani Maldives" },
      { name: "trip_details", description: "Route, date and time, flight and boat for this trip", block: true },
      { name: "payment", description: "Total amount with the cash / USDT payment note", block: true },
    ],
    sample: { first_name: "Anna", customer_name: "Anna Smith", reference: "MTG-2026-000123", route: "Velana International Airport to Club Med Kani Maldives" },
    sampleBlocks: {
      trip_details: `<p><strong>Velana International Airport to Club Med Kani Maldives</strong><br/><strong>Date and Time:</strong> 20/12/26 at 14:30<br/><strong>Flight:</strong> EK652<br/><strong>Boat Name:</strong> Blue Marlin<br/><strong>Boat contact number:</strong> +960 777 0000</p>`,
      payment: `<p><strong>Your total amount is USD 440, payable in cash (USD) or crypto (USDT). We do not accept card payments on boats.</strong></p>`,
    },
  },
  ...FOLLOW_UP_TEMPLATES,
  {
    key: "holiday_confirmed",
    name: "Custom holiday confirmed",
    description: "Sent to the customer when you confirm a custom holiday (offer) request.",
    group: "Bookings",
    defaultSubject: "Your custom holiday is confirmed — {{reference}}",
    defaultBody: `Hi {{customer_name}},

Good news — we've confirmed availability for your custom holiday request.

{{holiday_details}}

This confirms availability at this price. Our team will follow up with the final booking and payment details.

Questions in the meantime? WhatsApp us on +960 779 4332 or reply to this email.

— Maldives Tour Guide (MTG)`,
    placeholders: [
      { name: "customer_name", description: "Customer's full name" },
      { name: "first_name", description: "Customer's first name" },
      { name: "reference", description: "Request reference" },
      { name: "total", description: "Confirmed estimated total, e.g. USD 2,450.00" },
      { name: "holiday_details", description: "Arrival, nights, guests, itinerary and total", block: true },
    ],
    sample: { customer_name: "Anna Smith", first_name: "Anna", reference: "HB-2026-0042", total: "USD 2450.00" },
    sampleBlocks: {
      holiday_details: `<p><strong>Reference:</strong> HB-2026-0042<br/><strong>Arrival:</strong> 2026-12-20<br/><strong>Nights:</strong> 7<br/><strong>Guests:</strong> 2 adults</p><p><strong>Confirmed estimated total: USD 2450.00</strong></p>`,
    },
  },
  {
    key: "auth_confirmation",
    name: "Sign-up: confirm email",
    description: "Sent when someone creates an account (partners, agents, affiliates, customers). The button confirms their email.",
    group: "Accounts",
    defaultSubject: null,
    fixedSubject: "Confirm your Maldives Tour Guide account",
    defaultBody: `## Confirm your email

Thanks for signing up with Maldives Tour Guide. Please confirm your email address to finish creating your account.

{{confirm_button}}

> If you didn't create an account, you can ignore this email.

> Maldives Tour Guide · contact@maldivestour.guide`,
    placeholders: [{ name: "confirm_button", description: "The 'Confirm my email' button (required)", block: true }],
    sample: {},
    sampleBlocks: { confirm_button: `<p style="margin:28px 0">${buttonHtml("https://maldivestour.guide/", "Confirm my email", "#0284c7")}</p>` },
  },
  {
    key: "auth_recovery",
    name: "Reset password",
    description: "Sent when someone asks to reset their password.",
    group: "Accounts",
    defaultSubject: null,
    fixedSubject: "Reset your Maldives Tour Guide password",
    defaultBody: `## Reset your password

We received a request to reset the password for your Maldives Tour Guide account.

{{reset_button}}

> If you didn't ask for this, you can ignore this email.

> Maldives Tour Guide · contact@maldivestour.guide`,
    placeholders: [{ name: "reset_button", description: "The 'Reset my password' button (required)", block: true }],
    sample: {},
    sampleBlocks: { reset_button: `<p style="margin:28px 0">${buttonHtml("https://maldivestour.guide/", "Reset my password", "#0284c7")}</p>` },
  },
  {
    key: "auth_invite",
    name: "Team invitation",
    description: "Sent when you invite a staff member from Admin -> Users.",
    group: "Accounts",
    defaultSubject: null,
    fixedSubject: "You have been invited to Maldives Tour Guide",
    defaultBody: `## You've been invited

You've been invited to join the Maldives Tour Guide team. Click below to accept the invitation and set up your account.

{{accept_button}}

> Maldives Tour Guide · contact@maldivestour.guide`,
    placeholders: [{ name: "accept_button", description: "The 'Accept invitation' button (required)", block: true }],
    sample: {},
    sampleBlocks: { accept_button: `<p style="margin:28px 0">${buttonHtml("https://maldivestour.guide/", "Accept invitation", "#0284c7")}</p>` },
  },
];

export function getTemplateDef(key: string): EmailTemplateDef | undefined {
  return EMAIL_TEMPLATES.find((t) => t.key === key);
}

/** Sign-in emails sent by the auth service, by its template file name. */
export const AUTH_TEMPLATE_FILES: Record<string, { key: EmailTemplateKey; button: string; label: string; href: string }> = {
  // The site confirms signups at /auth/confirm with a token_hash
  // (src/app/auth/confirm/route.ts); RedirectTo already carries ?next=...
  "confirmation.html": { key: "auth_confirmation", button: "confirm_button", label: "Confirm my email", href: "{{ .RedirectTo }}&token_hash={{ .TokenHash }}&type=email" },
  "recovery.html": { key: "auth_recovery", button: "reset_button", label: "Reset my password", href: "{{ .ConfirmationURL }}" },
  "invite.html": { key: "auth_invite", button: "accept_button", label: "Accept invitation", href: "{{ .ConfirmationURL }}" },
};

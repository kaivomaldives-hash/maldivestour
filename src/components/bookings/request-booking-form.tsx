"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { combinePhone } from "@/components/bookings/combine-phone";
import { NationalityField, PhoneField, TermsCheckbox } from "@/components/bookings/customer-fields";
import { PromoCodeField } from "@/components/bookings/promo-code-field";
import { createTransferBookingInquiry } from "@/lib/bookings/actions";
import { getAttribution } from "@/lib/analytics/attribution";
import { trackBookingRequest } from "@/lib/analytics/gtag";
import { calculateTransferEstimate } from "@/lib/bookings/transfer-price";

const WHATSAPP_NUMBER = "9607794332";

export interface RequestBookingFormProps {
  transferServiceId: string;
  originLocationId: string | null;
  destinationLocationId: string | null;
  originTitle: string;
  destinationTitle: string;
  price: number;
  currency: string;
  /** Private transfer: the price is for the whole boat, not per person. */
  perBoat?: boolean;
}

/**
 * Task 18: the first UI ever wired to the existing create_booking_inquiry
 * RPC (Task 2/3) — see src/lib/bookings/actions.ts for why this is a thin
 * wrapper, not a new booking system. A successful submission is a real
 * row in `bookings` with a real, sequentially-generated booking_reference.
 * Task 13 added actual email/Telegram delivery (src/lib/bookings/
 * notifications.ts) on top of this, but delivery can still fail or be
 * unconfigured in a given environment, so the confirmation still offers
 * WhatsApp as an immediate, always-working next step, using the site's
 * own real, already-published number (src/components/site-header.tsx).
 */
export function RequestBookingForm({
  transferServiceId,
  originLocationId,
  destinationLocationId,
  originTitle,
  destinationTitle,
  price,
  currency,
  perBoat = false,
}: RequestBookingFormProps) {
  const [isPending, startTransition] = useTransition();
  const [tripType, setTripType] = useState<"one_way" | "round_trip">("one_way");
  const [promoCode, setPromoCode] = useState("");
  // Children (2-11) pay half, infants free; same calculation as the server.
  const [guests, setGuests] = useState({ adults: 2, children: 0 });
  const estimate = calculateTransferEstimate(price, guests.adults, guests.children, tripType, currency, perBoat);
  const legs = estimate.legs;
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState<{
    reference: string;
    customerName: string;
    travelDate: string;
    adults: number;
    children: number;
  } | null>(null);

  if (submitted) {
    const { reference } = submitted;
    const waMessage = encodeURIComponent(`Hi, I'd like to confirm my transfer booking ${reference} (${originTitle} to ${destinationTitle}).`);
    return (
      <div className="rounded-2xl border border-maldives-200 bg-maldives-50 p-6 text-center">
        <p className="text-lg font-semibold text-ocean-900">Booking Request Received</p>
        <dl className="mt-3 space-y-1 text-left text-sm text-neutral-700">
          <div>
            <dt className="inline font-medium text-neutral-900">Reference: </dt>
            <dd className="inline font-mono font-semibold">{reference}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-neutral-900">Route: </dt>
            <dd className="inline">
              {originTitle} to {destinationTitle}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-neutral-900">Travel date: </dt>
            <dd className="inline">{submitted.travelDate}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-neutral-900">Guests: </dt>
            <dd className="inline">
              {submitted.adults} adult{submitted.adults === 1 ? "" : "s"}
              {submitted.children ? `, ${submitted.children} child${submitted.children === 1 ? "" : "ren"}` : ""}
            </dd>
          </div>
          <div>
            <dt className="inline font-medium text-neutral-900">Name: </dt>
            <dd className="inline">{submitted.customerName}</dd>
          </div>
        </dl>
        <p className="mt-3 text-sm text-neutral-700">
          This is a request, not a confirmed booking. Our team will confirm availability and follow up using the contact details you
          provided.
        </p>
        <a
          href={`https://wa.me/${WHATSAPP_NUMBER}?text=${waMessage}`}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-4 inline-flex items-center justify-center gap-2 rounded-full bg-[#25D366] px-5 py-2.5 text-sm font-medium text-white hover:opacity-90"
        >
          Continue on WhatsApp
        </a>
      </div>
    );
  }

  return (
    <form
      className="space-y-4"
      onChange={(event) => {
        const data = new FormData(event.currentTarget);
        const adults = Math.max(1, Math.floor(Number(data.get("adults")) || 1));
        const children = Math.max(0, Math.floor(Number(data.get("children")) || 0));
        setGuests({ adults, children });
      }}
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        const form = event.currentTarget;
        const data = new FormData(form);

        startTransition(async () => {
          const customerName = String(data.get("customerName") ?? "");
          const travelDate = String(data.get("travelDate") ?? "");
          const adults = Number(data.get("adults") ?? 1) || 1;
          const children = Number(data.get("children") ?? 0) || 0;

          const result = await createTransferBookingInquiry({
            transferServiceId,
            originLocationId,
            destinationLocationId,
            originTitle,
            destinationTitle,
            customerName,
            customerEmail: String(data.get("customerEmail") ?? ""),
            customerPhone: combinePhone(data, "customerPhone"),
            customerWhatsapp: combinePhone(data, "customerWhatsapp"),
            nationality: String(data.get("nationality") ?? ""),
            termsAccepted: data.get("termsAccepted") === "on",
            travelDate,
            travelTime: String(data.get("travelTime") ?? "") || null,
            returnDate: tripType === "round_trip" ? String(data.get("returnDate") ?? "") || null : null,
            returnTime: tripType === "round_trip" ? String(data.get("returnTime") ?? "") || null : null,
            tripType,
            adults,
            children,
            infants: Number(data.get("infants") ?? 0) || 0,
            flightNumber: String(data.get("flightNumber") ?? "") || null,
            specialRequests: String(data.get("specialRequests") ?? "") || null,
            estimatedPrice: price,
            currency,
            promoCode: promoCode.trim() || null,
            privateBoat: perBoat,
            attribution: getAttribution(),
            honeypot: String(data.get("website") ?? ""),
          });

          if (!result.ok) {
            setError(result.error ?? "Something went wrong. Please try again.");
            return;
          }
          if (result.bookingReference) {
            trackBookingRequest({ route: `${originTitle} to ${destinationTitle}`, value: estimate.total, currency, source: "transfer" });
            setSubmitted({ reference: result.bookingReference, customerName, travelDate, adults, children });
          }
        });
      }}
    >
      {/* Honeypot: hidden from real visitors — see the matching field/check
          in NodeInquiryForm and isSpam() in src/lib/bookings/actions.ts. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-9999px", top: "auto", width: 1, height: 1, overflow: "hidden" }}>
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <div className="flex gap-2" role="radiogroup" aria-label="Trip type">
        {(["one_way", "round_trip"] as const).map((type) => (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={tripType === type}
            onClick={() => setTripType(type)}
            className={`min-touch-target rounded-full border px-4 py-2 text-sm font-medium ${
              tripType === type ? "border-maldives-600 bg-maldives-600 text-white" : "border-neutral-300 text-neutral-700"
            }`}
          >
            {type === "one_way" ? "One-way" : "Round trip"}
          </button>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Full name" name="customerName" type="text" required autoComplete="name" />
        <Field label="Email" name="customerEmail" type="email" required autoComplete="email" />
        <PhoneField label="Phone" name="customerPhone" />
        <PhoneField label="WhatsApp number" name="customerWhatsapp" />
        <NationalityField />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Travel date" name="travelDate" type="date" required />
        <Field label="Travel time" name="travelTime" type="time" />
        {tripType === "round_trip" && (
          <>
            <Field label="Return date" name="returnDate" type="date" required />
            <Field label="Return time" name="returnTime" type="time" />
          </>
        )}
      </div>

      <div className="grid grid-cols-3 gap-4">
        <Field label="Adults" name="adults" type="number" min={1} defaultValue={2} />
        <Field label="Children (2-11)" name="children" type="number" min={0} defaultValue={0} />
        <Field label="Infants (under 2)" name="infants" type="number" min={0} defaultValue={0} />
      </div>

      <Field label="Flight number (optional)" name="flightNumber" type="text" />

      <PromoCodeField value={promoCode} onChange={setPromoCode} />

      <label className="block text-sm">
        <span className="mb-1 block font-medium text-neutral-700">Special requests (optional)</span>
        <textarea
          name="specialRequests"
          rows={3}
          className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm focus:border-maldives-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-maldives-500 focus-visible:ring-offset-1"
        />
      </label>

      <TermsCheckbox source="transfer" />

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between gap-4 border-t border-neutral-200 pt-4">
        <p className="text-sm text-neutral-600">
          {perBoat
            ? `${currency} ${price} per private boat${legs === 2 ? " each way" : ""}`
            : `${currency} ${price} per adult, ${currency} ${estimate.childPrice} per child (2-11)${legs === 2 ? " each way" : ""}`}
          <br />
          Estimated total: <span className="font-semibold text-ocean-900">{currency} {estimate.total}</span>
          <span className="text-xs text-neutral-500"> ({estimate.breakdown})</span>
        </p>
        <Button type="submit" disabled={isPending}>
          {isPending ? "Sending…" : "Request Transfer"}
        </Button>
      </div>
    </form>
  );
}

function Field({
  label,
  name,
  type,
  required,
  autoComplete,
  min,
  defaultValue,
}: {
  label: string;
  name: string;
  type: string;
  required?: boolean;
  autoComplete?: string;
  min?: number;
  defaultValue?: number;
}) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-neutral-700">
        {label}
        {required && <span aria-hidden="true"> *</span>}
      </span>
      <input
        name={name}
        type={type}
        required={required}
        autoComplete={autoComplete}
        min={min}
        defaultValue={defaultValue}
        className="min-touch-target w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm focus:border-maldives-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-maldives-500 focus-visible:ring-offset-1"
      />
    </label>
  );
}

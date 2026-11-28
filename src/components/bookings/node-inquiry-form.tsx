"use client";

import { useEffect, useRef, useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { combinePhone } from "@/components/bookings/combine-phone";
import { NationalityField, PhoneField, TermsCheckbox } from "@/components/bookings/customer-fields";
import { PromoCodeField } from "@/components/bookings/promo-code-field";
import { createNodeInquiry, searchDestinationOptions, type DestinationOption } from "@/lib/bookings/actions";
import type { BookingSource } from "@/lib/bookings/copy";
import { getAttribution } from "@/lib/analytics/attribution";
import { trackBookingRequest } from "@/lib/analytics/gtag";

const WHATSAPP_NUMBER = "9607794332";

export interface NodeInquiryFormProps {
  productNodeId: string;
  productTitle: string;
  /** Structured booking source (Task 13 §18) — which vertical this
   * inquiry came from, for later admin reporting. */
  source: BookingSource;
  /** Shown above the submit button — e.g. "Request Private Charter",
   * "Enquire About This Vehicle". */
  submitLabel: string;
  /** Adds a "Number of days" field — for products priced per day (fishing
   * charters) where a guest may want more than one day, unlike a fixed
   * single-slot activity. Off by default so every other vertical's form
   * is unchanged. */
  showNumberOfDays?: boolean;
  /** Adds a required destination picker (atoll/island/resort) — for a
   * product tagged to more than one destination (e.g. Emperor's charters,
   * see src/lib/activities/types.ts's `locations`), or one with no fixed
   * destination at all (private speedboat charters — the whole point of
   * chartering one is going wherever the guest wants), where the
   * product's own location is genuinely ambiguous without asking.
   * Off by default, so every single-location product's form is unchanged. */
  requireDestination?: boolean;
  /** Adds Nights / Rooms / Meal plan fields — for accommodation inquiries
   * only. Off by default so every other vertical's form is unchanged. */
  showAccommodationFields?: boolean;
  /** The property's own real room names (e.g. accommodation.rooms),
   * rendered as a select so the guest can ask for a specific room type —
   * omitted (no select shown) when the property has no rooms on record. */
  roomOptions?: string[];
}

/**
 * Generic inquiry form for a bookable node with no fixed price/route —
 * private speedboat charters and car transfers (Task 20 §14/§17). Same
 * guest-safe RPC and WhatsApp-continuation pattern as RequestBookingForm,
 * just without the transfer-specific origin/destination/trip-type fields
 * that don't apply here.
 */
export function NodeInquiryForm({
  productNodeId,
  productTitle,
  source,
  submitLabel,
  showNumberOfDays,
  requireDestination,
  showAccommodationFields,
  roomOptions,
}: NodeInquiryFormProps) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [destination, setDestination] = useState<DestinationOption | null>(null);
  const [promoCode, setPromoCode] = useState("");
  const [submitted, setSubmitted] = useState<{
    reference: string;
    customerName: string;
    preferredDate: string | null;
    adults: number;
    children: number;
    numberOfDays: number | null;
    nights: number | null;
    rooms: number | null;
    mealPlan: string | null;
    roomType: string | null;
  } | null>(null);

  if (submitted) {
    const { reference } = submitted;
    const waMessage = encodeURIComponent(`Hi, I'd like to follow up on my request ${reference} (${productTitle}).`);
    return (
      <div className="rounded-2xl border border-maldives-200 bg-maldives-50 p-6 text-center">
        <p className="text-lg font-semibold text-ocean-900">Booking Request Received</p>
        <dl className="mt-3 space-y-1 text-left text-sm text-neutral-700">
          <div>
            <dt className="inline font-medium text-neutral-900">Reference: </dt>
            <dd className="inline font-mono font-semibold">{reference}</dd>
          </div>
          <div>
            <dt className="inline font-medium text-neutral-900">Product: </dt>
            <dd className="inline">{productTitle}</dd>
          </div>
          {submitted.preferredDate && (
            <div>
              <dt className="inline font-medium text-neutral-900">Requested date: </dt>
              <dd className="inline">{submitted.preferredDate}</dd>
            </div>
          )}
          {submitted.numberOfDays !== null && (
            <div>
              <dt className="inline font-medium text-neutral-900">Number of days: </dt>
              <dd className="inline">{submitted.numberOfDays}</dd>
            </div>
          )}
          {submitted.nights !== null && (
            <div>
              <dt className="inline font-medium text-neutral-900">Nights: </dt>
              <dd className="inline">{submitted.nights}</dd>
            </div>
          )}
          {submitted.rooms !== null && (
            <div>
              <dt className="inline font-medium text-neutral-900">Rooms: </dt>
              <dd className="inline">{submitted.rooms}</dd>
            </div>
          )}
          {submitted.roomType && (
            <div>
              <dt className="inline font-medium text-neutral-900">Room type: </dt>
              <dd className="inline">{submitted.roomType}</dd>
            </div>
          )}
          {submitted.mealPlan && (
            <div>
              <dt className="inline font-medium text-neutral-900">Meal plan: </dt>
              <dd className="inline">{submitted.mealPlan}</dd>
            </div>
          )}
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
          This is a request, not a confirmed booking. Our team will review availability and contact you using the details you provided.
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
      onSubmit={(event) => {
        event.preventDefault();
        setError(null);
        const form = event.currentTarget;
        const data = new FormData(form);

        if (requireDestination && !destination) {
          setError("Please choose a destination.");
          return;
        }

        startTransition(async () => {
          const customerName = String(data.get("customerName") ?? "");
          const preferredDate = String(data.get("preferredDate") ?? "") || null;
          const adults = Number(data.get("adults") ?? 1) || 1;
          const children = Number(data.get("children") ?? 0) || 0;
          const numberOfDays = showNumberOfDays ? Number(data.get("numberOfDays") ?? 1) || 1 : null;
          const nights = showAccommodationFields ? Number(data.get("nights") ?? 1) || 1 : null;
          const rooms = showAccommodationFields ? Number(data.get("rooms") ?? 1) || 1 : null;
          const mealPlan = showAccommodationFields ? String(data.get("mealPlan") ?? "") || null : null;
          const roomType = roomOptions && roomOptions.length > 0 ? String(data.get("roomType") ?? "") || null : null;

          const result = await createNodeInquiry({
            productNodeId,
            productTitle,
            source,
            customerName,
            customerEmail: String(data.get("customerEmail") ?? ""),
            customerPhone: combinePhone(data, "customerPhone"),
            customerWhatsapp: combinePhone(data, "customerWhatsapp"),
            nationality: String(data.get("nationality") ?? ""),
            termsAccepted: data.get("termsAccepted") === "on",
            preferredDate,
            preferredTime: String(data.get("preferredTime") ?? "") || null,
            adults,
            children,
            numberOfDays,
            nights,
            rooms,
            mealPlan,
            roomType,
            destinationLocationId: destination?.destinationLocationId ?? null,
            destinationLabel: destination?.label ?? null,
            specialRequests: String(data.get("specialRequests") ?? "") || null,
            promoCode: promoCode.trim() || null,
            attribution: getAttribution(),
            honeypot: String(data.get("website") ?? ""),
          });

          if (!result.ok) {
            setError(result.error ?? "Something went wrong. Please try again.");
            return;
          }
          if (result.bookingReference) {
            trackBookingRequest({ route: productTitle, value: null, currency: "USD", source: "inquiry" });
            setSubmitted({ reference: result.bookingReference, customerName, preferredDate, adults, children, numberOfDays, nights, rooms, mealPlan, roomType });
          }
        });
      }}
    >
      {/* Honeypot: hidden from real visitors, so any bot that fills every
          field it finds trips this and gets silently rejected server-side
          (see isSpam() in src/lib/bookings/actions.ts). Off-screen rather
          than display:none, since some scrapers skip display:none fields. */}
      <div aria-hidden="true" style={{ position: "absolute", left: "-9999px", top: "auto", width: 1, height: 1, overflow: "hidden" }}>
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Full name" name="customerName" type="text" required autoComplete="name" />
        <Field label="Email" name="customerEmail" type="email" required autoComplete="email" />
        <PhoneField label="Phone" name="customerPhone" />
        <PhoneField label="WhatsApp number" name="customerWhatsapp" />
        <NationalityField />
      </div>

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Preferred date (optional)" name="preferredDate" type="date" />
        <Field label="Preferred time (optional)" name="preferredTime" type="time" />
      </div>

      {requireDestination && <DestinationField value={destination} onChange={setDestination} />}

      <div className="grid grid-cols-2 gap-4">
        <Field label="Adults" name="adults" type="number" min={1} defaultValue={2} />
        <Field label="Children" name="children" type="number" min={0} defaultValue={0} />
      </div>

      {showNumberOfDays && (
        <div className="grid grid-cols-2 gap-4">
          <Field label="Number of days" name="numberOfDays" type="number" min={1} defaultValue={1} />
        </div>
      )}

      {showAccommodationFields && (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <Field label="Nights" name="nights" type="number" min={1} defaultValue={1} />
          <Field label="Rooms" name="rooms" type="number" min={1} defaultValue={1} />
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-neutral-700">Meal plan</span>
            <select
              name="mealPlan"
              defaultValue=""
              className="min-touch-target w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm focus:border-maldives-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-maldives-500 focus-visible:ring-offset-1"
            >
              <option value="">No preference</option>
              <option value="Room Only">Room Only</option>
              <option value="Bed & Breakfast">Bed & Breakfast</option>
              <option value="Half Board">Half Board</option>
              <option value="Full Board">Full Board</option>
              <option value="All-Inclusive">All-Inclusive</option>
            </select>
          </label>
        </div>
      )}

      {roomOptions && roomOptions.length > 0 && (
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-neutral-700">Room type</span>
          <select
            name="roomType"
            defaultValue=""
            className="min-touch-target w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm focus:border-maldives-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-maldives-500 focus-visible:ring-offset-1"
          >
            <option value="">No preference</option>
            {roomOptions.map((room) => (
              <option key={room} value={room}>
                {room}
              </option>
            ))}
          </select>
        </label>
      )}

      <PromoCodeField value={promoCode} onChange={setPromoCode} />

      <label className="block text-sm">
        <span className="mb-1 block font-medium text-neutral-700">What would you like to do? (optional)</span>
        <textarea
          name="specialRequests"
          rows={3}
          placeholder="Destination, duration, occasion, anything else useful to know"
          className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm focus:border-maldives-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-maldives-500 focus-visible:ring-offset-1"
        />
      </label>

      <TermsCheckbox source={source} />

      {error && (
        <p role="alert" className="text-sm text-red-600">
          {error}
        </p>
      )}

      <div className="flex items-center justify-end gap-4 border-t border-neutral-200 pt-4">
        <Button type="submit" disabled={isPending}>
          {isPending ? "Sending…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

/** Search-as-you-type destination picker — atolls/islands and
 * accommodations (resorts, hotels, guesthouses) merged into one list via
 * searchDestinationOptions(), since the product itself (e.g. Emperor) is
 * tagged to several atolls and the customer needs to say exactly where
 * they want to be picked up. Only rendered when requireDestination is
 * true, so every single-location product's form is unaffected. */
function DestinationField({
  value,
  onChange,
}: {
  value: DestinationOption | null;
  onChange: (option: DestinationOption | null) => void;
}) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<DestinationOption[]>([]);
  const [open, setOpen] = useState(false);
  const [isPending, startTransition] = useTransition();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Same 250ms-after-the-last-keystroke debounce as every other search box
  // on the site (search-box.tsx, location-combobox.tsx) — this one was
  // firing a server search (two Supabase queries) on every single
  // keystroke instead of waiting for the visitor to pause typing.
  useEffect(() => {
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, []);

  function search(next: string) {
    setQuery(next);
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (next.trim().length < 2) {
      setResults([]);
      return;
    }
    debounceRef.current = setTimeout(() => {
      startTransition(async () => {
        const found = await searchDestinationOptions(next);
        setResults(found);
      });
    }, 250);
  }

  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-neutral-700">
        Destination
        <span aria-hidden="true"> *</span>
      </span>
      {value ? (
        <div className="flex items-center gap-2 rounded-xl border border-neutral-300 px-3 py-2 text-sm">
          <span className="flex-1">
            {value.title} <span className="text-neutral-400">({value.subtitle})</span>
          </span>
          <button type="button" onClick={() => onChange(null)} className="text-xs font-medium text-neutral-500 hover:text-red-600">
            Clear
          </button>
        </div>
      ) : (
        <div className="relative">
          <input
            value={query}
            onChange={(e) => search(e.target.value)}
            onFocus={() => setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            placeholder="Search atoll, island or resort…"
            required
            className="min-touch-target w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm focus:border-maldives-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-maldives-500 focus-visible:ring-offset-1"
          />
          {open && (isPending || results.length > 0) && (
            <ul className="absolute z-10 mt-1 max-h-56 w-full overflow-y-auto rounded-xl border border-neutral-200 bg-white py-1 shadow-lg">
              {isPending && <li className="px-3 py-2 text-sm text-neutral-400">Searching…</li>}
              {!isPending &&
                results.map((option) => (
                  <li key={option.key}>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        onChange(option);
                        setQuery("");
                        setResults([]);
                        setOpen(false);
                      }}
                      className="block w-full px-3 py-2 text-left text-sm hover:bg-neutral-50"
                    >
                      {option.title} <span className="text-neutral-400">({option.subtitle})</span>
                    </button>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </label>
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

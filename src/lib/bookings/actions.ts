"use server";

import { searchAccommodations } from "@/lib/accommodations/repository";
import type { BookingSource } from "@/lib/bookings/copy";
import { sendBookingNotifications } from "@/lib/bookings/notifications";
import { postQuickConfirmCard } from "@/lib/bookings/quick-confirm";
import { saveBookingAttribution } from "@/lib/bookings/attribution";
import { calculateTransferEstimate, privateBoatPrice } from "@/lib/bookings/transfer-price";
import type { BookingAttribution } from "@/lib/analytics/attribution";
import { searchLocations } from "@/lib/locations/repository";
import { createClient } from "@/lib/supabase/server";

/**
 * Connects to the booking system Task 2/3 already built
 * (supabase/migrations/20250101001000_booking.sql /
 * 20250101001300_functions_triggers.sql's create_booking_inquiry RPC) —
 * never a second, disconnected booking implementation. That RPC already
 * handles guest checkout (user_id is auth.uid(), nullable), server-side
 * validation (customer_name/email required, valid email format), and
 * auto-generates the booking_reference (MTG-<year>-<sequence>) via its
 * own trigger. This action is a thin, typed wrapper around it — the ONLY
 * new thing here is a UI ever calling it, which nothing in the codebase
 * did before Task 18.
 *
 * Task 13 (Booking & Inquiries) extends this with: a honeypot spam check
 * (rejected before the RPC is ever called, so a filled honeypot never
 * creates a row or consumes the RPC's rate-limit budget), a structured
 * `source` passed through to the RPC's new p_source param, and firing
 * notifications after a successful insert. Server-side duplicate-
 * submission and rate-limit throttling live in the RPC itself (see
 * supabase/migrations/20250130000100_booking_source_and_throttle.sql) —
 * not here — so they can't be bypassed by calling the RPC directly.
 */

/** Classic hidden-field spam trap: real visitors never see or fill this
 * input (see the `honeypot` field on both form components), so any
 * non-empty value here is treated as automated spam and silently
 * rejected before touching the database at all. */
function isSpam(honeypot: string | undefined): boolean {
  return Boolean(honeypot && honeypot.trim().length > 0);
}

const GENERIC_ERROR = "Something went wrong. Please try again.";

type BookingRpcResult = { data: { id: string; booking_reference: string } | null; error: { code?: string; message: string } | null };

/** Calls create_booking_inquiry, sending p_promo_code only when a code was
 * actually entered. The live database may still run the pre-promo-code
 * version of the RPC (20261030000100_affiliate_promo_codes_and_commission.sql
 * not yet applied); PostgREST resolves functions by parameter names, so an
 * extra p_promo_code key — even null — makes every booking fail with
 * PGRST202. If a code was entered and the RPC doesn't accept it yet, the
 * booking is retried without it rather than lost. */
async function callCreateBookingInquiry(rpcArgs: Record<string, unknown>): Promise<BookingRpcResult> {
  const supabase = await createClient();
  const call = (args: Record<string, unknown>) =>
    supabase
      .rpc("create_booking_inquiry" as unknown as never, args as unknown as undefined)
      .single<{ id: string; booking_reference: string }>() as unknown as Promise<BookingRpcResult>;

  const { p_promo_code: promoCode, ...withoutPromo } = rpcArgs;
  if (!promoCode) return call(withoutPromo);

  const result = await call(rpcArgs);
  if (result.error?.code === "PGRST202") return call(withoutPromo);
  return result;
}

export interface TransferBookingInquiryInput {
  transferServiceId: string;
  originLocationId: string | null;
  destinationLocationId: string | null;
  originTitle: string;
  destinationTitle: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerWhatsapp: string;
  nationality: string;
  termsAccepted: boolean;
  travelDate: string; // YYYY-MM-DD
  travelTime: string | null; // HH:MM
  returnDate: string | null;
  returnTime: string | null;
  tripType: "one_way" | "round_trip";
  adults: number;
  children: number;
  infants: number;
  flightNumber: string | null;
  specialRequests: string | null;
  estimatedPrice: number | null;
  currency: string;
  /** An affiliate's referral code, typed into the booking form as a promo
   * code (Task: affiliate promo codes). Resolved server-side, inside
   * create_booking_inquiry itself — never trust a client-supplied
   * affiliate id/discount/commission number. A code that doesn't resolve
   * to an approved affiliate is silently ignored, never a submission
   * error (see validatePromoCode for the live-feedback check). */
  promoCode?: string | null;
  /** The customer picked the private-boat option of this service. */
  privateBoat?: boolean;
  /** Visitor's first-touch source (src/lib/analytics/attribution.ts). */
  attribution?: Partial<BookingAttribution> | null;
  /** Hidden honeypot field — must always be empty for a real submission. */
  honeypot?: string;
}

/**
 * Shared transfer prices are per adult, one way; children pay half and
 * infants travel free. Private prices are per boat (see
 * calculateTransferEstimate). The price comes from the
 * database, not the browser.
 */
async function estimateTransferTotal(
  transferServiceId: string,
  adults: number,
  children: number,
  tripType: "one_way" | "round_trip",
  fallbackCurrency: string,
  privateBoat: boolean,
): Promise<{ total: number | null; currency: string; breakdown: string | null }> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("transfer_services")
    .select("price, currency, shared_or_private")
    .eq("id", transferServiceId)
    .maybeSingle<{ price: number | string | null; currency: string | null; shared_or_private: string | null }>();
  const price = Number(data?.price);
  const currency = data?.currency || fallbackCurrency || "USD";
  if (!Number.isFinite(price) || price <= 0) return { total: null, currency, breakdown: null };

  // A private boat is either a service stored as private (its price is per
  // boat), or the private option of a shared service (4x its adult price).
  const storedPrivate = data?.shared_or_private === "private";
  const perBoat = storedPrivate || privateBoat;
  const unitPrice = privateBoat && !storedPrivate ? privateBoatPrice(price) : price;
  const { total, breakdown } = calculateTransferEstimate(unitPrice, adults, children, tripType, currency, perBoat);
  return { total, currency, breakdown };
}

export interface TransferBookingInquiryResult {
  ok: boolean;
  bookingReference?: string;
  error?: string;
}

export async function createTransferBookingInquiry(
  input: TransferBookingInquiryInput,
): Promise<TransferBookingInquiryResult> {
  if (isSpam(input.honeypot)) return { ok: false, error: GENERIC_ERROR };

  const name = input.customerName.trim();
  const email = input.customerEmail.trim();
  const nationality = input.nationality.trim();

  if (!name) return { ok: false, error: "Please enter your name." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: "Please enter a valid email address." };
  if (!nationality) return { ok: false, error: "Please select your nationality." };
  if (!input.termsAccepted) return { ok: false, error: "Please agree to the Terms and Conditions to continue." };
  if (!input.travelDate) return { ok: false, error: "Please choose a travel date." };
  if (input.tripType === "round_trip" && !input.returnDate) {
    return { ok: false, error: "Please choose a return date for a round trip." };
  }

  const adults = Math.max(1, Math.floor(Number(input.adults) || 1));
  const children = Math.max(0, Math.floor(Number(input.children) || 0));
  const privateBoat = input.privateBoat === true;
  const estimate = await estimateTransferTotal(input.transferServiceId, adults, children, input.tripType, input.currency, privateBoat);
  // The booking row points at the shared service; make the private choice
  // impossible to miss for the team (admin, emails, Telegram).
  const userRequests = input.specialRequests?.trim() || null;
  const specialRequests = privateBoat ? `PRIVATE BOAT requested.${userRequests ? ` ${userRequests}` : ""}` : userRequests;
  const productTitle = `${input.originTitle} to ${input.destinationTitle}${privateBoat ? " (Private boat)" : ""}`;

  // src/types/database.ts is a placeholder (`Functions: Record<string,
  // never>`, see its own header comment — this Supabase project's types
  // haven't been generated from a live/local DB yet). Rather than widen
  // the shared client's own type, the mismatch is contained to exactly
  // this one call via an explicit, narrow unknown-cast — the RPC's real
  // parameter/return shape is documented and enforced by the hand-written
  // types on this function's own signature instead.
  const rpcArgs = {
    p_product_type: "transfer_service",
    p_product_node_id: null,
    p_transfer_service_id: input.transferServiceId,
    p_customer_name: name,
    p_customer_email: email,
    p_customer_phone: input.customerPhone.trim() || null,
    p_customer_whatsapp: input.customerWhatsapp.trim() || null,
    p_nationality: nationality,
    p_terms_accepted: input.termsAccepted,
    p_origin_location_id: input.originLocationId,
    p_destination_location_id: input.destinationLocationId,
    p_travel_date: input.travelDate,
    p_travel_time: input.travelTime || null,
    p_return_date: input.returnDate || null,
    p_return_time: input.returnTime || null,
    p_trip_type: input.tripType,
    p_adults: adults,
    p_children: children,
    p_infants: input.infants,
    p_flight_number: input.flightNumber?.trim() || null,
    p_special_requests: specialRequests,
    p_estimated_price: estimate.total,
    p_currency: estimate.currency,
    p_source: "transfer" satisfies BookingSource,
    p_promo_code: input.promoCode?.trim() || null,
  };
  const { data, error } = await callCreateBookingInquiry(rpcArgs);

  if (error || !data) {
    return { ok: false, error: friendlyRpcError(error?.message) };
  }

  await saveBookingAttribution(data.id, input.attribution);

  await sendBookingNotifications({
    bookingId: data.id,
    bookingReference: data.booking_reference,
    productTitle,
    source: "transfer",
    customerName: name,
    customerEmail: email,
    customerPhone: input.customerPhone.trim() || null,
    nationality,
    requestedDate: input.travelDate,
    adults,
    children,
    specialRequests,
    estimatedPrice: estimate.total,
    priceBreakdown: estimate.breakdown,
    currency: estimate.currency,
  });

  // The ready confirmation with a one-tap Send button, in the booking chat.
  await postQuickConfirmCard(data.id);

  return { ok: true, bookingReference: data.booking_reference };
}

export interface DestinationOption {
  /** Unique React key — "location:<id>" or "accommodation:<id>", since
   * the two id spaces aren't disjoint. */
  key: string;
  title: string;
  subtitle: string;
  /** What gets stored in bookings.destination_location_id — for a
   * location result, its own id; for an accommodation (resort/hotel/
   * guesthouse) result, that property's own primary location, since
   * destination_location_id is a FK to `locations`, which accommodation
   * nodes are never a row of (see src/lib/accommodations/types.ts —
   * accommodations point AT a location, they aren't one). Null only if an
   * accommodation result has no primary location on record. */
  destinationLocationId: string | null;
  /** What gets stored in bookings.destination_label — the exact thing the
   * customer picked, preserving resort-level specificity that
   * destinationLocationId alone would lose (it would only ever resolve
   * back to the resort's island/atoll, not the resort itself). */
  label: string;
}

/** Unified destination search for the booking form's customer-facing
 * picker — locations (atoll/island) and accommodations (resorts, hotels,
 * guesthouses) are two structurally separate tables (see
 * src/lib/activities/repository.ts's attachAllLocations comment on the
 * same split), so this fans out to both existing search functions and
 * merges the results rather than inventing a third, unified table. Public
 * (no requireStaff) — called directly from the public booking form. */
export async function searchDestinationOptions(query: string): Promise<DestinationOption[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const [locations, accommodations] = await Promise.all([
    searchLocations(trimmed, { limit: 8 }),
    searchAccommodations(trimmed, { limit: 8 }),
  ]);

  const locationOptions: DestinationOption[] = locations.map((loc) => ({
    key: `location:${loc.id}`,
    title: loc.title,
    subtitle: loc.locationType.replace(/_/g, " "),
    destinationLocationId: loc.id,
    label: loc.title,
  }));

  const accommodationOptions: DestinationOption[] = accommodations.map((a) => ({
    key: `accommodation:${a.id}`,
    title: a.title,
    subtitle: a.primaryLocation ? `${a.accommodationType}, ${a.primaryLocation.title}` : a.accommodationType,
    destinationLocationId: a.primaryLocation?.id ?? null,
    label: a.primaryLocation ? `${a.title}, ${a.primaryLocation.title}` : a.title,
  }));

  return [...locationOptions, ...accommodationOptions].slice(0, 15);
}

/**
 * Task 20: the same RPC, for a node-backed inquiry with no fixed
 * origin/destination/trip-type (private speedboat charter, car transfer)
 * — product_type='node' is the RPC's own generic path (already used by
 * package inquiries), never a second booking system. No price is ever
 * passed: these products have no public price.
 */
export interface NodeInquiryInput {
  productNodeId: string;
  productTitle: string;
  source: BookingSource;
  customerName: string;
  customerEmail: string;
  customerPhone: string;
  customerWhatsapp: string;
  nationality: string;
  termsAccepted: boolean;
  preferredDate: string | null; // YYYY-MM-DD
  preferredTime: string | null; // HH:MM
  adults: number;
  children: number;
  /** Set only when the product itself is tagged to more than one
   * destination (e.g. Emperor's charters) — the customer's own pick from
   * searchDestinationOptions(), required in that case by the form, never
   * required for the ~95% of products with one obvious location. */
  destinationLocationId?: string | null;
  destinationLabel?: string | null;
  /** For products priced per day (fishing charters) where a guest wants
   * more than one day. No dedicated bookings column exists for this yet,
   * so it's folded into specialRequests/notes and — when more than a
   * single day — recorded via the existing trip_type='multi_day' value
   * (never used by node inquiries before this). */
  numberOfDays?: number | null;
  /** Accommodation-only fields (nights/rooms/meal plan/room type) — same
   * "no dedicated column yet" treatment as numberOfDays above: folded
   * into specialRequests as readable text rather than a schema change,
   * since this is a request for staff to review, not a priced line item. */
  nights?: number | null;
  rooms?: number | null;
  mealPlan?: string | null;
  roomType?: string | null;
  specialRequests: string | null;
  /** Same affiliate promo-code field as TransferBookingInquiryInput. */
  promoCode?: string | null;
  /** Visitor's first-touch source (src/lib/analytics/attribution.ts). */
  attribution?: Partial<BookingAttribution> | null;
  /** Hidden honeypot field — must always be empty for a real submission. */
  honeypot?: string;
}

export async function createNodeInquiry(input: NodeInquiryInput): Promise<TransferBookingInquiryResult> {
  if (isSpam(input.honeypot)) return { ok: false, error: GENERIC_ERROR };

  const name = input.customerName.trim();
  const email = input.customerEmail.trim();
  const nationality = input.nationality.trim();

  if (!name) return { ok: false, error: "Please enter your name." };
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return { ok: false, error: "Please enter a valid email address." };
  if (!nationality) return { ok: false, error: "Please select your nationality." };
  if (!input.termsAccepted) return { ok: false, error: "Please agree to the Terms and Conditions to continue." };

  const numberOfDays = input.numberOfDays && input.numberOfDays > 0 ? Math.floor(input.numberOfDays) : null;
  const nights = input.nights && input.nights > 0 ? Math.floor(input.nights) : null;
  const rooms = input.rooms && input.rooms > 0 ? Math.floor(input.rooms) : null;
  const mealPlan = input.mealPlan?.trim() || null;
  const roomType = input.roomType?.trim() || null;
  const specialRequests = [
    numberOfDays !== null ? `Number of days: ${numberOfDays}.` : null,
    nights !== null ? `Nights: ${nights}.` : null,
    rooms !== null ? `Rooms: ${rooms}.` : null,
    roomType ? `Room type: ${roomType}.` : null,
    mealPlan ? `Meal plan: ${mealPlan}.` : null,
    input.specialRequests?.trim() || null,
  ]
    .filter(Boolean)
    .join(" ") || null;

  const rpcArgs = {
    p_product_type: "node",
    p_product_node_id: input.productNodeId,
    p_transfer_service_id: null,
    p_customer_name: name,
    p_customer_email: email,
    p_customer_phone: input.customerPhone.trim() || null,
    p_customer_whatsapp: input.customerWhatsapp.trim() || null,
    p_nationality: nationality,
    p_terms_accepted: input.termsAccepted,
    p_origin_location_id: null,
    p_destination_location_id: input.destinationLocationId ?? null,
    p_travel_date: input.preferredDate || null,
    p_travel_time: input.preferredTime || null,
    p_return_date: null,
    p_return_time: null,
    p_trip_type: numberOfDays !== null && numberOfDays > 1 ? "multi_day" : "n_a",
    p_adults: input.adults,
    p_children: input.children,
    p_infants: 0,
    p_flight_number: null,
    p_special_requests: specialRequests,
    p_estimated_price: null,
    p_currency: "USD",
    p_source: input.source,
    p_destination_label: input.destinationLabel?.trim() || null,
    p_promo_code: input.promoCode?.trim() || null,
  };
  const { data, error } = await callCreateBookingInquiry(rpcArgs);

  if (error || !data) {
    return { ok: false, error: friendlyRpcError(error?.message) };
  }

  await saveBookingAttribution(data.id, input.attribution);

  await sendBookingNotifications({
    bookingId: data.id,
    bookingReference: data.booking_reference,
    productTitle: input.productTitle,
    source: input.source,
    customerName: name,
    customerEmail: email,
    customerPhone: input.customerPhone.trim() || null,
    nationality,
    requestedDate: input.preferredDate,
    adults: input.adults,
    children: input.children,
    specialRequests,
    estimatedPrice: null,
    currency: "USD",
    destinationLabel: input.destinationLabel?.trim() || null,
  });

  return { ok: true, bookingReference: data.booking_reference };
}

export interface PromoCodeValidation {
  valid: boolean;
  discountPercent: number | null;
}

/** Live "is this code real" check for a booking form's promo-code field —
 * public, read-only, reveals nothing about the affiliate behind a valid
 * code (see validate_affiliate_promo_code's own comment on why). The
 * actual booking submission re-validates the code itself server-side
 * inside create_booking_inquiry; this is purely UI feedback so a guest
 * isn't left wondering whether their code did anything. */
export async function validatePromoCode(code: string): Promise<PromoCodeValidation> {
  const trimmed = code.trim();
  if (!trimmed) return { valid: false, discountPercent: null };

  const supabase = await createClient();
  const { data, error } = await supabase
    .rpc("validate_affiliate_promo_code" as unknown as never, { p_code: trimmed } as unknown as undefined)
    .single<{ valid: boolean; discount_percent: number | null }>();

  if (error || !data) return { valid: false, discountPercent: null };
  return { valid: data.valid, discountPercent: data.valid ? data.discount_percent : null };
}

/** The RPC's own guard-rail exceptions (duplicate submission, rate limit)
 * are written as plain human-readable messages precisely so they can be
 * shown to the customer as-is; anything else (a genuine failure) falls
 * back to a generic, non-technical message. */
function friendlyRpcError(message: string | undefined): string {
  if (message && (message.includes("already submitted this request") || message.includes("Too many requests from this email"))) {
    return message;
  }
  return "We couldn't submit your request right now. Please try again or contact us on WhatsApp.";
}

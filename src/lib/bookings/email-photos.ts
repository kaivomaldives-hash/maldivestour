/**
 * Photos shown in guest emails (confirmation and reminders) so guests know
 * what boat to expect and who to look for at the airport. All pictures are
 * already on the public media bucket of the site.
 */

const MEDIA = `${(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://api.maldivestour.guide").replace(/\/$/, "")}/storage/v1/object/public/media`;
const CHILL = `${MEDIA}/uploads/assets/uploads/speedboats/chill-speed`;

/** Pictures per boat name: the boat outside, then two views inside. */
const BOAT_PHOTOS: Array<{ match: RegExp; label: string; exterior: string; interiors: string[] }> = [
  {
    match: /chill/i,
    label: "Chill, our 25 ft speedboat (10 seats)",
    exterior: `${CHILL}/chill-speed-exterior.jpg`,
    interiors: [`${CHILL}/chill-speed-front-interior.jpg`, `${CHILL}/chill-speed-rear-interior.jpg`],
  },
];

const SIGNBOARD = {
  url: `${MEDIA}/opt/admin-uploads/shared-transfer-gallery/1792581134967-uduves.w480.webp`,
  alt: "Our guide holding the Maldives Tour Guide signboard",
};

const IMG = "display:block;height:auto;border-radius:8px;border:0";

/** The pictures of the guest's boat, when we have them for that boat name. */
export function boatPhotoHtml(boatName: string | null | undefined): string {
  const photo = boatName ? BOAT_PHOTOS.find((p) => p.match.test(boatName)) : undefined;
  if (!photo) return "";
  const inside = photo.interiors.map((url) => `<img src="${url}" alt="Inside the boat" width="150" style="${IMG};width:150px;display:inline-block;margin:6px 6px 0 0"/>`).join("");
  return `<p style="margin:12px 0 4px"><strong>Your boat:</strong> ${photo.label}<br/><img src="${photo.exterior}" alt="${photo.label}" width="320" style="${IMG};width:100%;max-width:320px;margin-top:6px"/>${inside}</p>`;
}

/** The signboard picture, for trips that start at the airport. */
export function signboardPhotoHtml(): string {
  return `<p style="margin:12px 0 4px"><strong>How to recognise us at the airport:</strong> our guide holds this Maldives Tour Guide signboard at the arrival gate.<br/><img src="${SIGNBOARD.url}" alt="${SIGNBOARD.alt}" width="240" style="${IMG};width:100%;max-width:240px;margin-top:6px"/></p>`;
}

export const airportTrip = (...places: Array<string | null | undefined>): boolean => places.some((p) => p && /airport|velana/i.test(p));

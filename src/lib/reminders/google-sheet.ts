import "server-only";

import { createSign } from "node:crypto";

/**
 * Reads the team's "Male Atoll Activities" Google Sheet with a Google
 * service account (no extra packages: the sign-in token is signed with
 * Node's own crypto). The sheet must be shared, as Viewer, with the
 * service account's email address.
 *
 * Settings (deploy/.env):
 *   GOOGLE_SERVICE_ACCOUNT_EMAIL        e.g. mtg-reminders@project.iam.gserviceaccount.com
 *   GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY  the "private_key" from the JSON key file
 *                                       (the \n in it may stay as the two characters \ and n)
 *   TRIP_SHEET_ID / TRIP_SHEET_RANGE    optional, default to the team sheet, Sheet1
 */

export const DEFAULT_TRIP_SHEET_ID = "1xgyWcP5GuEijhAerC60Lh8DbJhnLEYrjo4WXe-Jsxqs";
const DEFAULT_RANGE = "Sheet1!A1:U";

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64").replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
}

async function getAccessToken(email: string, privateKey: string, write = false): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: email,
      scope: write ? "https://www.googleapis.com/auth/spreadsheets" : "https://www.googleapis.com/auth/spreadsheets.readonly",
      aud: "https://oauth2.googleapis.com/token",
      iat: now,
      exp: now + 3600,
    }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${claims}`);
  const signature = base64url(signer.sign(privateKey));

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${header}.${claims}.${signature}`,
    }),
  });
  const body = (await res.json().catch(() => null)) as { access_token?: string; error_description?: string; error?: string } | null;
  if (!res.ok || !body?.access_token) throw new Error(`Google sign-in failed: ${body?.error_description ?? body?.error ?? res.status}`);
  return body.access_token;
}

/** True when the service-account settings are filled in. */
export function isSheetConfigured(): boolean {
  return Boolean(process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL && process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY);
}

async function sheetToken(write = false): Promise<string> {
  const email = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
  const rawKey = process.env.GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY;
  if (!email || !rawKey) throw new Error("GOOGLE_SERVICE_ACCOUNT_EMAIL/GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY are not configured");
  const privateKey = rawKey.replace(/\\n/g, "\n").replace(/^"|"$/g, "");
  return getAccessToken(email, privateKey, write);
}

/**
 * Writes rows (columns A–U) just below the last filled row of Sheet1, as
 * plain text like the team types them. Needs the service account to be an
 * Editor of the sheet. Returns the first sheet row number written.
 */
export async function addTripSheetRows(rows: string[][]): Promise<number> {
  if (!rows.length) throw new Error("nothing to add");
  const existing = await readTripSheetRows();
  let last = existing.length;
  while (last > 0 && !(existing[last - 1] ?? []).some((v) => String(v).trim())) last--;
  const first = last + 1;
  const token = await sheetToken(true);
  const sheetId = process.env.TRIP_SHEET_ID || DEFAULT_TRIP_SHEET_ID;
  const range = `Sheet1!A${first}:U${first + rows.length - 1}`;
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`,
    {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ range, majorDimension: "ROWS", values: rows }),
    },
  );
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  if (!res.ok) throw new Error(`Writing to the trip sheet failed: ${body?.error?.message ?? res.status}`);
  return first;
}

/** All rows of the trip sheet as text, or throws with a plain reason. */
export async function readTripSheetRows(): Promise<string[][]> {
  const token = await sheetToken();
  const sheetId = process.env.TRIP_SHEET_ID || DEFAULT_TRIP_SHEET_ID;
  const range = process.env.TRIP_SHEET_RANGE || DEFAULT_RANGE;
  const res = await fetch(
    `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(sheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`,
    { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" },
  );
  const body = (await res.json().catch(() => null)) as { values?: string[][]; error?: { message?: string } } | null;
  if (!res.ok) throw new Error(`Reading the trip sheet failed: ${body?.error?.message ?? res.status}`);
  return body?.values ?? [];
}

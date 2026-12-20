/** Small shared helpers: JSON answers, ids, timestamps and WebSocket tickets. */

export const encoder = new TextEncoder();

export function jsonResponse(
  status: number,
  payload: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      ...headers,
    },
  });
}

export function fail(status: number, error: string, hint?: string): Response {
  return jsonResponse(status, hint ? { error, hint } : { error });
}

export function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

/** Same shape the Python service produced: `2026-11-26T09:41:00Z`. */
export function iso(stamp: number): string {
  const date = new Date(Math.max(0, Math.floor(stamp)) * 1000);
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Canonical dashed, lower-case UUID from either spelling. */
export function dashedUuid(raw: unknown): string | null {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return null;
  const compact = text.replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/.test(compact)) return null;
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20, 32)}`;
}

export function hex(bytes: Uint8Array): string {
  let out = "";
  for (const byte of bytes) out += byte.toString(16).padStart(2, "0");
  return out;
}

/** 32 hex characters – unguessable enough to act as a media capability. */
export function randomId(): string {
  return hex(crypto.getRandomValues(new Uint8Array(16)));
}

function base64url(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64url(await crypto.subtle.sign("HMAC", key, encoder.encode(data)));
}

/** Short-lived ticket so a WebSocket can be opened without custom headers. */
export async function makeTicket(secret: string, uuid: string, ttl = 120): Promise<string> {
  const payload = `${uuid}.${nowSec() + ttl}`;
  return `${payload}.${await hmac(secret, payload)}`;
}

export async function readTicket(secret: string, ticket: string): Promise<string | null> {
  const parts = ticket.split(".");
  if (parts.length !== 3) return null;
  const [uuid, expires, signature] = parts;
  const expected = await hmac(secret, `${uuid}.${expires}`);
  if (expected !== signature) return null;
  if (Number(expires) < nowSec()) return null;
  return dashedUuid(uuid);
}

export function bearerMatches(actual: string, expected: string): boolean {
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let index = 0; index < actual.length; index += 1) {
    diff |= actual.charCodeAt(index) ^ expected.charCodeAt(index);
  }
  return diff === 0;
}

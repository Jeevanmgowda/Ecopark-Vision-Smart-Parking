// Signed requests: x-alert-timestamp is Unix seconds, x-alert-signature is the hex
// HMAC-SHA256 of "<timestamp>.<body>" with ALERT_WEBHOOK_SECRET.

const WINDOW = 300; // seconds
const used = new Map<string, number>();

export async function sign(secret: string, timestamp: string, body: string) {
  const bytes = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw", bytes.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const mac = await crypto.subtle.sign("HMAC", key, bytes.encode(`${timestamp}.${body}`));
  return [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** True once per signature. Replays are remembered by this instance, and expire everywhere after 5 minutes. */
export async function verify(secret: string, timestamp: string, signature: string, body: string, now = Date.now() / 1000) {
  if (!secret || !/^\d{1,12}$/.test(timestamp) || Math.abs(now - Number(timestamp)) > WINDOW) return false;
  const expected = await sign(secret, timestamp, body);
  let different = expected.length ^ signature.length;
  for (let i = 0; i < expected.length; i++) different |= expected.charCodeAt(i) ^ signature.charCodeAt(i);
  if (different) return false;
  for (const [key, until] of used) if (until < now) used.delete(key);
  if (used.has(expected)) return false;
  used.set(expected, now + 2 * WINDOW);
  return true;
}

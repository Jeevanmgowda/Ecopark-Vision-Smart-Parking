// Supabase Edge Function: notify-alert
// Sends alert notifications to site owners when RESEND_API_KEY is configured.

// Requires ALERT_WEBHOOK_SECRET: callers sign each request as described in verify.ts.

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { verify } from "./verify.ts";

interface AlertPayload {
  site_name?: string;
  kind: string;
  level: string;
  message: string;
  emails: string[];
}

serve(async (req: Request) => {
  if (req.method !== "POST") {
    return new Response(JSON.stringify({ error: "Method not allowed" }), { status: 405 });
  }
  const text = await req.text();
  const signed = text.length <= 16_384 && await verify(
    Deno.env.get("ALERT_WEBHOOK_SECRET") ?? "",
    req.headers.get("x-alert-timestamp") ?? "",
    req.headers.get("x-alert-signature") ?? "",
    text,
  );
  if (!signed) {
    return new Response(JSON.stringify({ error: "Invalid signature" }), { status: 401 });
  }
  let payload: AlertPayload;
  try {
    payload = JSON.parse(text);
    if (![payload.kind, payload.level, payload.message].every((x) => typeof x === "string")) throw 0;
    if (!Array.isArray(payload.emails) || payload.emails.length > 50) throw 0;
  } catch {
    return new Response(JSON.stringify({ error: "Invalid alert" }), { status: 400 });
  }
  const resendKey = Deno.env.get("RESEND_API_KEY");
  const fromEmail = Deno.env.get("ALERT_FROM_EMAIL") ?? "alerts@parksense.ai";

  if (!resendKey || !payload.emails?.length) {
    return new Response(
      JSON.stringify({ ok: true, delivered: false, reason: "RESEND_API_KEY or recipients not configured" }),
      { headers: { "Content-Type": "application/json" } },
    );
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: fromEmail,
      to: payload.emails,
      subject: `[ParkSense AI] ${payload.level.toUpperCase()}: ${payload.kind} (${payload.site_name ?? "Site"})`,
      text: `${payload.message}\n\nKind: ${payload.kind}\nLevel: ${payload.level}\n`,
    }),
  });

  if (!res.ok) {
    console.error("Email provider refused the alert:", res.status);
    return new Response(JSON.stringify({ ok: false, error: "The alert was not delivered" }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ ok: true, delivered: true }), {
    headers: { "Content-Type": "application/json" },
  });
});

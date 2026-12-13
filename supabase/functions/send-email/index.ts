// Sends approved emails from the outbox through the club Gmail account.
// Called by the admin app's "Send now" button (signed-in roster member),
// or every few minutes by the optional scheduled job (service role key).
//
// Secrets to set (supabase secrets set ...):
//   GMAIL_USER          the club Gmail address, e.g. 180dcncsu@gmail.com
//   GMAIL_APP_PASSWORD  a Gmail app password (Google Account > Security > App passwords)
//   FROM_NAME           optional display name, e.g. "180 Degrees Consulting NC State"

import { createClient } from "npm:@supabase/supabase-js@2.45.4";
import nodemailer from "npm:nodemailer@6.9.14";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const url = Deno.env.get("SUPABASE_URL")!;
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")!;
  const token = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");

  // Who is calling? Either the scheduled job (service key) or a roster member.
  if (token !== serviceKey) {
    const asUser = createClient(url, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } });
    const { data: ok, error } = await asUser.rpc("is_member");
    if (error || !ok) return json({ error: "Only people on the recruitment roster can send email." }, 403);
  }

  const user = Deno.env.get("GMAIL_USER");
  const pass = Deno.env.get("GMAIL_APP_PASSWORD");
  if (!user || !pass) return json({ error: "Email is not set up yet: add GMAIL_USER and GMAIL_APP_PASSWORD secrets." }, 500);
  const fromName = Deno.env.get("FROM_NAME") || "180 Degrees Consulting";

  let ids: string[] | null = null;
  try { const b = await req.json(); if (Array.isArray(b?.ids)) ids = b.ids; } catch { /* no body */ }

  const db = createClient(url, serviceKey);
  let q = db.from("outbox").select("id,to_email,subject,body").eq("status", "approved").order("created_at").limit(60);
  if (ids) q = q.in("id", ids);
  const { data: rows, error } = await q;
  if (error) return json({ error: error.message }, 500);
  if (!rows?.length) return json({ sent: 0, failed: 0 });

  const mail = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: { user, pass } });
  let sent = 0, failed = 0;
  for (const r of rows) {
    try {
      await mail.sendMail({ from: `"${fromName}" <${user}>`, to: r.to_email, subject: r.subject, text: r.body });
      await db.from("outbox").update({ status: "sent", sent_at: new Date().toISOString(), error: null }).eq("id", r.id);
      sent++;
    } catch (e) {
      await db.from("outbox").update({ status: "failed", error: String((e as Error)?.message || e).slice(0, 500) }).eq("id", r.id);
      failed++;
    }
    await new Promise((res) => setTimeout(res, 400)); // stay well under Gmail's rate limits
  }
  return json({ sent, failed, more: rows.length === 60 });
});

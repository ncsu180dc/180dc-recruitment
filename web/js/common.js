import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY, TIME_ZONE } from "../config.js";

export const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
export const configured = !SUPABASE_URL.includes("YOUR-PROJECT-REF");

export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

// Everything from the database is text, never markup.
export const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export const num = (v) => (v === "" || v == null || isNaN(+v) ? null : +v);
export const fmtNum = (v) => (v == null ? "–" : Number.isInteger(+v) ? String(+v) : (+v).toFixed(2).replace(/0+$/, ""));

export function fmtWhen(iso, opts = {}) {
  if (!iso) return "No time set";
  return new Date(iso).toLocaleString("en-US", { timeZone: TIME_ZONE, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", ...opts });
}
export function fmtDay(iso) {
  return new Date(iso).toLocaleDateString("en-US", { timeZone: TIME_ZONE, weekday: "long", month: "long", day: "numeric" });
}
export function fmtTime(iso) {
  return new Date(iso).toLocaleTimeString("en-US", { timeZone: TIME_ZONE, hour: "numeric", minute: "2-digit" });
}
export function dayKey(iso) {
  return new Date(iso).toLocaleDateString("en-CA", { timeZone: TIME_ZONE }); // YYYY-MM-DD
}

export function toast(msg) {
  let el = $("#toast");
  if (!el) { el = document.createElement("div"); el.id = "toast"; el.className = "toast"; el.setAttribute("role", "status"); document.body.append(el); }
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (el.hidden = true), 3800);
}

// Supabase errors raised by our SQL functions carry a readable message.
export const errText = (e) => (e?.message || String(e || "Something went wrong")).replace(/^.*?ERROR:\s*/, "");

// On phones, stacked tables label each cell with its column heading.
new MutationObserver(() => {
  for (const c of document.querySelectorAll(".stack td:not([data-l])")) {
    let i = 0, p = c;
    while ((p = p.previousElementSibling)) i += p.colSpan;
    c.dataset.l = c.closest("table").rows[0].cells[i]?.textContent || "";
  }
}).observe(document.documentElement, { childList: true, subtree: true });

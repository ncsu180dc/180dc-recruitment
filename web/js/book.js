// Public booking page for candidates. No sign-in: they enter the email they applied with.
// The database only lets someone book if that email is in this round, and only shows times
// (never who is interviewing).
import { sb, $, $$, esc, fmtDay, fmtTime, fmtWhen, dayKey, errText, configured } from "./common.js";

const LOGO = "https://cdn.prod.website-files.com/63b610d81215b25001c51b2b/6473fc49131edc263274c582_180DEGREES-FULL-CONSULTING-LANDSCAPE%20(1).avif";
const LOGO_WHITE = "https://cdn.prod.website-files.com/63b610d81215b25001c51b2b/6473fd944a0547694b03e237_180DC_Logo_white.avif";
$("#logoSlot").innerHTML = `<picture><source srcset="${LOGO_WHITE}" media="(prefers-color-scheme: dark)"><img class="logo" src="${LOGO}" alt="180 Degrees Consulting" onerror="this.closest('picture').outerHTML='<span class=&quot;logo-fallback&quot;><b>180</b> Degrees Consulting</span>'"></picture>`;

const p = new URLSearchParams(location.search);
let cycle = p.get("c");
const round = (document.body.dataset.round || p.get("r")) === "R2" ? "R2" : "R1";
const what = round === "R1" ? "behavioral interview" : "case interview";
const main = $("#main");
const st = { email: sessionStorage.getItem("bk_email") || "", me: null, open: [], pick: null, busy: false };

function head(sub) {
  return `<h1>Book your ${what}</h1><p class="lead">${sub}</p>`;
}

function askEmail(err) {
  main.innerHTML = head("Enter the NC State email you applied with to see open times.") + `
    <form class="who" id="who"><label>Your email<input id="em" type="email" autocomplete="email" required placeholder="unityid@ncsu.edu" value="${esc(st.email)}"></label>
    <button class="btn p" type="submit">See times</button></form>
    ${err ? `<p class="err" role="alert">${esc(err)}</p>` : ""}`;
  $("#who").onsubmit = async (e) => { e.preventDefault(); st.email = $("#em").value.trim().toLowerCase(); sessionStorage.setItem("bk_email", st.email); await load(); };
  $("#em").focus();
}

async function load(msg) {
  main.innerHTML = `<p class="mute">Loading…</p>`;
  const [me, open] = await Promise.all([
    sb.rpc("public_my_booking", { p_cycle: cycle, p_round: round, p_email: st.email }),
    sb.rpc("public_open_slots", { p_cycle: cycle, p_round: round }),
  ]);
  if (me.error || open.error) return askEmail("Something went wrong loading times. Try again in a minute.");
  if (!me.data.ok) return askEmail(me.data.error);
  st.me = me.data; st.open = open.data || []; st.pick = null;
  show(msg);
}

function show(msg) {
  const mine = st.me.slot;
  const days = [...new Set(st.open.map((s) => dayKey(s.starts_at)))];
  if (mine?.locked) {
    main.innerHTML = head(`Hi ${esc(st.me.first || "there")}! You're booked.`) + `${msg ? `<p role="status"><b>${esc(msg)}</b></p>` : ""}
      <div class="booked"><span class="small">Your ${what}</span><b class="big">${esc(fmtWhen(mine.starts_at))}</b>
      <span>${esc(mine.minutes)} minutes${mine.room ? ` · ${esc(mine.room)}` : ""}</span></div>
      <p>To change your time, reply to your invite email.</p>
      <p class="small"><a href="#" id="other">Not ${esc(st.email)}?</a></p>`;
    $("#other").onclick = (e) => { e.preventDefault(); st.email = ""; sessionStorage.removeItem("bk_email"); askEmail(); };
    return;
  }
  main.innerHTML = head(`Hi ${esc(st.me.first || "there")}! ${mine ? "You're booked. You can switch to another open time below." : "Pick a time that works for you."}`) + `
    ${msg ? `<p role="status"><b>${esc(msg)}</b></p>` : ""}
    ${mine ? `<div class="booked"><span class="small">Your ${what}</span><b class="big">${esc(fmtWhen(mine.starts_at))}</b>
      <span>${esc(mine.minutes)} minutes${mine.room ? ` · ${esc(mine.room)}` : ""}</span></div>` : ""}
    ${days.length ? days.map((d) => {
      const ss = st.open.filter((s) => dayKey(s.starts_at) === d);
      return `<h2 class="day">${esc(fmtDay(ss[0].starts_at))}</h2><div class="times">${ss.map((s) => `<button type="button" data-slot="${esc(s.id)}" aria-pressed="false">${esc(fmtTime(s.starts_at))}<small>${esc(s.minutes)} min</small></button>`).join("")}</div>`;
    }).join("") : `<p class="mute">${mine ? "There are no other open times right now." : "There are no open times right now. Check back soon, or reply to your invite email."}</p>`}
    <div class="bar2"><button class="btn p" type="button" id="go" disabled>${mine ? "Switch to this time" : "Book this time"}</button>
      <span id="sel" class="small mute">No time selected</span>
      <a href="#" id="other" class="small" style="margin-left:auto">Not ${esc(st.email)}?</a></div>
    <p id="err" class="err" role="alert"></p>`;
  $$("[data-slot]").forEach((b) => (b.onclick = () => {
    st.pick = b.dataset.slot;
    $$("[data-slot]").forEach((x) => x.setAttribute("aria-pressed", x === b));
    const s = st.open.find((x) => x.id === st.pick);
    $("#sel").textContent = fmtWhen(s.starts_at); $("#go").disabled = false;
  }));
  $("#other").onclick = (e) => { e.preventDefault(); st.email = ""; sessionStorage.removeItem("bk_email"); askEmail(); };
  $("#go").onclick = book;
}

async function book() {
  if (!st.pick || st.busy) return;
  st.busy = true; $("#go").disabled = true; $("#go").textContent = "Booking…";
  const { data, error } = await sb.rpc("public_book", { p_cycle: cycle, p_round: round, p_email: st.email, p_slot: st.pick });
  st.busy = false;
  if (error || !data?.ok) {
    $("#err").textContent = error ? errText(error) : data.error;
    $("#go").disabled = false; $("#go").textContent = "Try again";
    const open = await sb.rpc("public_open_slots", { p_cycle: cycle, p_round: round });
    if (!open.error) { st.open = open.data || []; }
    return;
  }
  await load(data.moved ? "Done! Your interview has been moved." : "You're booked! See you then.");
  window.scrollTo(0, 0);
}

(async () => {
  if (configured && !cycle) { const { data } = await sb.rpc("public_active_cycle"); cycle = data || null; }
  if (!configured || !cycle) main.innerHTML = head("Interview booking isn't open right now. Please use the link from your invite email.");
  else if (st.email) load(); else askEmail();
})();

import { sb, $, $$, esc, num, fmtNum, fmtWhen, fmtDay, fmtTime, dayKey, toast, errText, configured } from "./common.js";
import { TIME_ZONE } from "../config.js";
import { FIELDS, parseCSV, guessMap, buildRows } from "./importer.js";

/* ============================== state ============================== */
const S = {
  me: null, members: [], cycles: [], cur: null, templates: [], settings: {},
  apps: [], scores: {}, slots: [], reviews: [], outbox: [], events: [], assign: [], imp: null, secret: null,
  ui: { track: "All", q: "", closed: false, round: "R1", rankTrack: "Consultant", box: "pending", openId: null, layout: "board", sort: "stage" },
};
try { Object.assign(S.ui, JSON.parse(localStorage.getItem("rh-ui") || "{}"), { openId: null, q: "", reveal: false }); } catch {}
const keepUI = () => { try { localStorage.setItem("rh-ui", JSON.stringify({ ...S.ui, reveal: false, cycle: S.cur?.id })); } catch {} };
const isAdmin = () => S.me?.role === "admin";
const view = $("#view");

const STAGES = ["Applied", "Round 1", "Round 2", "Offer pending", "Member"];
const CLOSED = ["Waitlist", "Cut at app", "Cut at R1", "Cut at R2", "No reply", "Declined"];
const ORDER = [...STAGES, ...CLOSED];
const reached = (a) => {
  const i = STAGES.indexOf(a.stage);
  if (i >= 0) return i;
  if (["Waitlist", "No reply", "Declined"].includes(a.stage)) return 3;
  return a.stage === "Cut at R2" ? 2 : a.stage === "Cut at R1" ? 1 : 0;
};
const A = (id) => S.apps.find((a) => a.id === id);
const fullName = (a) => `${a.first_name} ${a.last_name}`.trim();
// Blind screening: while an applicant is still "Applied", hide who they are.
const isBlind = (a) => !!(a && S.cur?.blind_screening && a.stage === "Applied" && !S.ui.reveal);
const blindNo = (a) => `#${String(a.blind_no ?? "?").padStart(3, "0")}`;
const label = (a) => (isBlind(a) ? `Applicant ${blindNo(a)}` : fullName(a));
// In blind mode, drop answers that identify the person (email, name, phone, year...) and mask any email typed into other answers.
const EMAIL_RE = /[^\s@<>()"',;:]+@[^\s@<>()"',;:]+\.[a-z]{2,}/gi;
const ID_Q = /e-?mail|\bnames?\b|phone|linkedin|unity ?id|student id|\byear\b|grade|class standing|class of|graduat|pronouns?|gender|hometown|resume link/i;
const blindAnswers = (list) => (list || [])
  .filter((x) => !(String(x.q || "").length <= 70 && ID_Q.test(x.q || "")) && !/^\s*\S+@\S+\s*$/.test(x.a || ""))
  .map((x) => ({ q: x.q, a: String(x.a || "").replace(EMAIL_RE, "[email hidden]") }));
// Votes are stored as Yes / Maybe / No and shown as Green / Yellow / Red.
const VOTE = { Yes: ["Green", "g"], Maybe: ["Yellow", "y"], No: ["Red", "r"] };
const VPTS = { Yes: 2, Maybe: 1, No: 0 };
const voteDot = (v) => (v && VOTE[v] ? `<span class="vote ${VOTE[v][1]}">${VOTE[v][0]}</span>` : '<span class="vote none">Not yet</span>');
const assignedTo = (appId) => S.assign.filter((x) => x.applicant_id === appId).map((x) => x.member_id);
const myVote = (appId) => S.reviews.find((r) => r.applicant_id === appId && r.member_id === S.me?.id)?.vote || null;
const memberName = (id) => S.members.find((m) => m.id === id)?.name || "";
const tag = (t) => `<span class="tag ${t === "DCP" ? "d" : ""}">${t === "Consultant" ? "C" : esc(t)}</span>`;
const sc = (id) => S.scores[id] || {};
const slotFor = (id, round) => S.slots.find((s) => s.applicant_id === id && s.round === round);
const eventFor = (slotId) => S.events.find((e) => e.slot_id === slotId && e.status === "matched");
const lastSync = () => { try { return JSON.parse(S.settings.calendar_last_sync || "null"); } catch { return null; } };
function ago(iso) {
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : fmtWhen(iso);
}

/* ============================== logo ============================== */
// Official 180DC logo, served from 180dc.org. If it can't load, a text wordmark shows instead.
const LOGO = "https://cdn.prod.website-files.com/63b610d81215b25001c51b2b/6473fc49131edc263274c582_180DEGREES-FULL-CONSULTING-LANDSCAPE%20(1).avif";
const LOGO_WHITE = "https://cdn.prod.website-files.com/63b610d81215b25001c51b2b/6473fd944a0547694b03e237_180DC_Logo_white.avif";
const logoHTML = (h = 46) => `<picture><source srcset="${LOGO_WHITE}" media="(prefers-color-scheme: dark)"><img class="logo" src="${LOGO}" alt="180 Degrees Consulting" style="height:${h}px" onerror="this.closest('picture').outerHTML='<span class=&quot;logo-fallback&quot;><b>180</b> Degrees Consulting</span>'"></picture>`;
$("#logoSlot").innerHTML = logoHTML();

/* ============================== auth ============================== */
async function start() {
  if (!configured) { view.innerHTML = `<div class="empty"><h2>Not connected yet</h2><p>Add your Supabase project URL and anon key to <code>config.js</code>. The README walks through it.</p></div>`; return; }
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return loginScreen();
  const { data: me } = await sb.rpc("me");
  if (!me?.id) {
    view.innerHTML = `<div class="login"><h2>Not on the roster</h2><p>${esc(session.user.email)} isn't on the recruitment roster. Ask an admin to add your email in Settings, then sign in again.</p><button class="btn" id="so" type="button">Sign out</button></div>`;
    $("#so").onclick = signOut; return;
  }
  S.me = me;
  $("#hdr").hidden = false;
  await loadGlobal();
  S.cur = S.cycles.find((c) => c.id === S.ui.cycle) || S.cycles.find((c) => c.status === "active") || S.cycles[0] || null;
  renderCycleSelect();
  await loadCycle();
}
function loginScreen() {
  view.innerHTML = `<div class="login">${logoHTML(56)}<h2 style="font-size:40px;margin-top:28px">Recruitment</h2><p>Sign in with the email on the exec roster. We'll email you a one-time sign-in link.</p>
    <form id="lf"><label>Email<input id="le" type="email" autocomplete="email" required></label><p><button class="btn p" type="submit">Email me a link</button></p><p id="lm" role="status"></p></form></div>`;
  $("#lf").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("#lf button");
    if (btn.disabled) return;
    btn.disabled = true; btn.textContent = "Sending…";
    const { error } = await sb.auth.signInWithOtp({ email: $("#le").value.trim().toLowerCase(), options: { emailRedirectTo: location.origin + location.pathname } });
    $("#lm").textContent = error ? errText(error) : "Check your inbox (and spam) for the sign-in link. You can close this tab.";
    if (error) { btn.disabled = false; btn.textContent = "Email me a link"; }
  };
}
async function signOut() { await sb.auth.signOut(); location.reload(); }
sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_IN" && !S.me) start(); });

/* ============================== data ============================== */
async function q(promise) {
  const { data, error } = await promise;
  if (error) { toast(errText(error)); throw error; }
  return data;
}
async function loadGlobal() {
  const [m, c, t, st, ac] = await Promise.all([
    q(sb.from("members").select("*").order("name")),
    q(sb.from("cycles").select("*").order("created_at", { ascending: false })),
    q(sb.from("email_templates").select("*").order("key")),
    q(sb.from("app_settings").select("*")),
    q(sb.from("applicants").select("cycle_id")),
  ]);
  S.counts = {}; ac.forEach((r) => (S.counts[r.cycle_id] = (S.counts[r.cycle_id] || 0) + 1));
  S.members = m; S.cycles = c; S.templates = t; S.settings = Object.fromEntries(st.map((x) => [x.key, x.value]));
}
async function loadCycle() {
  if (!S.cur) { render(); return; }
  const id = S.cur.id;
  const [apps, scores, slots, reviews, outbox, events, assign] = await Promise.all([
    q(sb.from("applicants").select("*").eq("cycle_id", id).order("created_at")),
    q(sb.from("applicant_scores").select("*").eq("cycle_id", id)),
    q(sb.from("slots").select("*").eq("cycle_id", id).order("starts_at", { nullsFirst: false })),
    q(sb.from("reviews").select("*, applicants!inner(cycle_id)").eq("applicants.cycle_id", id)),
    q(sb.from("outbox").select("*, applicants!inner(cycle_id, first_name, last_name, track, team)").eq("applicants.cycle_id", id).order("created_at", { ascending: false })),
    q(sb.from("calendar_events").select("*").eq("cycle_id", id).order("starts_at")),
    // tolerant: before 002_screening.sql is run, the table doesn't exist yet and screening just shows as empty
    sb.from("screen_assignments").select("applicant_id, member_id, applicants!inner(cycle_id)").eq("applicants.cycle_id", id).then(({ data }) => data || []),
  ]);
  Object.assign(S, { apps, slots, reviews, outbox, events, assign, scores: Object.fromEntries(scores.map((s) => [s.applicant_id, s])) });
  keepUI();
  render();
}
async function updApp(id, patch) {
  await q(sb.from("applicants").update(patch).eq("id", id));
  await loadCycle();
}
async function updSlot(id, patch) {
  await q(sb.from("slots").update(patch).eq("id", id));
  await loadCycle();
}

/* ============================== chrome ============================== */
function renderCycleSelect() {
  $("#cycle").innerHTML = S.cycles.length ? S.cycles.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}${c.status === "active" ? " (active)" : c.status === "archived" ? " (archived)" : " (setting up)"}</option>`).join("") : "<option>No cycles yet</option>";
  if (S.cur) $("#cycle").value = S.cur.id;
}
$("#cycle").onchange = (e) => { S.cur = S.cycles.find((c) => c.id === e.target.value); S.imp = null; loadCycle(); };
$("#refresh").onclick = async () => { await loadGlobal(); S.cur = S.cycles.find((c) => c.id === S.cur?.id) || S.cur; await loadCycle(); toast("Up to date"); };
$("#out").onclick = signOut;
window.addEventListener("hashchange", render);
window.addEventListener("focus", () => {
  const el = document.activeElement;
  const typing = el && /INPUT|TEXTAREA|SELECT/.test(el.tagName);
  if (S.me && S.cur && !typing && route() !== "import") loadCycle(); // pick up changes teammates and the calendar made
});

// Tabs in the nav. Import lives under Candidates and Final list under Rankings (sub-tabs).
const ROUTES = [["home", "Home"], ["pipeline", "Candidates"], ["screening", "Screening"], ["interviews", "Interviews"], ["rankings", "Rankings"], ["outbox", "Outbox"], ["settings", "Settings"]];
const SUB = { import: "pipeline", final: "rankings" };
const SUBTABS = { pipeline: [["pipeline", "All candidates"], ["import", "Import Google Form CSV"]], rankings: [["rankings", "Rankings"], ["final", "Final list"]] };
const route = () => { const r = location.hash.slice(1); return ROUTES.some(([k]) => k === r) || SUB[r] ? r : "home"; };

// Re-rendering replaces the DOM; put focus back on the same field afterwards.
function focusSel() {
  const el = document.activeElement;
  if (!el || !el.closest?.("#view,#drawer") || !/INPUT|TEXTAREA|SELECT|BUTTON/.test(el.tagName)) return null;
  if (el.id) return "#" + CSS.escape(el.id);
  const attrs = [...el.attributes].filter((x) => x.name.startsWith("data-")).map((x) => `[${x.name}="${CSS.escape(x.value)}"]`).join("");
  return attrs ? (el.closest("#drawer") ? "#drawer " : "#view ") + attrs : null;
}
function render() {
  const sel = focusSel();
  renderInner();
  if (sel) { const el = document.querySelector(sel); if (el && el !== document.activeElement) el.focus({ preventScroll: true }); }
}
function renderInner() {
  const r = route();
  const pend = S.outbox.filter((o) => ["pending", "approved", "failed"].includes(o.status)).length;
  const unm = S.events.filter((e) => e.status === "unmatched").length;
  const todo = S.me ? S.assign.filter((x) => x.member_id === S.me.id && A(x.applicant_id)?.stage === "Applied" && !myVote(x.applicant_id)).length : 0;
  const badge = (k) => (k === "outbox" ? pend : k === "interviews" ? unm : k === "screening" ? todo : 0);
  const top = SUB[r] || r;
  $("#tabs").innerHTML = ROUTES.map(([k, l]) => `<a href="#${k}" ${k === top ? 'aria-current="page"' : ""}>${l}${badge(k) ? `<span class="n">${badge(k)}</span>` : ""}</a>`).join("");
  if (!S.cur && r !== "settings") {
    view.innerHTML = `<div class="empty"><h2>No recruitment cycle yet</h2><p>${isAdmin() ? "Create one in Settings." : "Ask an admin to create one."}</p>${isAdmin() ? `<a class="btn p" href="#settings" style="display:inline-block;text-decoration:none;padding-top:10px">Go to Settings</a>` : ""}</div>`;
    return;
  }
  ({ home: vHome, pipeline: vPipeline, import: vImport, screening: vScreening, interviews: vInterviews, rankings: vRankings, final: vFinal, outbox: vOutbox, settings: vSettings })[r]();
  if (SUBTABS[top]) view.insertAdjacentHTML("afterbegin", `<div class="subnav">${SUBTABS[top].map(([k, l]) => `<a href="#${k}" ${k === r ? 'aria-current="page"' : ""}>${l}</a>`).join("")}</div>`);
  if (S.ui.openId && $("#drawer").open) drawer(S.ui.openId, true);
}
/* ============================== home ============================== */
function vHome() {
  const c = S.cur, me = S.me, ad = isAdmin();
  const now = Date.now(), week = now + 7 * 864e5;
  const cnt = (st) => S.apps.filter((a) => a.stage === st).length;
  const strip = [["Applied", "Applied", cnt("Applied")], ["Round 1", "Round 1", cnt("Round 1")], ["Round 2", "Round 2", cnt("Round 2")],
    ["Offer pending", "Offers out", cnt("Offer pending")], ["Member", "Members", cnt("Member")], [null, "Cut or waitlisted", S.apps.filter((a) => CLOSED.includes(a.stage)).length]];
  // my screening
  const mine = myQueue(), mineLeft = mine.filter((a) => !myVote(a.id));
  // interviews
  const upcoming = S.slots.filter((s) => s.applicant_id && s.starts_at && +new Date(s.starts_at) > now - 36e5 && +new Date(s.starts_at) < week).sort((x, y) => x.starts_at.localeCompare(y.starts_at));
  const myIv = upcoming.filter((s) => s.exec_id === me.id || s.shadow_id === me.id);
  const openTimes = S.slots.filter((s) => !s.applicant_id && s.starts_at && +new Date(s.starts_at) > now).length;
  const notBooked = ["R1", "R2"].map((R) => S.apps.filter((a) => a.stage === (R === "R1" ? "Round 1" : "Round 2") && !slotFor(a.id, R)).length);
  const toRate = S.slots.filter((s) => s.applicant_id && s.starts_at && +new Date(s.starts_at) < now && ((s.exec_id === me.id && s.rating == null) || (s.shadow_id === me.id && s.rating2 == null)));
  // email + decisions
  const emails = S.outbox.filter((o) => ["pending", "approved", "failed"].includes(o.status)).length;
  const voted = (appId, mid) => S.reviews.some((r) => r.applicant_id === appId && r.member_id === mid && r.vote);
  const screened = S.apps.filter((a) => a.stage === "Applied" && assignedTo(a.id).length && assignedTo(a.id).every((m) => voted(a.id, m))).length;
  const rated = (R, st) => S.apps.filter((a) => a.stage === st && S.slots.some((s) => s.applicant_id === a.id && s.round === R && s.rating != null)).length;
  const who = (s) => esc([memberName(s.exec_id), memberName(s.shadow_id)].filter(Boolean).join(" + ")) || '<span class="mute">No interviewer yet</span>';
  const ivRow = (s) => { const a = A(s.applicant_id); return `<tr class="click" data-open="${esc(a?.id || "")}"><td class="n nowrap">${esc(fmtWhen(s.starts_at))}</td><td>${esc(s.room || "")}</td><td><b>${esc(a ? label(a) : "")}</b>${a ? tag(a.track) : ""}</td><td class="small">${s.round}</td><td class="small">${who(s)}</td></tr>`; };
  const todo = [];
  if (mineLeft.length) todo.push(`<b>${mineLeft.length}</b> application${mineLeft.length === 1 ? "" : "s"} to screen <button class="btn p s" type="button" id="hScreen">${mineLeft.length < mine.length ? "Continue" : "Start"} screening →</button>`);
  if (toRate.length) todo.push(`<b>${toRate.length}</b> interview${toRate.length === 1 ? "" : "s"} you did need a rating <a href="#interviews">Rate them</a>`);
  if (ad && screened) todo.push(`<b>${screened}</b> fully screened, waiting on a decision <a href="#screening">Go through results</a>`);
  if (ad && rated("R1", "Round 1")) todo.push(`<b>${rated("R1", "Round 1")}</b> rated in round 1, waiting on a decision <a href="#rankings">Rankings</a>`);
  if (ad && rated("R2", "Round 2")) todo.push(`<b>${rated("R2", "Round 2")}</b> rated in round 2, waiting on a decision <a href="#rankings">Rankings</a>`);
  if (emails) todo.push(`<b>${emails}</b> email${emails === 1 ? "" : "s"} waiting to send <a href="#outbox">Outbox</a>`);
  view.innerHTML = `
  <div class="hello"><h2>Hi ${esc((me.name || "").split(" ")[0] || "there")}</h2><p class="mute">${esc(c.name)} · ${esc(c.status === "active" ? "active cycle" : c.status === "setup" ? "setting up" : "archived")}</p></div>
  <div class="strip">${strip.map(([st, l, v]) => `<a href="#pipeline" ${st ? `data-stage="${esc(st)}"` : ""}><b>${v}</b><span>${l}</span></a>`).join("")}</div>
  <div class="homegrid">
    <section class="hcard"><h3>Needs you</h3>${todo.length ? `<ul class="todo">${todo.map((t) => `<li>${t}</li>`).join("")}</ul>` : '<p class="mute">You\'re all caught up.</p>'}</section>
    <section class="hcard"><h3>Your interviews this week</h3>${myIv.length ? `<ul class="todo">${myIv.map((s) => { const a = A(s.applicant_id); return `<li><a href="#" data-open="${esc(a?.id || "")}" style="margin:0;text-decoration:none;color:inherit"><b>${esc(fmtWhen(s.starts_at))}</b><br><span class="small">${esc(a ? label(a) : "")} · ${s.round}${s.room ? " · " + esc(s.room) : ""}</span></a></li>`; }).join("")}</ul>` : '<p class="mute">You\'re not on any interviews in the next 7 days.</p>'}</section>
    <section class="hcard"><h3>Booking</h3>
      <p><b>${openTimes}</b> open time${openTimes === 1 ? "" : "s"} left · <b>${upcoming.length}</b> booked this week</p>
      ${notBooked[0] ? `<p class="small">${notBooked[0]} in Round 1 haven't booked yet.</p>` : ""}${notBooked[1] ? `<p class="small">${notBooked[1]} in Round 2 haven't booked yet.</p>` : ""}
      <p><a href="#interviews">Interviews and open times →</a></p></section>
  </div>
  <h2 class="sec">All interviews this week <span class="mute small">${upcoming.length}</span></h2>
  ${upcoming.length ? `<table class="stack"><thead><tr><th>When</th><th>Room</th><th>Candidate</th><th>Round</th><th>Interviewing</th></tr></thead><tbody>${upcoming.map(ivRow).join("")}</tbody></table>` : '<p class="mute">Nothing booked in the next 7 days.</p>'}`;
  $("#hScreen") && ($("#hScreen").onclick = () => { const n = mineLeft[0]; if (n) drawer(n.id); });
  $$("[data-stage]", view).forEach((el) => (el.onclick = () => { S.ui.layout = "board"; if (CLOSED.includes(el.dataset.stage)) S.ui.closed = true; keepUI(); }));
  bindCommon();
}
function trackSeg() {
  return `<div class="seg" role="group" aria-label="Track">${["All", "Consultant", "DCP"].map((t) => `<button type="button" data-track="${t}" aria-pressed="${S.ui.track === t}">${t}</button>`).join("")}</div>`;
}
function bindCommon() {
  $$("[data-track]", view).forEach((b) => (b.onclick = () => { S.ui.track = b.dataset.track; keepUI(); render(); }));
  const s = $("#q", view);
  if (s) s.oninput = () => { S.ui.q = s.value; const p = s.selectionStart; render(); const n = $("#q", view); n.focus(); n.setSelectionRange(p, p); };
  $$("[data-open]", view).forEach((el) => (el.onclick = (e) => { if (e.target.closest("a[href^='http']")) return; e.preventDefault(); drawer(el.dataset.open); }));
}
const filtered = () => {
  const qq = S.ui.q.trim().toLowerCase();
  const hay = (a) => (isBlind(a) ? `${label(a)} ${blindNo(a)} ${a.major || ""}` : `${fullName(a)} ${a.email} ${a.personal_email || ""} ${a.major || ""}`).toLowerCase();
  return S.apps.filter((a) => (S.ui.track === "All" || a.track === S.ui.track) && (!qq || hay(a).includes(qq)));
};
const chip = (d) => !d ? '<span class="mute">–</span>' : `<span class="chip ${["No", "Declined"].includes(d) ? "n" : ["Yes", "Accepted"].includes(d) ? "" : "w"}">${esc(d === "Yes" ? "Advance" : d === "No" ? "Cut" : d)}</span>`;

/* ============================== candidates (board or table) ============================== */
function vPipeline() {
  const list = filtered();
  const score = (a) => sc(a.id).final_score ?? sc(a.id).r2_rating ?? sc(a.id).r1_rating ?? -1;
  const lay = S.ui.layout;
  const head = `<div class="bar"><input type="search" id="q" placeholder="Search name, email or major" aria-label="Search" value="${esc(S.ui.q)}">${trackSeg()}
      <div class="seg" role="group" aria-label="Layout">${[["board", "Board"], ["table", "Table"]].map(([k, l]) => `<button type="button" data-lay="${k}" aria-pressed="${lay === k}">${l}</button>`).join("")}</div>
      ${lay === "board" ? `<button class="btn" type="button" id="closed">${S.ui.closed ? "Hide" : "Show"} cut and waitlist</button>` : ""}</div>`;
  if (!S.apps.length) {
    view.innerHTML = head + `<div class="empty"><h2>No candidates yet</h2><p>Download your Google Form responses as a CSV and bring them in on the Import tab.</p><a class="btn p" href="#import" style="display:inline-block;text-decoration:none;padding-top:10px">Import a CSV</a></div>`;
  } else if (lay === "table") {
    const votes = (id) => S.reviews.filter((r) => r.applicant_id === id);
    const keyF = { name: (a) => label(a).toLowerCase(), stage: (a) => ORDER.indexOf(a.stage) * 1e4 - score(a), track: (a) => a.track, submitted: (a) => a.submitted_at || a.created_at, score: (a) => -score(a) };
    const sorted = [...list].sort((x, y) => { const k = keyF[S.ui.sort] || keyF.stage; const a = k(x), b = k(y); return a < b ? -1 : a > b ? 1 : fullName(x).localeCompare(fullName(y)); });
    const th = (k, l) => `<th><button type="button" class="sort" data-sort="${k}" aria-pressed="${S.ui.sort === k}">${l}</button></th>`;
    view.innerHTML = head + `<p class="mute small">${list.length} of ${S.apps.length} candidates</p>
      <div class="scroll"><table class="stack"><thead><tr>${th("name", "Name")}${th("track", "Track")}<th>Year · Major</th>${th("submitted", "Applied")}<th>Votes</th><th>R1</th><th>R2</th>${th("score", "Final")}${th("stage", "Stage")}</tr></thead><tbody>
      ${sorted.map((a) => { const s = sc(a.id); const v = votes(a.id); return `<tr class="click ${a.stage.startsWith("Cut") ? "cut" : ""}" data-open="${esc(a.id)}">
        <td><b>${esc(label(a))}</b><div class="mute small" style="overflow-wrap:anywhere">${isBlind(a) ? "Blind screening" : esc(a.email)}</div></td><td>${tag(a.track)}</td>
        <td>${esc((isBlind(a) ? [a.major] : [a.year, a.major]).filter(Boolean).join(" · "))}</td><td class="small">${esc((a.submitted_at || a.created_at) ? fmtWhen(a.submitted_at || a.created_at, { weekday: undefined, hour: undefined, minute: undefined }) : "")}</td>
        <td class="small">${v.length ? v.map((r) => `${esc(memberName(r.member_id))} ${voteDot(r.vote)}`).join("<br>") : '<span class="mute">None</span>'}</td>
        <td class="n">${fmtNum(s.r1_rating)}</td><td class="n">${fmtNum(s.r2_rating)}</td><td class="n" style="color:var(--brandink)">${fmtNum(s.final_score)}</td><td>${esc(a.stage)}</td></tr>`; }).join("")}
      </tbody></table></div>`;
  } else {
    const by = {};
    list.forEach((a) => (by[a.stage] ||= []).push(a));
    const cols = S.ui.closed ? ORDER : STAGES;
    view.innerHTML = head + `<div class="board">${cols.map((st) => {
      const l = (by[st] || []).sort((x, y) => score(y) - score(x) || label(x).localeCompare(label(y), undefined, { numeric: true }));
      return `<div class="col"><h3>${esc(st)}<em>${l.length}</em></h3>${l.map(card).join("") || '<p class="mute small">Nobody here.</p>'}</div>`;
    }).join("")}</div>
`;
  }
  $("#closed") && ($("#closed").onclick = () => { S.ui.closed = !S.ui.closed; keepUI(); render(); });
  $$("[data-lay]", view).forEach((b) => (b.onclick = () => { S.ui.layout = b.dataset.lay; keepUI(); render(); }));
  $$("[data-sort]", view).forEach((b) => (b.onclick = (e) => { e.stopPropagation(); S.ui.sort = b.dataset.sort; keepUI(); render(); }));
  bindCommon();
}
function card(a) {
  const s = sc(a.id);
  const bits = [];
  if (a.stage === "Applied") {
    const who = assignedTo(a.id), done = S.reviews.filter((r) => r.applicant_id === a.id && r.vote).length;
    bits.push(who.length ? `${done} of ${who.length} screened` : `${done} review${done === 1 ? "" : "s"} · no reviewers yet`);
  }
  if (s.r1_rating != null) bits.push("R1 " + fmtNum(s.r1_rating));
  if (s.r2_rating != null) bits.push("R2 " + fmtNum(s.r2_rating));
  if (s.final_score != null) bits.push("Final " + fmtNum(s.final_score));
  const rnd = a.stage === "Round 1" ? "R1" : a.stage === "Round 2" ? "R2" : null;
  if (rnd) { const sl = slotFor(a.id, rnd); bits.push(sl?.starts_at ? fmtWhen(sl.starts_at) : "Not booked"); }
  if (a.stage === "Member") bits.push(a.team || "No team yet");
  return `<button type="button" class="card" data-open="${esc(a.id)}"><b>${esc(label(a))}${tag(a.track)}</b><small>${esc(bits.join(" · ") || a.major || "")}</small></button>`;
}

/* ============================== import (Google Form CSV) ============================== */
function vImport() {
  const I = S.imp;
  const ready = I && I.headers.length;
  view.innerHTML = `<h2 class="sec" style="margin-top:0">Import Google Form responses</h2>
    <ol class="steps-list small">
      <li>In Google Forms, open <b>Responses</b>, then the three-dot menu, then <b>Download responses (.csv)</b>. Or, in the linked Google Sheet, use <b>File → Download → Comma-separated values</b>.</li>
      <li>Drop the file below and check how each column is read. The app remembers your choices for next time.</li>
      <li>Re-import whenever new responses come in. People already here are updated, never duplicated, and their votes, ratings and decisions are kept.</li>
    </ol>
    <label class="drop" id="drop"><input type="file" id="file" accept=".csv,text/csv"><b>${ready ? esc(I.fileName) : "Choose a CSV file"}</b><span class="mute small">${ready ? `${I.rows.length} responses · ${I.headers.length} columns · choose another file to replace it` : "or drag it here"}</span></label>
    <p class="mute small">Importing into <b>${esc(S.cur.name)}</b>. Switch cycles at the top of the page.</p>
    ${ready ? importPanel(I) : ""}`;
  const f = $("#file");
  f.onchange = () => f.files[0] && readFile(f.files[0]);
  const d = $("#drop");
  d.ondragover = (e) => { e.preventDefault(); d.classList.add("on"); };
  d.ondragleave = () => d.classList.remove("on");
  d.ondrop = (e) => { e.preventDefault(); d.classList.remove("on"); const file = e.dataTransfer.files[0]; if (file) readFile(file); };
  if (!ready) return;
  $$("[data-col]", view).forEach((s) => (s.onchange = () => { I.map[+s.dataset.col] = s.value; render(); }));
  $$("[name=tm]", view).forEach((r) => (r.onchange = () => { I.trackMode = r.value; render(); }));
  $("#impGo").onclick = runImport;
  $("#impReset").onclick = () => { S.imp = null; render(); };
}
async function readFile(file) {
  if (file.size > 15e6) { toast("That file is too big for a form export. Check you picked the right one."); return; }
  const text = await file.text();
  const { headers, rows } = parseCSV(text);
  if (!headers.length || !rows.length) { toast("That file has no responses in it."); return; }
  const map = guessMap(headers, rows, S.cur.import_map || {});
  const guessTrack = /dcp|developing/i.test(file.name) ? "DCP" : /consult/i.test(file.name) ? "Consultant" : null;
  S.imp = { fileName: file.name, headers, rows, map, guess: guessMap(headers, rows), trackMode: map.includes("track") ? "column" : guessTrack || "Consultant", done: null };
  render();
}
function importPanel(I) {
  const built = buildRows(I.headers, I.rows, I.map, I.trackMode);
  const have = new Set(S.apps.map((a) => a.email));
  const add = built.rows.filter((r) => !have.has(r.email)), upd = built.rows.filter((r) => have.has(r.email));
  const hasTrackCol = I.map.includes("track");
  const sample = (k) => esc((I.rows.find((r) => r[k]) || [])[k] || "").slice(0, 70);
  const missing = ["email", "first_name"].filter((f) => !I.map.includes(f) && !(f === "first_name" && I.map.includes("full_name")));
  return `<div class="panel"><h3>1. Track</h3>
    <div class="row">${hasTrackCol ? `<label class="row"><input type="radio" name="tm" value="column" ${I.trackMode === "column" ? "checked" : ""}> Read it from the Track column</label>` : ""}
      <label class="row"><input type="radio" name="tm" value="Consultant" ${I.trackMode === "Consultant" ? "checked" : ""}> Everyone in this file is a Consultant applicant</label>
      <label class="row"><input type="radio" name="tm" value="DCP" ${I.trackMode === "DCP" ? "checked" : ""}> Everyone in this file is a DCP applicant</label></div>
    ${!hasTrackCol ? "" : built.unclearTrack ? `<p class="small" style="color:var(--redink)">${built.unclearTrack} responses don't say Consultant or DCP; they'll come in as Consultant.</p>` : ""}
  </div>
  <div class="panel"><h3>2. Columns</h3>

    ${missing.length ? `<p class="note"><b>Pick a column for ${missing.map((m) => FIELDS.find((f) => f[0] === m)[1]).join(" and ")}.</b> Each person is matched by NC State email.</p>` : ""}
    <div class="scroll"><table class="stack map"><thead><tr><th>Column in your file</th><th>Example</th><th>Read as</th></tr></thead><tbody>
    ${I.headers.map((h, k) => `<tr class="${I.map[k] === "skip" ? "cut" : ""}"><td>${esc(h.length > 110 ? h.slice(0, 110) + "…" : h)}</td><td class="mute small">${sample(k)}</td>
      <td><select data-col="${k}" aria-label="Read ${esc(h.slice(0, 40))} as">${FIELDS.map(([v, l]) => `<option value="${v}" ${I.map[k] === v ? "selected" : ""}>${l}</option>`).join("")}</select></td></tr>`).join("")}
    </tbody></table></div></div>
  <div class="panel"><h3>3. Check and import</h3>
    <div class="nums mini"><div><b>${add.length}</b><span>new</span></div><div><b>${upd.length}</b><span>already here, will update</span></div><div><b>${built.problems.length}</b><span>can't import</span></div></div>
    ${built.dupes ? `<p class="mute small">${built.dupes} people submitted more than once; their latest response is used.</p>` : ""}
    ${built.problems.length ? `<details class="small"><summary>Rows that can't be imported</summary><p>${built.problems.map(esc).join("<br>")}</p></details>` : ""}
    ${add.length ? `<p class="small"><b>New:</b> ${add.slice(0, 12).map((r) => esc(`${r.first_name} ${r.last_name}`.trim())).join(", ")}${add.length > 12 ? ` and ${add.length - 12} more` : ""}</p>` : ""}
    <p class="row"><button class="btn p" type="button" id="impGo" ${missing.length || !built.rows.length ? "disabled" : ""}>Import ${built.rows.length} ${built.rows.length === 1 ? "person" : "people"}</button>
      <button class="btn" type="button" id="impReset">Start over</button><span id="impMsg" class="small" role="status">${I.done ? esc(I.done) : ""}</span></p></div>`;
}
async function runImport() {
  const I = S.imp;
  const built = buildRows(I.headers, I.rows, I.map, I.trackMode);
  const b = $("#impGo"); b.disabled = true; b.textContent = "Importing…";
  // remember only the columns someone changed by hand
  const remember = Object.fromEntries(I.headers.map((h, k) => [h, I.map[k]]).filter(([, f], k) => f !== I.guess[k]));
  let added = 0, updated = 0, skipped = [];
  try {
    for (let i = 0; i < built.rows.length; i += 400) {
      const r = await q(sb.rpc("import_applicants", { p_cycle: S.cur.id, p_rows: built.rows.slice(i, i + 400), p_map: i === 0 ? remember : null }));
      added += r.added; updated += r.updated; skipped = skipped.concat(r.skipped || []);
    }
  } catch { b.disabled = false; b.textContent = "Try again"; return; }
  S.cur.import_map = { ...(S.cur.import_map || {}), ...remember };
  const msg = `Imported: ${added} new, ${updated} updated${skipped.length ? `, ${skipped.length} skipped` : ""}.`;
  S.imp = null;
  await loadCycle();
  toast(msg);
  location.hash = "pipeline";
}

/* ============================== screening ============================== */
// My assigned applicants, in number order.
function myQueue() {
  const ids = new Set(S.assign.filter((x) => x.member_id === S.me?.id).map((x) => x.applicant_id));
  return S.apps.filter((a) => ids.has(a.id)).sort((x, y) => (x.blind_no ?? 0) - (y.blind_no ?? 0));
}
// Split applicants between reviewers: each applicant gets k different people, everyone's load stays even,
// and the same two people are paired as rarely as possible.
function planAssignments(apps, reviewers, k, existing) {
  const load = new Map(reviewers.map((r) => [r, 0]));
  const pairs = new Map();
  const pk = (x, y) => (x < y ? x + "|" + y : y + "|" + x);
  const byApp = new Map();
  existing.forEach((x) => { if (load.has(x.member_id)) load.set(x.member_id, load.get(x.member_id) + 1); (byApp.get(x.applicant_id) || byApp.set(x.applicant_id, []).get(x.applicant_id)).push(x.member_id); });
  byApp.forEach((m) => m.forEach((x, i) => m.slice(i + 1).forEach((y) => pairs.set(pk(x, y), (pairs.get(pk(x, y)) || 0) + 1))));
  const order = [...reviewers].sort(() => Math.random() - 0.5);
  const out = [];
  for (const a of [...apps].sort((x, y) => (x.blind_no ?? 0) - (y.blind_no ?? 0))) {
    const chosen = [...(byApp.get(a.id) || [])];
    while (chosen.length < k) {
      const cand = order.filter((r) => !chosen.includes(r));
      if (!cand.length) break;
      const pairCost = (r) => chosen.reduce((t, c) => t + (pairs.get(pk(r, c)) || 0), 0);
      cand.sort((x, y) => load.get(x) - load.get(y) || pairCost(x) - pairCost(y));
      const pick = cand[0];
      chosen.forEach((c) => pairs.set(pk(pick, c), (pairs.get(pk(pick, c)) || 0) + 1));
      chosen.push(pick); load.set(pick, load.get(pick) + 1);
      out.push({ applicant_id: a.id, member_id: pick });
    }
  }
  return out;
}
function vScreening() {
  const c = S.cur, ad = isAdmin();
  const k = c.reviewers_per_app || 2;
  const pool = S.apps.filter((a) => a.stage === "Applied");
  const voteOf = (appId, mid) => S.reviews.find((r) => r.applicant_id === appId && r.member_id === mid)?.vote || null;
  const mine = myQueue();
  const myOpen = mine.filter((a) => a.stage === "Applied");
  const myDone = myOpen.filter((a) => myVote(a.id)).length;
  const needs = pool.filter((a) => assignedTo(a.id).length < k);
  const eligible = S.members.filter((m) => m.active && m.email);
  if (!S.ui.pickReviewers || !S.ui.pickReviewers.length) S.ui.pickReviewers = eligible.filter((m) => m.role !== "shadow").map((m) => m.id);
  const picked = S.ui.pickReviewers.filter((id) => eligible.some((m) => m.id === id));
  const perPerson = picked.length ? Math.ceil((needs.reduce((t, a) => t + (k - assignedTo(a.id).length), 0) + S.assign.filter((x) => A(x.applicant_id)?.stage === "Applied" && picked.includes(x.member_id)).length) / picked.length) : 0;
  const progress = S.members.filter((m) => S.assign.some((x) => x.member_id === m.id && A(x.applicant_id)?.stage === "Applied")).map((m) => {
    const ids = S.assign.filter((x) => x.member_id === m.id && A(x.applicant_id)?.stage === "Applied").map((x) => x.applicant_id);
    return { m, total: ids.length, done: ids.filter((id) => voteOf(id, m.id)).length };
  }).sort((x, y) => (x.done / x.total) - (y.done / y.total));
  const totalAsg = progress.reduce((t, p) => t + p.total, 0), totalDone = progress.reduce((t, p) => t + p.done, 0);
  const results = pool.map((a) => {
    const who = assignedTo(a.id), votes = who.map((mid) => voteOf(a.id, mid));
    const doneN = votes.filter(Boolean).length;
    return { a, who, votes, doneN, complete: who.length > 0 && doneN === who.length, pts: votes.reduce((t, v) => t + (v ? VPTS[v] : 0), 0) };
  }).sort((x, y) => y.complete - x.complete || y.pts - x.pts || (x.a.blind_no ?? 0) - (y.a.blind_no ?? 0));
  // Group by color combo (e.g. Green + Yellow) so exec can walk through them together.
  const ORDER = { Yes: 0, Maybe: 1, No: 2 };
  const comboOf = (r) => (r.complete ? [...r.votes].sort((x, y) => ORDER[x] - ORDER[y]).map((v) => VOTE[v][0]).join(" + ") : "Still voting");
  const groups = [];
  results.forEach((r) => { const key = comboOf(r); let g = groups.find((x) => x.key === key); if (!g) groups.push((g = { key, rows: [], dots: r.complete ? [...r.votes].sort((x, y) => ORDER[x] - ORDER[y]) : [] })); g.rows.push(r); });
  const allG = results.filter((r) => r.complete && r.votes.every((v) => v === "Yes"));
  const allR = results.filter((r) => r.complete && r.votes.every((v) => v === "No"));
  const pct = (d, t) => (t ? Math.round((d / t) * 100) : 0);

  view.innerHTML = `
  <div class="panel" style="margin-top:0;border-top:0">
    <h2 class="sec" style="margin-top:0">Your screening queue</h2>
    ${myOpen.length ? `<div class="meter" aria-label="Your progress"><i style="width:${pct(myDone, myOpen.length)}%"></i></div>
      <p class="row"><b>${myDone} of ${myOpen.length} done</b>${myDone < myOpen.length ? `<button class="btn p" type="button" id="startQ">${myDone ? "Continue screening" : "Start screening"} →</button>` : '<span class="chip">All done. Thank you!</span>'}</p>
      <div class="qgrid">${myOpen.map((a) => `<button type="button" class="card" data-open="${esc(a.id)}"><b>${esc(label(a))}${tag(a.track)}</b><small>${voteDot(myVote(a.id))}</small></button>`).join("")}</div>`
      : `<p class="mute">${S.assign.length ? "You have no applications to screen in this cycle." : "Reviewers haven't been assigned yet."}${ad && !S.assign.length ? " Assign them below." : ""}</p>`}

  </div>

  ${progress.length ? `<h2 class="sec">Team progress <span class="mute small">${totalDone} of ${totalAsg} reviews done</span></h2>
  <div class="meter"><i style="width:${pct(totalDone, totalAsg)}%"></i></div>
  <table class="stack"><thead><tr><th>Reviewer</th><th>Done</th><th>Left</th><th></th></tr></thead><tbody>
  ${progress.map((p) => `<tr><td>${esc(p.m.name)}${p.m.role === "shadow" ? ' <span class="tag">shadow</span>' : ""}</td><td class="n">${p.done} / ${p.total}</td><td class="n">${p.total - p.done}</td><td style="width:40%"><div class="meter thin"><i style="width:${pct(p.done, p.total)}%"></i></div></td></tr>`).join("")}
  </tbody></table>` : ""}

  ${ad ? `<div class="panel"><h3>Assign reviewers</h3>

    <div class="rgrid">${eligible.map((m) => `<label class="row small" style="font-weight:400"><input type="checkbox" data-rv="${esc(m.id)}" ${picked.includes(m.id) ? "checked" : ""}> ${esc(m.name)}${m.role === "shadow" ? ' <span class="tag">shadow</span>' : ""}</label>`).join("")}</div>
    ${S.members.some((m) => m.active && !m.email) ? `<p class="mute small">Not listed: ${S.members.filter((m) => m.active && !m.email).map((m) => esc(m.name)).join(", ")}. (no email on the roster)</p>` : ""}
    <div class="row" style="margin:10px 0"><label class="row small" style="font-weight:400">Reviewers per applicant <input type="number" id="kPer" min="1" max="5" value="${k}" style="width:5em"></label>
      <label class="row small" style="font-weight:400"><input type="checkbox" id="blindOn" ${c.blind_screening ? "checked" : ""}> Blind screening (hide names until a decision)</label></div>
    <p class="row"><button class="btn p" type="button" id="asgGo" ${needs.length && picked.length >= k ? "" : "disabled"}>Assign ${needs.length} applicant${needs.length === 1 ? "" : "s"}</button>
      <span class="small mute">${picked.length} reviewers · about ${perPerson} each</span></p>
    ${picked.length < k ? `<p class="small warn">Pick at least ${k} reviewers.</p>` : ""}
    ${S.assign.some((x) => A(x.applicant_id)?.stage === "Applied") ? `<details class="small"><summary>Start over</summary><p>Removes assignments that haven't been voted on yet, for applicants still in Applied. Votes already cast are kept.</p><button class="btn s" type="button" id="asgClear">Remove unvoted assignments</button></details>` : ""}
    ${S.ui.reveal ? '<p class="small"><b>Names are showing</b> for you this session. <button class="btn s" type="button" id="hideNames">Hide again</button></p>' : ""}
  </div>

  <h2 class="sec">Results <span class="mute small">${pool.length} waiting on a decision</span></h2>
  <p class="row"><button class="btn p s" type="button" id="advG" ${allG.length ? "" : "disabled"}>Invite all Green + Green to round 1 (${allG.length})</button>
    <button class="btn s" type="button" id="cutR" ${allR.length ? "" : "disabled"}>Cut all Red + Red (${allR.length})</button></p>

  ${groups.length ? `<div class="combos">${groups.map((g) => `<a href="#combo-${esc(g.key.replace(/\W+/g, "-"))}" class="combo">${g.dots.length ? g.dots.map(voteDot).join("") : "<b>Still voting</b>"} <b>${g.rows.length}</b></a>`).join("")}</div>` : ""}
  <div class="scroll"><table class="stack"><thead><tr><th>Applicant</th><th>Track</th><th>Votes</th><th>Score</th><th>Decision</th></tr></thead><tbody>
  ${groups.map((g) => `<tr class="grp" id="combo-${esc(g.key.replace(/\W+/g, "-"))}"><td colspan="5"><b>${esc(g.key)}</b> <span class="mute small">${g.rows.length} applicant${g.rows.length === 1 ? "" : "s"}</span></td></tr>` + g.rows.map((r) => `<tr><td><a href="#" data-open="${esc(r.a.id)}"><b>${esc(label(r.a))}</b></a></td><td>${tag(r.a.track)}</td>
    <td class="small">${r.who.length ? r.who.map((mid, i) => { const cm = S.reviews.find((x) => x.applicant_id === r.a.id && x.member_id === mid)?.comment; return `<div class="rv"><span class="nowrap">${esc(memberName(mid))} ${voteDot(r.votes[i])}</span>${cm ? `<p class="rvc">${esc(cm)}</p>` : ""}</div>`; }).join("") : '<span class="mute">No reviewers yet</span>'}
      ${r.who.length ? `<details class="small swap"><summary>Change</summary><select data-swap="${esc(r.a.id)}" aria-label="Change a reviewer" style="min-height:32px;margin-top:4px;width:auto"><option value="">Swap a reviewer…</option>${r.who.map((mid) => eligible.filter((m) => !r.who.includes(m.id)).map((m) => `<option value="${esc(mid)}>${esc(m.id)}">${esc(memberName(mid))} → ${esc(m.name)}</option>`).join("")).join("")}</select></details>` : ""}</td>
    <td class="n">${r.complete ? r.pts : `<span class="mute small">${r.doneN}/${r.who.length || k}</span>`}</td>
    <td><span class="row"><button class="btn p s" type="button" data-adv="${esc(r.a.id)}">Invite</button><button class="btn s" type="button" data-cut="${esc(r.a.id)}">Cut</button></span></td></tr>`).join("")).join("") || '<tr><td colspan="5" class="mute">Nobody is waiting on a screening decision.</td></tr>'}
  </tbody></table></div>` : ""}`;

  $("#startQ") && ($("#startQ").onclick = () => { const n = myOpen.find((a) => !myVote(a.id)); if (n) drawer(n.id); });
  bindCommon();
  if (!ad) return;
  $$("[data-rv]", view).forEach((cb) => (cb.onchange = () => { S.ui.pickReviewers = $$("[data-rv]:checked", view).map((x) => x.dataset.rv); keepUI(); render(); }));
  $("#kPer").onchange = async () => { const v = Math.max(1, Math.min(5, Number($("#kPer").value) || 2)); await q(sb.from("cycles").update({ reviewers_per_app: v }).eq("id", c.id)); await reloadAll(`Each applicant now gets ${v} reviewer${v === 1 ? "" : "s"}`); };
  $("#blindOn").onchange = async () => { await q(sb.from("cycles").update({ blind_screening: $("#blindOn").checked }).eq("id", c.id)); await reloadAll($("#blindOn").checked ? "Blind screening on" : "Blind screening off: names are visible"); };
  $("#asgGo").onclick = async () => {
    const plan = planAssignments(needs, picked, k, S.assign.filter((x) => needs.some((a) => a.id === x.applicant_id)));
    if (!plan.length) { toast("Nothing to assign"); return; }
    $("#asgGo").disabled = true; $("#asgGo").textContent = "Assigning…";
    await q(sb.from("screen_assignments").insert(plan));
    await loadCycle(); toast(`Assigned ${needs.length} applicants: ${plan.length} reviews split between ${picked.length} people`);
  };
  $("#asgClear") && ($("#asgClear").onclick = async () => {
    const drop = S.assign.filter((x) => A(x.applicant_id)?.stage === "Applied" && !voteOf(x.applicant_id, x.member_id));
    for (const x of drop) await q(sb.from("screen_assignments").delete().eq("applicant_id", x.applicant_id).eq("member_id", x.member_id));
    await loadCycle(); toast(`Removed ${drop.length} unvoted assignments`);
  });
  $("#hideNames") && ($("#hideNames").onclick = () => { S.ui.reveal = false; render(); });
  $$("[data-swap]", view).forEach((sel) => (sel.onchange = async () => {
    if (!sel.value) return;
    const [from, to] = sel.value.split(">"), appId = sel.dataset.swap;
    if (voteOf(appId, from)) { toast(`${memberName(from)} already voted on this one; their vote stays.`); }
    await q(sb.from("screen_assignments").delete().eq("applicant_id", appId).eq("member_id", from));
    await q(sb.from("screen_assignments").insert({ applicant_id: appId, member_id: to }));
    await loadCycle(); toast(`Reassigned to ${memberName(to)}`);
  }));
  const decide = async (ids, v) => { for (const id of ids) await q(sb.from("applicants").update({ app_decision: v }).eq("id", id)); await loadCycle(); };
  $$("[data-adv]", view).forEach((b) => (b.onclick = async () => { await decide([b.dataset.adv], "Yes"); toast("Invited to round 1"); }));
  $$("[data-cut]", view).forEach((b) => (b.onclick = async () => { await decide([b.dataset.cut], "No"); toast("Cut"); }));
  $("#advG").onclick = async () => { $("#advG").disabled = true; await decide(allG.map((r) => r.a.id), "Yes"); toast(`Invited ${allG.length} to round 1. Their invite emails are in Outbox.`); };
  $("#cutR").onclick = async () => {
    if ($("#cutR").dataset.sure !== "1") { $("#cutR").dataset.sure = "1"; $("#cutR").textContent = `Click again to cut ${allR.length}`; return; }
    await decide(allR.map((r) => r.a.id), "No"); toast(`Cut ${allR.length}`);
  };
}

/* ============================== interviews ============================== */
// Two interviewers per interview (stored as exec_id and shadow_id). Shadows can be picked only if turned on in Settings.
const shadowIv = () => S.settings["shadow_interviews:" + (S.cur?.id || "")] === "on";
function ivOpts(sel) {
  const list = S.members.filter((m) => (m.active && (shadowIv() || m.role !== "shadow")) || m.id === sel);
  return `<option value="">–</option>${list.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? "selected" : ""}>${esc(m.name)}</option>`).join("")}`;
}
function memberOpts(sel) {
  const list = S.members.filter((m) => m.active || m.id === sel);
  return `<option value="">–</option>${list.map((m) => `<option value="${esc(m.id)}" ${m.id === sel ? "selected" : ""}>${esc(m.name)}</option>`).join("")}`;
}
function syncLine() {
  const ls = lastSync();
  if (!ls) return `<p class="note">Google Calendar isn't connected yet, so bookings won't show up here. An admin can set it up in <a href="#settings">Settings</a>. Until then, add interviews by hand below.</p>`;
  const stale = Date.now() - new Date(ls.at) > 40 * 60000;
  return `<p class="small ${stale ? "warn" : "mute"}">Google Calendar last synced ${esc(ago(ls.at))}${ls.cycle && ls.cycle !== S.cur.name ? ` into ${esc(ls.cycle)}` : ""}.${stale ? " It normally runs every 10 minutes. Check the Apps Script, or that the cycle is Active." : ""}</p>`;
}
function vInterviews() {
  const R = S.ui.round;
  const stage = R === "R1" ? "Round 1" : "Round 2";
  const qq = S.ui.q.trim().toLowerCase();
  const list = S.slots.filter((s) => s.round === R && (!qq || fullName(A(s.applicant_id) || { first_name: "", last_name: "" }).toLowerCase().includes(qq)) && (S.ui.track === "All" || A(s.applicant_id)?.track === S.ui.track));
  const timed = list.filter((s) => s.starts_at).sort((x, y) => x.starts_at.localeCompare(y.starts_at) || String(x.room || "").localeCompare(String(y.room || ""), undefined, { numeric: true }));
  const days = [...new Set(timed.map((s) => dayKey(s.starts_at)))];
  const waiting = filtered().filter((a) => a.stage === stage && !slotFor(a.id, R));
  const unm = S.events.filter((e) => e.status === "unmatched" && e.round === R);
  const unmOther = S.events.filter((e) => e.status === "unmatched" && e.round !== R).length;
  const cancelled = S.events.filter((e) => e.status === "cancelled" && e.round === R && e.applicant_id && new Date(e.starts_at) > Date.now() - 7 * 864e5);
  const ignored = S.events.filter((e) => e.status === "ignored" && e.round === R);
  const byName = [...S.apps].sort((x, y) => (y.stage === stage) - (x.stage === stage) || fullName(x).localeCompare(fullName(y)));
  const row = (s) => {
    const a = A(s.applicant_id), ev = eventFor(s.id);
    return `<tr>
      <td class="n">${s.starts_at ? esc(fmtTime(s.starts_at)) : "–"}</td><td>${esc(s.room || "")}</td>
      <td>${a ? `<a href="#" data-open="${esc(a.id)}"><b>${esc(fullName(a))}</b></a>${tag(a.track)}` : '<span class="chip">Open</span> <span class="mute small">not booked yet</span>'}${ev ? '<div class="mute small">Booked on Google Calendar</div>' : ""}</td>
      <td><select data-s="${esc(s.id)}" data-f="exec_id" aria-label="Interviewer 1">${ivOpts(s.exec_id)}</select></td>
      <td><select data-s="${esc(s.id)}" data-f="shadow_id" aria-label="Interviewer 2">${ivOpts(s.shadow_id)}</select></td>
      <td><span class="row" style="flex-wrap:nowrap;gap:6px"><input type="number" min="0" max="10" step="0.25" inputmode="decimal" style="width:4.8em" data-s="${esc(s.id)}" data-f="rating" value="${esc(s.rating ?? "")}" aria-label="Interviewer 1 rating"><input type="number" min="0" max="10" step="0.25" inputmode="decimal" style="width:4.8em" data-s="${esc(s.id)}" data-f="rating2" value="${esc(s.rating2 ?? "")}" aria-label="Interviewer 2 rating"></span></td>
      <td>${!ev && s.rating == null && s.rating2 == null && !s.comments ? `<span class="row">${a ? `<button class="btn s" type="button" data-free="${esc(s.id)}">Free up</button>` : ""}<button class="btn s" type="button" data-del="${esc(s.id)}">Delete</button></span>` : ""}</td></tr>`;
  };
  const head = `<thead><tr><th>Time</th><th>Room</th><th>Candidate</th><th>Interviewer 1</th><th>Interviewer 2</th><th>Ratings /10</th><th></th></tr></thead>`;
  const evRow = (e) => `<tr><td class="n">${esc(fmtWhen(e.starts_at))}</td>
      <td><b>${esc(e.guest_name || "No name")}</b><div class="mute small" style="overflow-wrap:anywhere">${esc(e.guest_email || "")}</div>${e.note ? `<div class="small warn">${esc(e.note)}</div>` : ""}</td>
      <td class="small mute">${esc(e.title || "")}</td>
      <td><select data-link="${esc(e.id)}" aria-label="Who is this?"><option value="">Who is this?</option>${byName.map((c) => `<option value="${esc(c.id)}" ${c.id === e.applicant_id ? "selected" : ""}>${esc(label(c))} (${esc(c.stage)})</option>`).join("")}</select></td>
      <td><button class="btn s" type="button" data-ign="${esc(e.id)}">Not an interview</button></td></tr>`;
  view.innerHTML = `<div class="bar"><div class="seg" role="group" aria-label="Round">${[["R1", "Round 1 · behavioral"], ["R2", "Round 2 · case"]].map(([k, l]) => `<button type="button" data-round="${k}" aria-pressed="${R === k}">${l}</button>`).join("")}</div>${trackSeg()}<input type="search" id="q" placeholder="Search candidate" aria-label="Search" value="${esc(S.ui.q)}"></div>
    ${S.events.length || lastSync() ? syncLine() : ""}
    <div class="booklink"><b>Booking link</b><code class="secret" title="Candidates in ${stage} open this, enter the email they applied with and pick an open time. They never see who's interviewing.">${esc(bookUrl(R))}</code><button class="btn s" type="button" id="cpBook">Copy</button><a class="btn s" href="${esc(bookUrl(R))}" target="_blank" rel="noopener" style="text-decoration:none;padding-top:8px">Preview</a>
      <span class="small mute">${list.filter((s) => !s.applicant_id && s.starts_at && new Date(s.starts_at) > Date.now()).length} open · ${list.filter((s) => s.applicant_id).length} booked</span></div>
    ${unm.length ? `<div class="panel alert"><h3>${unm.length} booking${unm.length === 1 ? "" : "s"} we couldn't match</h3>
      <p class="small">These people booked a ${R === "R1" ? "round 1" : "round 2"} time on Google Calendar, but their email and name didn't match anyone imported. Pick who each one is, or mark it as not an interview.</p>
      <div class="scroll"><table class="stack"><thead><tr><th>When</th><th>Booked by</th><th>Event</th><th>Candidate</th><th></th></tr></thead><tbody>${unm.map(evRow).join("")}</tbody></table></div></div>` : ""}
    ${unmOther ? `<p class="small warn">${unmOther} unmatched booking${unmOther === 1 ? "" : "s"} in the other round.</p>` : ""}
    ${waiting.length ? `<div class="note"><b>${waiting.length} in ${stage} haven't booked yet:</b> ${waiting.map((a) => `<a href="#" data-open="${esc(a.id)}">${esc(fullName(a))}</a>`).join(", ")}.</div>` : ""}
    ${cancelled.length ? `<p class="small mute">Cancelled on Google Calendar: ${cancelled.map((e) => esc(`${fullName(A(e.applicant_id) || { first_name: e.guest_name || "", last_name: "" })} (${fmtWhen(e.starts_at)})`)).join(", ")}.</p>` : ""}
    ${days.map((d) => {
      const ds = timed.filter((s) => dayKey(s.starts_at) === d), bk = ds.filter((s) => s.applicant_id), op = ds.filter((s) => !s.applicant_id);
      return `<h2 class="day">${esc(fmtDay(ds[0].starts_at))} <span class="mute small">${bk.length} booked · ${op.length} open</span></h2>
        ${bk.length ? `<table class="stack">${head}<tbody>${bk.map(row).join("")}</tbody></table>` : '<p class="mute small">Nobody booked yet.</p>'}
        ${op.length ? `<details class="opens"><summary>${op.length} open time${op.length === 1 ? "" : "s"}: ${[...new Set(op.map((s) => fmtTime(s.starts_at)))].join(", ")}</summary><table class="stack">${head}<tbody>${op.map(row).join("")}</tbody></table></details>` : ""}`;
    }).join("") || `<p class="mute">No ${R === "R1" ? "round 1" : "round 2"} times yet. Add open times below, then send the invites from Outbox.</p>`}
    ${list.some((s) => !s.starts_at) ? `<h2 class="day">No time recorded</h2><table class="stack">${head}<tbody>${list.filter((s) => !s.starts_at).map(row).join("")}</tbody></table>` : ""}
    ${isAdmin() ? `<div class="panel"><h3>Add open times</h3>

      <div class="grid gen">
        <label>Day<input id="gDay" type="date"></label>
        <label>From<input id="gFrom" type="time" value="18:00"></label>
        <label>Until<input id="gTo" type="time" value="21:00"></label>
        <label>Length (min)<input id="gLen" type="number" min="5" value="${R === "R1" ? 25 : 35}"></label>
        <label>Break (min)<input id="gGap" type="number" min="0" value="5"></label>
        <label>Rooms<input id="gRooms" placeholder="Nelson 1230, Nelson 1231"></label>
        <label>Interviewer 1<select id="gExec">${ivOpts(null)}</select></label>
        <label>Interviewer 2<select id="gShadow">${ivOpts(null)}</select></label>
      </div>
      <p class="row"><button class="btn p" type="button" id="gGo">Add times</button><span id="gMsg" class="small mute"></span></p></div>
    <div class="panel"><h3>Add an interview by hand</h3>

      <div class="grid">
        <label>Candidate<select id="hWho"><option value="">Choose</option>${byName.filter((c) => !slotFor(c.id, R)).map((c) => `<option value="${esc(c.id)}">${esc(label(c))} (${esc(c.stage)})</option>`).join("")}</select></label>
        <label>Date and time<input id="hWhen" type="datetime-local"></label>
        <label>Room<input id="hRoom"></label>
        <label>Minutes<input id="hMin" type="number" value="${R === "R1" ? 25 : 35}" min="5"></label>
      </div>
      <p><button class="btn p" type="button" id="hGo">Add ${R} interview</button></p></div>` : ""}
    ${ignored.length ? `<details class="small"><summary>${ignored.length} calendar event${ignored.length === 1 ? "" : "s"} marked as not an interview</summary>${ignored.map((e) => `<p>${esc(fmtWhen(e.starts_at))} · ${esc(e.guest_name || e.guest_email || "")} · ${esc(e.title || "")} <button class="btn s" type="button" data-unign="${esc(e.id)}">Undo</button></p>`).join("")}</details>` : ""}`;
  $$("[data-round]", view).forEach((b) => (b.onclick = () => { S.ui.round = b.dataset.round; keepUI(); render(); }));
  $$("[data-s]", view).forEach((el) => (el.onchange = () => updSlot(el.dataset.s, { [el.dataset.f]: ["rating", "rating2"].includes(el.dataset.f) ? num(el.value) : el.value || null })));
  $$("[data-del]", view).forEach((b) => (b.onclick = async () => { await q(sb.from("slots").delete().eq("id", b.dataset.del)); await loadCycle(); }));
  $$("[data-link]", view).forEach((s) => (s.onchange = async () => {
    if (!s.value) return;
    const r = await q(sb.rpc("link_calendar_event", { p_event: s.dataset.link, p_applicant: s.value }));
    await loadCycle(); toast(r === "matched" ? "Linked. Their interview is on the schedule." : "Saved, but they already have another booking this round.");
  }));
  $$("[data-ign]", view).forEach((b) => (b.onclick = async () => { await q(sb.rpc("ignore_calendar_event", { p_event: b.dataset.ign, p_ignore: true })); await loadCycle(); }));
  $$("[data-unign]", view).forEach((b) => (b.onclick = async () => { await q(sb.rpc("ignore_calendar_event", { p_event: b.dataset.unign, p_ignore: false })); await loadCycle(); }));
  $("#cpBook").onclick = () => copy(bookUrl(R), "Booking link copied");
  $$("[data-free]", view).forEach((b) => (b.onclick = async () => {
    if (b.dataset.sure !== "1") { b.dataset.sure = "1"; b.textContent = "Click again to free"; return; }
    await q(sb.from("slots").update({ applicant_id: null }).eq("id", b.dataset.free)); await loadCycle(); toast("Time is open again");
  }));
  const plan = () => {
    const day = $("#gDay").value, from = $("#gFrom").value, to = $("#gTo").value;
    const len = Number($("#gLen").value) || 25, gap = Math.max(0, Number($("#gGap").value) || 0);
    const rooms = $("#gRooms").value.split(",").map((x) => x.trim()).filter(Boolean);
    if (!day || !from || !to) return { err: "Pick a day and a time range" };
    const start = new Date(`${day}T${from}`);
    let end = new Date(`${day}T${to}`);
    if (!(end > start)) end = new Date(+end + 864e5); // e.g. 5:00 PM until 12:00 AM runs past midnight
    if (end - start > 16 * 36e5) return { err: "That's more than 16 hours. Check From and Until." };
    const rows = [];
    for (let t = start; +t + len * 6e4 <= +end; t = new Date(+t + (len + gap) * 6e4))
      for (const room of rooms.length ? rooms : [null])
        rows.push({ cycle_id: S.cur.id, round: R, starts_at: t.toISOString(), minutes: len, room, exec_id: $("#gExec").value || null, shadow_id: $("#gShadow")?.value || null });
    return { rows, n: rows.length / (rooms.length || 1), rooms: rooms.length || 1 };
  };
  if (isAdmin()) ["gDay", "gFrom", "gTo", "gLen", "gGap", "gRooms"].forEach((k) => ($("#" + k).oninput = () => { const p = plan(); $("#gMsg").textContent = p.err ? "" : `${p.rows.length} time${p.rows.length === 1 ? "" : "s"} (${p.n} per room × ${p.rooms} room${p.rooms === 1 ? "" : "s"})`; }));
  if (isAdmin()) $("#gGo").onclick = async () => {
    const p = plan(); if (p.err) { toast(p.err); return; }
    if (!p.rows.length) { toast("No interview fits in that range"); return; }
    $("#gGo").disabled = true;
    await q(sb.from("slots").insert(p.rows)); await loadCycle(); toast(`Added ${p.rows.length} open times`);
  };
  if (isAdmin()) $("#hGo").onclick = () => addByHand($("#hWho").value, R, $("#hWhen").value, $("#hRoom").value, $("#hMin").value);
  bindCommon();
}
async function addByHand(who, round, when, room, mins) {
  if (!who) { toast("Choose a candidate"); return; }
  if (!when) { toast("Pick a date and time"); return; }
  await q(sb.from("slots").insert({ cycle_id: S.cur.id, round, applicant_id: who, starts_at: new Date(when).toISOString(), room: room.trim() || null, minutes: Number(mins) || (round === "R1" ? 25 : 35) }));
  await loadCycle(); toast("Interview added");
}

/* ============================== rankings ============================== */
// How many of each track to take / waitlist this cycle (Settings key caps:<cycle>:<track> = "take,wait").
const capsOf = (t) => { const [take, wait] = String(S.settings[`caps:${S.cur?.id}:${t}`] || "").split(",").map((x) => (x === "" || x == null ? null : +x)); return { take: take ?? null, wait: wait ?? 0 }; };
function vRankings() {
  const t = S.ui.rankTrack, c = S.cur, ad = isAdmin();
  const pool = S.apps.filter((a) => a.track === t && (a.r1_decision || sc(a.id).r1_rating != null));
  const r2 = pool.filter((a) => a.r1_decision === "Yes").sort((x, y) => (sc(y.id).final_score ?? -1) - (sc(x.id).final_score ?? -1) || (sc(y.id).r1_rating ?? -1) - (sc(x.id).r1_rating ?? -1));
  const r1 = [...pool].sort((x, y) => (sc(y.id).r1_rating ?? -1) - (sc(x.id).r1_rating ?? -1));
  const adv = (a) => [slotFor(a.id, "R1")?.advocates, slotFor(a.id, "R2")?.advocates].filter(Boolean).join("; ");
  // Projection by the numbers alone: top N in, next M waitlist, rest out. Only people with a final score are placed.
  const cap = capsOf(t), scored = r2.filter((a) => sc(a.id).final_score != null), pending = r2.filter((a) => sc(a.id).final_score == null);
  const band = (i) => (cap.take == null ? null : i < cap.take ? "in" : i < cap.take + cap.wait ? "wait" : "out");
  const BAND = { in: ["In", "in"], wait: ["Waitlist", "wl"], out: ["Out", "n"] };
  const n = { in: 0, wait: 0, out: 0 }; scored.forEach((_, i) => band(i) && n[band(i)]++);
  const tie = (i) => { const f = (j) => sc(scored[j]?.id)?.final_score; return band(i) && ((i + 1 < scored.length && band(i + 1) !== band(i) && f(i + 1) === f(i)) || (i > 0 && band(i - 1) !== band(i) && f(i - 1) === f(i))); };
  const row = (a, i, placed) => `<tr class="click band-${placed ? band(i) || "none" : "none"}" data-open="${esc(a.id)}"><td class="rank">${placed ? i + 1 : "–"}</td>
    <td>${esc(fullName(a))}${adv(a) ? `<div class="mute small">Advocates: ${esc(adv(a))}</div>` : ""}</td>
    <td class="n">${fmtNum(sc(a.id).r1_rating)}</td><td class="n">${fmtNum(sc(a.id).r2_rating)}</td><td class="n" style="color:var(--brandink)">${fmtNum(sc(a.id).final_score)}</td>
    <td>${placed && band(i) ? `<span class="chip ${BAND[band(i)][1]}">${BAND[band(i)][0]}</span>${tie(i) ? ' <span class="chip wl" title="Same final score as someone on the other side of the line">Tie</span>' : ""}` : placed ? "" : '<span class="mute small">No R2 score yet</span>'}</td>
    <td>${chip(a.r2_decision)}</td></tr>`;
  const line = (label) => `<tr class="cutline"><td colspan="7">${label}</td></tr>`;
  let body = "";
  scored.forEach((a, i) => {
    if (cap.take != null && i === cap.take && i < scored.length) body += line(cap.wait ? `Waitlist · next ${cap.wait}` : "Out");
    else if (cap.take != null && cap.wait && i === cap.take + cap.wait) body += line("Out");
    body += row(a, i, true);
  });
  if (cap.take != null && scored.length && cap.take > 0) body = line(`In · top ${cap.take}`) + body;
  body += pending.map((a) => row(a, 0, false)).join("");
  view.innerHTML = `<div class="bar"><div class="seg" role="group" aria-label="Track">${["Consultant", "DCP"].map((k) => `<button type="button" data-rt="${k}" aria-pressed="${t === k}">${k}s</button>`).join("")}</div>
      <span class="mute small">Final score = behavioral × ${esc(c.w_r1)} + case × ${esc(c.w_r2)}</span></div>
    <div class="caps"><b>${t}s this cycle</b>
      <label>Take<input type="number" min="0" id="capTake" value="${cap.take ?? ""}" placeholder="–" ${ad ? "" : "disabled"}></label>
      <label>Waitlist<input type="number" min="0" id="capWait" value="${cap.take == null && !cap.wait ? "" : cap.wait}" placeholder="0" ${ad ? "" : "disabled"}></label>
      ${cap.take != null ? `<span class="capsum"><span class="chip in">${n.in} in</span><span class="chip wl">${n.wait} waitlist</span><span class="chip n">${n.out} out</span>${pending.length ? `<span class="mute small">${pending.length} still waiting on R2</span>` : ""}</span>` : '<span class="mute small">Set how many to take to see who\'s in and out.</span>'}
    </div>
    <div class="twocol">
      <div><h2 class="sec" style="margin-top:0">After round 2</h2><table class="stack ranks"><thead><tr><th>#</th><th>Name</th><th>R1</th><th>R2</th><th>Final</th><th>By the numbers</th><th>Decision</th></tr></thead><tbody>
      ${body || '<tr><td colspan="7" class="mute">Nobody has advanced past round 1 yet.</td></tr>'}
      </tbody></table></div>
      <div><h2 class="sec" style="margin-top:0">Round 1</h2><table class="stack"><thead><tr><th>#</th><th>Name</th><th>Rating</th><th>Interviewers</th><th>Decision</th></tr></thead><tbody>
      ${r1.map((a, i) => { const s = slotFor(a.id, "R1"); return `<tr class="click ${a.r1_decision === "No" ? "cut" : ""}" data-open="${esc(a.id)}"><td class="rank">${i + 1}</td><td>${esc(fullName(a))}</td><td class="n">${fmtNum(sc(a.id).r1_rating)}</td><td>${esc([memberName(s?.exec_id), memberName(s?.shadow_id)].filter(Boolean).join(" + "))}</td><td>${chip(a.r1_decision)}</td></tr>`; }).join("") || '<tr><td colspan="5" class="mute">No round 1 results yet.</td></tr>'}
      </tbody></table></div></div>`;
  $$("[data-rt]", view).forEach((b) => (b.onclick = () => { S.ui.rankTrack = b.dataset.rt; keepUI(); render(); }));
  if (ad) {
    // Save on each change, but redraw only once you've left the boxes so typing isn't interrupted.
    let dirty = false;
    const save = async () => {
      const take = $("#capTake").value.trim(), wait = $("#capWait").value.trim();
      const v = take === "" ? "" : `${Math.max(0, Math.round(+take))},${Math.max(0, Math.round(+wait || 0))}`;
      S.settings[`caps:${c.id}:${t}`] = v; dirty = true;
      await q(sb.from("app_settings").upsert([{ key: `caps:${c.id}:${t}`, value: v }]));
    };
    ["capTake", "capWait"].forEach((k) => { $("#" + k).onchange = save; $("#" + k).onkeydown = (e) => { if (e.key === "Enter") { e.target.blur(); } }; });
    $(".caps", view).addEventListener("focusout", (e) => { if (!e.relatedTarget || !e.relatedTarget.closest(".caps")) setTimeout(() => { if (dirty) render(); }, 0); });
  }
  bindCommon();
}

/* ============================== final list ============================== */
function vFinal() {
  const teams = S.cur.teams || [];
  const list = (t) => S.apps.filter((a) => a.track === t && ["Member", "Offer pending"].includes(a.stage)).sort((x, y) => x.stage.localeCompare(y.stage) || fullName(x).localeCompare(fullName(y)));
  const block = (t) => {
    const l = list(t);
    return `<div><h2 class="sec" style="margin-top:0">${t}s <span class="mute small">${l.filter((a) => a.stage === "Member").length} accepted</span></h2>
      <table class="stack"><thead><tr><th>Name</th><th>Status</th><th>Team</th><th>Email</th></tr></thead><tbody>
      ${l.map((a) => `<tr><td><a href="#" data-open="${esc(a.id)}">${esc(fullName(a))}</a></td><td>${a.stage === "Member" ? chip("Accepted") : '<span class="chip w">Offer pending</span>'}</td>
        <td><select data-team="${esc(a.id)}" aria-label="Team"><option value="">Unassigned</option>${[...new Set([...teams, a.team].filter(Boolean))].map((x) => `<option ${x === a.team ? "selected" : ""}>${esc(x)}</option>`).join("")}</select></td>
        <td style="overflow-wrap:anywhere">${esc(a.email)}</td></tr>`).join("") || '<tr><td colspan="4" class="mute">No one selected yet.</td></tr>'}
      </tbody></table><p><button class="btn s" type="button" data-copy="${t}">Copy accepted ${t} emails</button></p></div>`;
  };
  const wait = S.apps.filter((a) => a.stage === "Waitlist"), out = S.apps.filter((a) => ["No reply", "Declined"].includes(a.stage));
  view.innerHTML = `<div class="twocol">${block("Consultant")}${block("DCP")}</div>
    <h2 class="sec">Waitlist</h2><p>${wait.map((a) => `<a href="#" data-open="${esc(a.id)}">${esc(fullName(a))}</a>${tag(a.track)}`).join(" &nbsp; ") || '<span class="mute">Empty</span>'}</p>
    ${out.length ? `<h2 class="sec">Declined or no reply</h2><p>${out.map((a) => `<a href="#" data-open="${esc(a.id)}">${esc(fullName(a))}</a> <span class="mute">${esc(a.stage)}</span>`).join(" &nbsp; ")}</p>` : ""}`;
  $$("[data-team]", view).forEach((s) => (s.onchange = () => updApp(s.dataset.team, { team: s.value || null })));
  $$("[data-copy]", view).forEach((b) => (b.onclick = () => copy(list(b.dataset.copy).filter((a) => a.stage === "Member").map((a) => a.email).join(", "), "Emails copied")));
  bindCommon();
}
async function copy(text, msg) {
  try { await navigator.clipboard.writeText(text); toast(msg); } catch { toast("Your browser blocked copying"); }
}

/* ============================== outbox ============================== */
// Emails go out the way the club already sends them: from an exec's own NC State Gmail,
// To the club inbox, with candidates in BCC (stops them landing in spam). One BCC email per template and track.
// The app's own booking page. Candidates enter their email there and pick an open time.
// Short links work for the active cycle; other cycles keep the long form with the cycle id.
const bookUrl = (R, c = S.cur) => (!c ? "" : new URL(c.status === "active" ? (R === "R1" ? "interview" : "case") : `book.html?c=${c.id}&r=${R}`, location.href.split("#")[0]).href);
const MAIL_TO = () => S.settings.mail_to || "ncsu@180dc.org";
const MAIL_FROM = () => S.settings.mail_from || S.me?.email || "";
function batchText(t, key, track) {
  const c = S.cur || {};
  const tpl = S.templates.find((x) => x.key === key);
  const fill = (x) => String(x || "")
    .replace(/Hi \{\{First\}\},/g, "Hi there,").replace(/\{\{First\}\}|\{\{Name\}\}/g, "there")
    .replace(/\{\{Track\}\}/g, track || "").replace(/\{\{Team\}\}/g, "your client team").replace(/\{\{Cycle\}\}/g, c.name || "")
    .replace(/\{\{Club\}\}/g, S.settings.club_name || "180 Degrees Consulting NC State")
    .replace(/\{\{R1BookingLink\}\}|\{\{BookingLink\}\}/g, c.r1_booking_url || bookUrl("R1", c))
    .replace(/\{\{R2BookingLink\}\}/g, c.r2_booking_url || bookUrl("R2", c));
  return { subject: fill(tpl?.subject), body: fill(tpl?.body) };
}
function batches() {
  const open = S.outbox.filter((o) => o.status === "pending" || o.status === "approved" || o.status === "failed");
  const out = [];
  open.forEach((o) => {
    const track = o.applicants?.track || "";
    const id = `${o.template_key}|${track}`;
    let b = out.find((x) => x.id === id);
    if (!b) out.push((b = { id, key: o.template_key, track, items: [] }));
    b.items.push(o);
  });
  const order = S.templates.map((t) => t.key);
  return out.sort((x, y) => order.indexOf(x.key) - order.indexOf(y.key) || x.track.localeCompare(y.track));
}
const gmailUrl = (from, to, bcc, subject, body) => "https://mail.google.com/mail/?" + (from ? `authuser=${encodeURIComponent(from)}&` : "") +
  `view=cm&fs=1&to=${encodeURIComponent(to)}&bcc=${encodeURIComponent(bcc.join(","))}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
const chunk = (arr, n) => Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

function vOutbox() {
  const box = S.ui.box === "sent" || S.ui.box === "skipped" ? S.ui.box : "send";
  const BS = batches();
  const nOpen = BS.reduce((t, b) => t + b.items.length, 0);
  const tlabel = (k) => S.templates.find((t) => t.key === k)?.label || k;
  S.ui.bt = S.ui.bt || {};
  const tabs = [["send", `To send (${nOpen})`], ["sent", `Sent (${S.outbox.filter((o) => o.status === "sent").length})`], ["skipped", `Skipped (${S.outbox.filter((o) => o.status === "skipped").length})`]];
  const head = `<div class="bar"><div class="seg" role="group" aria-label="Status">${tabs.map(([k, l]) => `<button type="button" data-box="${k}" aria-pressed="${box === k}">${l}</button>`).join("")}</div></div>`;
  if (box !== "send") {
    const list = S.outbox.filter((o) => o.status === box);
    view.innerHTML = head + (list.map((o) => `<div class="mail"><div class="row"><b>${esc(o.applicants.first_name + " " + o.applicants.last_name)}</b>
      <span class="mute small">${esc(tlabel(o.template_key))} · ${esc(o.to_email)}${o.sent_at ? " · sent " + esc(fmtWhen(o.sent_at)) : ""}</span>
      <button class="btn s" type="button" data-back="${esc(o.id)}">Move back to To send</button></div></div>`).join("") || '<p class="mute">Nothing here.</p>');
    $$("[data-box]", view).forEach((b) => (b.onclick = () => { S.ui.box = b.dataset.box; keepUI(); render(); }));
    $$("[data-back]", view).forEach((b) => (b.onclick = () => setOut([b.dataset.back], "pending")));
    return;
  }
  view.innerHTML = head + `

    ${BS.map((b) => {
      const t = S.ui.bt[b.id] || batchText(null, b.key, b.track);
      const to = b.items.filter((o) => !(S.ui.bx || {})[o.id]);
      const parts = chunk(to.map((o) => o.to_email), 80);
      return `<div class="panel batch" data-b="${esc(b.id)}"><h3>${esc(tlabel(b.key))}${b.track ? " " + tag(b.track) : ""} <span class="mute small">${to.length} recipient${to.length === 1 ? "" : "s"}</span></h3>
        <label class="small">Subject<input data-bs="${esc(b.id)}" value="${esc(t.subject)}"></label>
        <label class="small" style="margin-top:8px">Body<textarea data-bb="${esc(b.id)}" rows="9">${esc(t.body)}</textarea></label>
        <details class="small" style="margin-top:8px"><summary>BCC: ${to.length} candidate${to.length === 1 ? "" : "s"} (untick to leave someone out)</summary>
          <div class="rgrid" style="margin-top:6px">${b.items.map((o) => `<label class="row small" style="font-weight:400"><input type="checkbox" data-bx="${esc(o.id)}" ${(S.ui.bx || {})[o.id] ? "" : "checked"}> ${esc(o.applicants.first_name + " " + o.applicants.last_name)} <span class="mute">${esc(o.to_email)}</span></label>`).join("")}</div></details>
        <p class="row" style="margin-top:10px">${parts.map((p, i) => `<button class="btn p s" type="button" data-gm="${esc(b.id)}" data-part="${i}" ${p.length ? "" : "disabled"}>Open in Gmail${parts.length > 1 ? ` (part ${i + 1} of ${parts.length})` : ""}</button>`).join("") || '<button class="btn p s" type="button" disabled>Open in Gmail</button>'}
          <button class="btn s" type="button" data-cp="${esc(b.id)}" ${to.length ? "" : "disabled"}>Copy BCC list</button>
          <button class="btn s" type="button" data-done="${esc(b.id)}" ${to.length ? "" : "disabled"}>Mark ${to.length} as sent</button>
          <button class="btn s" type="button" data-skipb="${esc(b.id)}">Skip</button></p></div>`;
    }).join("") || '<p class="mute">Nothing to send. Invites and declines show up here when someone is advanced or cut in the active cycle.</p>'}`;
  $$("[data-box]", view).forEach((b) => (b.onclick = () => { S.ui.box = b.dataset.box; keepUI(); render(); }));
  const cur = (id) => S.ui.bt[id] || batchText(null, BS.find((b) => b.id === id).key, BS.find((b) => b.id === id).track);
  const keep = (id) => (S.ui.bt[id] = { subject: $(`[data-bs="${id}"]`, view).value, body: $(`[data-bb="${id}"]`, view).value });
  $$("[data-bs],[data-bb]", view).forEach((el) => (el.oninput = () => keep(el.dataset.bs || el.dataset.bb)));
  $$("[data-bx]", view).forEach((cb) => (cb.onchange = () => { S.ui.bx = S.ui.bx || {}; S.ui.bx[cb.dataset.bx] = !cb.checked; render(); }));
  const pick = (id) => BS.find((b) => b.id === id).items.filter((o) => !(S.ui.bx || {})[o.id]);
  $$("[data-gm]", view).forEach((btn) => (btn.onclick = () => {
    const id = btn.dataset.gm, t = cur(id);
    const part = chunk(pick(id).map((o) => o.to_email), 80)[Number(btn.dataset.part)];
    window.open(gmailUrl(MAIL_FROM(), MAIL_TO(), part, t.subject, t.body), "_blank", "noopener");
  }));
  $$("[data-cp]", view).forEach((btn) => (btn.onclick = () => copy(pick(btn.dataset.cp).map((o) => o.to_email).join(", "), "BCC list copied")));
  $$("[data-done]", view).forEach((btn) => (btn.onclick = async () => {
    if (btn.dataset.sure !== "1") { btn.dataset.sure = "1"; btn.textContent = "Sent it in Gmail? Click again"; return; }
    const ids = pick(btn.dataset.done).map((o) => o.id);
    await q(sb.from("outbox").update({ status: "sent", sent_at: new Date().toISOString(), error: null }).in("id", ids));
    delete S.ui.bt[btn.dataset.done]; await loadCycle(); toast(`Marked ${ids.length} as sent`);
  }));
  $$("[data-skipb]", view).forEach((btn) => (btn.onclick = async () => {
    if (btn.dataset.sure !== "1") { btn.dataset.sure = "1"; btn.textContent = "Click again to skip this email"; return; }
    await setOut(pick(btn.dataset.skipb).map((o) => o.id), "skipped");
  }));
}
async function setOut(ids, status) {
  if (!ids.length) { toast("Select at least one email"); return; }
  await q(sb.from("outbox").update({ status, error: null }).in("id", ids));
  await loadCycle();
}
/* ============================== settings ============================== */
function vSettings() {
  const c = S.cur, ad = isAdmin(), dis = ad ? "" : "disabled";
  const ls = lastSync();
  view.innerHTML = `${!ad ? '<p class="note">Only admins can change cycle settings and the roster. You can edit email templates.</p>' : ""}
  <div class="twocol">
   <div>
    ${cyclesPanel(ad)}
    ${c ? `<h2 class="sec">Settings for ${esc(c.name)}</h2>
    <div class="grid"><label>Name<input id="cName" value="${esc(c.name)}" ${dis}></label>
      <label>Behavioral weight<input id="cW1" type="number" step="0.05" min="0" max="1" value="${esc(c.w_r1)}" ${dis}></label>
      <label>Case weight<input id="cW2" type="number" step="0.05" min="0" max="1" value="${esc(c.w_r2)}" ${dis}></label></div>
    <label style="margin-top:12px">Client teams (one per line)<textarea id="cTeams" ${dis}>${esc((c.teams || []).join("\n"))}</textarea></label>

    <h2 class="sec">Interviews</h2>
    <label class="row small" style="font-weight:400"><input type="checkbox" id="cShadowIv" ${shadowIv() ? "checked" : ""} ${dis}> Shadows can be picked as interviewers this cycle (off: only exec and admins)</label>
    <h2 class="sec">Interview questions</h2>
    <p class="mute small">Blank line between questions · "-" for what a good answer looks like · "Extra:" for optional ones</p>
    <details class="small"><summary>Round 1 · behavioral questions</summary><textarea id="gR1" rows="16" ${dis}>${esc(guideText("R1"))}</textarea></details>
    <details class="small"><summary>Round 2 · case questions ${guideText("R2") ? "" : "(none yet)"}</summary><textarea id="gR2" rows="10" ${dis} placeholder="Add case prompts or scoring areas here, same format.">${esc(guideText("R2"))}</textarea></details>
    ${ad ? '<p><button class="btn s" type="button" id="gSave">Save questions</button></p>' : ""}
    <h2 class="sec">Interview booking</h2>

    <p class="small">Round 1: <code class="secret">${esc(bookUrl("R1", c))}</code></p>
    <p class="small">Round 2: <code class="secret">${esc(bookUrl("R2", c))}</code></p>
    <details class="small"><summary>Use a different booking link instead (Google Calendar, SignUpGenius…)</summary>
    <div class="grid" style="margin-top:8px">
      <label>Round 1 booking link<input id="cU1" type="url" placeholder="Leave empty to use the app's page" value="${esc(c.r1_booking_url || "")}" ${dis}></label>
      <label>Round 2 booking link<input id="cU2" type="url" placeholder="Leave empty to use the app's page" value="${esc(c.r2_booking_url || "")}" ${dis}></label>
      <label>Round 1 event titles contain<input id="cM1" value="${esc(c.r1_match)}" ${dis}></label>
      <label>Round 2 event titles contain<input id="cM2" value="${esc(c.r2_match)}" ${dis}></label>
    </div>
</details>
    ${ad ? '<p><button class="btn p" type="button" id="cSave">Save cycle</button></p>' : ""}
    <details class="small"><summary>Google Calendar sync (optional)</summary><div class="panel"><h3>Sync status</h3>
      ${ls ? `<p class="small">Last sync ${esc(ago(ls.at))} from ${esc(ls.calendar || "")} into ${esc(ls.cycle || "")}: ${ls.matched} matched, ${ls.unmatched} need a match, ${ls.cancelled} cancelled, ${ls.skipped} other events ignored.</p>` : '<p class="small">Never synced yet.</p>'}
      ${ad ? `<p class="small">The Apps Script needs this sync secret (see <code>google/CalendarSync.gs</code> and the README). Treat it like a password.</p>
        <p class="row"><button class="btn s" type="button" id="showSec">${S.secret ? "Hide" : "Show"} sync secret</button>${S.secret ? `<code class="secret">${esc(S.secret)}</code><button class="btn s" type="button" id="cpSec">Copy</button><button class="btn s" type="button" id="rotSec">Make a new one</button>` : ""}</p>` : ""}
    </div></details>` : ""}
    ${ad ? `<div class="panel"><h3>Email</h3>
      <div class="grid"><label>Club name in emails<input id="sClub" value="${esc(S.settings.club_name || "")}"></label>
      <label>Send from (Gmail account)<input id="sFrom" type="email" placeholder="you@ncsu.edu" value="${esc(S.settings.mail_from || "")}"></label>
      <label>To (club inbox)<input id="sTo" type="email" value="${esc(S.settings.mail_to || "ncsu@180dc.org")}"></label></div>
      <p><button class="btn s" type="button" id="sSave">Save</button></p></div>` : ""}
   </div>
   <div>
    <h2 class="sec" style="margin-top:0">Roster</h2>

    <table class="stack"><thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Active</th></tr></thead><tbody>
    ${S.members.map((m) => `<tr><td><input data-m="${esc(m.id)}" data-f="name" value="${esc(m.name)}" ${dis} aria-label="Name"></td><td><input data-m="${esc(m.id)}" data-f="email" type="email" value="${esc(m.email || "")}" ${dis} aria-label="Email"></td>
      <td><select data-m="${esc(m.id)}" data-f="role" ${dis} aria-label="Role">${["admin", "exec", "shadow"].map((r) => `<option ${m.role === r ? "selected" : ""}>${r}</option>`).join("")}</select></td>
      <td><input type="checkbox" data-m="${esc(m.id)}" data-f="active" ${m.active ? "checked" : ""} ${dis} aria-label="Active"></td></tr>`).join("")}
    </tbody></table>
    ${ad ? `<div class="grid" style="margin-top:12px"><label>New name<input id="nmName"></label><label>Email<input id="nmEmail" type="email"></label><label>Role<select id="nmRole"><option>exec</option><option>shadow</option><option>admin</option></select></label></div><p><button class="btn s" type="button" id="nmGo">Add to roster</button></p>` : ""}
    <div class="panel"><h3>Email templates</h3>
      <p class="mute small">Placeholders: {{First}} {{Name}} {{Track}} {{Team}} {{Cycle}} {{Club}} {{R1BookingLink}} {{R2BookingLink}}. "Send automatically" skips the approval step.</p>
      ${S.templates.map((t) => `<details class="mail"><summary><b>${esc(t.label)}</b> <span class="mute small">when stage becomes ${esc(t.stage || "")}${t.auto_send ? " · automatic" : " · needs approval"}${t.active ? "" : " · off"}</span></summary>
        <label class="small" style="margin-top:8px">Subject<input data-t="${esc(t.key)}" data-f="subject" value="${esc(t.subject)}"></label>
        <label class="small" style="margin-top:8px">Body<textarea data-t="${esc(t.key)}" data-f="body" rows="9">${esc(t.body)}</textarea></label>
        <p class="row small"><label class="row"><input type="checkbox" data-t="${esc(t.key)}" data-f="auto_send" ${t.auto_send ? "checked" : ""}> Send automatically</label>
        <label class="row"><input type="checkbox" data-t="${esc(t.key)}" data-f="active" ${t.active ? "checked" : ""}> On</label></p></details>`).join("")}
    </div>
   </div>
  </div>`;
  if (ad && c) {
    $("#cSave").onclick = async () => {
      const url = (v) => { v = v.trim(); return v && !/^https:\/\//i.test(v) ? null : v || null; };
      if (($("#cU1").value.trim() && !url($("#cU1").value)) || ($("#cU2").value.trim() && !url($("#cU2").value))) { toast("Booking links should start with https://"); return; }
      await q(sb.from("cycles").update({ name: $("#cName").value.trim() || c.name, w_r1: num($("#cW1").value) ?? 0.6, w_r2: num($("#cW2").value) ?? 0.4,
        teams: $("#cTeams").value.split("\n").map((x) => x.trim()).filter(Boolean), r1_booking_url: url($("#cU1").value), r2_booking_url: url($("#cU2").value),
        r1_match: $("#cM1").value.trim() || "round 1", r2_match: $("#cM2").value.trim() || "round 2" }).eq("id", c.id));
      await reloadAll("Cycle saved");
    };
    $("#gSave").onclick = async () => {
      await q(sb.from("app_settings").upsert([{ key: "guide:R1:" + c.id, value: $("#gR1").value.trim() }, { key: "guide:R2:" + c.id, value: $("#gR2").value.trim() }]));
      await reloadAll("Interview questions saved");
    };
    $("#cShadowIv").onchange = async () => {
      await q(sb.from("app_settings").upsert([{ key: "shadow_interviews:" + c.id, value: $("#cShadowIv").checked ? "on" : "off" }]));
      await reloadAll($("#cShadowIv").checked ? "Shadows can be picked as interviewers" : "Only exec interview this cycle");
    };
    $("#showSec").onclick = async () => { S.secret = S.secret ? null : await q(sb.rpc("calendar_sync_secret")); render(); };
    $("#cpSec") && ($("#cpSec").onclick = () => copy(S.secret, "Secret copied"));
    $("#rotSec") && ($("#rotSec").onclick = async () => {
      S.secret = await q(sb.rpc("rotate_calendar_sync_secret"));
      render(); toast("New secret made. Paste it into the Apps Script, or syncing stops.");
    });
  }
  bindCycles(ad);
  if (ad) {
    $("#sSave").onclick = async () => {
      await q(sb.from("app_settings").upsert([{ key: "club_name", value: $("#sClub").value.trim() },
        { key: "mail_from", value: $("#sFrom").value.trim().toLowerCase() }, { key: "mail_to", value: $("#sTo").value.trim().toLowerCase() || "ncsu@180dc.org" }]));
      await reloadAll("Saved");
    };
    $("#nmGo").onclick = async () => {
      const name = $("#nmName").value.trim(); if (!name) return $("#nmName").focus();
      await q(sb.from("members").insert({ name, email: $("#nmEmail").value.trim().toLowerCase() || null, role: $("#nmRole").value }));
      await reloadAll("Added");
    };
    $$("[data-m]", view).forEach((el) => (el.onchange = async () => {
      const v = el.type === "checkbox" ? el.checked : el.value.trim() || (el.dataset.f === "email" ? null : el.value.trim());
      await q(sb.from("members").update({ [el.dataset.f]: v }).eq("id", el.dataset.m)); await reloadAll("Saved");
    }));
  }
  $$("[data-t]", view).forEach((el) => (el.onchange = async () => {
    await q(sb.from("email_templates").update({ [el.dataset.f]: el.type === "checkbox" ? el.checked : el.value }).eq("key", el.dataset.t));
    toast("Template saved"); await loadGlobal();
  }));
}
/* ----- cycles: create, open, change status, delete ----- */
const ST_LABEL = { setup: "Setting up", active: "Active", archived: "Archived" };
function cyclesPanel(ad) {
  const c = S.cur;
  return `<h2 class="sec" style="margin-top:0">Cycles</h2>

    ${S.cycles.length ? `<table class="stack cycles"><thead><tr><th>Cycle</th><th>Status</th><th>Candidates</th><th></th></tr></thead><tbody>
    ${S.cycles.map((x) => `<tr class="${x.id === c?.id ? "cur" : ""}">
      <td><b>${esc(x.name)}</b>${x.id === c?.id ? ' <span class="mute small">· open now</span>' : ""}</td>
      <td>${ad ? `<select data-cst="${esc(x.id)}" aria-label="Status of ${esc(x.name)}">${Object.entries(ST_LABEL).map(([k, l]) => `<option value="${k}" ${x.status === k ? "selected" : ""}>${l}</option>`).join("")}</select>` : esc(ST_LABEL[x.status])}</td>
      <td class="n">${S.counts?.[x.id] || 0}</td>
      <td><span class="row">${x.id !== c?.id ? `<button class="btn s" type="button" data-copen="${esc(x.id)}">Open</button>` : ""}<button class="btn s" type="button" data-cexp="${esc(x.id)}">Export</button>${ad ? `<button class="btn s" type="button" data-cdel="${esc(x.id)}">Delete</button>` : ""}</span></td></tr>`).join("")}
    </tbody></table>` : '<p class="mute">No cycles yet.</p>'}
    <div id="cDelBox"></div>
    ${ad ? `<div class="row" style="margin-top:14px"><input id="ncName" placeholder="New cycle name, e.g. Spring 2027" aria-label="New cycle name" style="flex:1 1 220px;width:auto">
      <label class="row small" style="font-weight:400"><input type="checkbox" id="ncActive" checked> Make it the Active cycle</label>
      <button class="btn p" type="button" id="ncGo">Create cycle</button></div>
` : ""}`;
}
async function setCycleStatus(id, st) {
  if (st === "active") {
    const other = S.cycles.find((x) => x.status === "active" && x.id !== id);
    if (other) await q(sb.from("cycles").update({ status: "archived" }).eq("id", other.id));
  }
  await q(sb.from("cycles").update({ status: st }).eq("id", id));
}
function bindCycles(ad) {
  $$("[data-cexp]", view).forEach((b) => (b.onclick = async () => {
    b.disabled = true; b.textContent = "Exporting…";
    try { await exportCycle(S.cycles.find((x) => x.id === b.dataset.cexp)); }
    catch (e) { toast("Export failed: " + (e.message || e)); }
    b.disabled = false; b.textContent = "Export";
  }));
  $$("[data-copen]", view).forEach((b) => (b.onclick = async () => { S.cur = S.cycles.find((x) => x.id === b.dataset.copen); S.ui.cycle = S.cur.id; S.imp = null; renderCycleSelect(); await loadCycle(); toast(`Now viewing ${S.cur.name}`); }));
  if (!ad) return;
  $$("[data-cst]", view).forEach((s) => (s.onchange = async () => {
    const x = S.cycles.find((y) => y.id === s.dataset.cst);
    await setCycleStatus(x.id, s.value);
    await reloadAll(s.value === "active" ? `${x.name} is now the Active cycle` : `${x.name} set to ${ST_LABEL[s.value]}`);
  }));
  $$("[data-cdel]", view).forEach((b) => (b.onclick = () => {
    const x = S.cycles.find((y) => y.id === b.dataset.cdel), n = S.counts?.[x.id] || 0;
    $("#cDelBox").innerHTML = `<div class="note danger"><p style="margin:0 0 8px"><b>Delete ${esc(x.name)}?</b> This permanently removes the cycle${n ? ` and its <b>${n} candidate${n === 1 ? "" : "s"}</b>, with all their votes, interviews, ratings and decisions` : ""}. It can't be undone.</p>
      <label class="small">Type <b>${esc(x.name)}</b> to confirm<input id="cDelName" autocomplete="off"></label>
      <p class="row"><button class="btn r s" type="button" id="cDelGo" disabled>Delete ${esc(x.name)}</button><button class="btn s" type="button" id="cDelNo">Cancel</button></p></div>`;
    const inp = $("#cDelName"), go = $("#cDelGo");
    inp.focus();
    inp.oninput = () => (go.disabled = inp.value.trim() !== x.name);
    $("#cDelNo").onclick = () => ($("#cDelBox").innerHTML = "");
    go.onclick = async () => {
      go.disabled = true; go.textContent = "Deleting…";
      await q(sb.from("cycles").delete().eq("id", x.id));
      if (S.cur?.id === x.id) { S.ui.cycle = null; S.cur = null; }
      await reloadAll(`${x.name} deleted`);
    };
  }));
  $("#ncGo").onclick = async () => {
    const name = $("#ncName").value.trim(); if (!name) return $("#ncName").focus();
    if (S.cycles.some((x) => x.name.toLowerCase() === name.toLowerCase())) { toast("There's already a cycle with that name"); return; }
    const makeActive = $("#ncActive").checked;
    const b = S.cur || {};
    const [row] = await q(sb.from("cycles").insert({ name, status: "setup", w_r1: b.w_r1 ?? 0.6, w_r2: b.w_r2 ?? 0.4, teams: b.teams || [], r1_booking_url: b.r1_booking_url || null, r2_booking_url: b.r2_booking_url || null,
      r1_match: b.r1_match || "round 1, r1, behavioral", r2_match: b.r2_match || "round 2, r2, case", import_map: b.import_map || {} }).select());
    if (makeActive) await setCycleStatus(row.id, "active");
    S.ui.cycle = row.id; S.cur = row; S.imp = null;
    await reloadAll(`${name} created${makeActive ? " and set as the Active cycle" : ""}. Import its applications on the Import tab.`);
  };
}
async function reloadAll(msg) {
  await loadGlobal();
  S.cur = S.cycles.find((c) => c.id === (S.ui.cycle || S.cur?.id)) || S.cycles.find((c) => c.status === "active") || S.cycles[0] || null;
  renderCycleSelect(); await loadCycle(); if (msg) toast(msg);
}

/* ============================== drawer ============================== */
const dlg = $("#drawer");
dlg.addEventListener("close", () => (S.ui.openId = null));
dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); });
function decBtns(field, opts, cur) {
  return `<div class="dec"><span>Decision</span>${opts.map(([v, l, no]) => `<button type="button" class="${no ? "no" : ""}" data-dec="${field}" data-v="${esc(v)}" aria-pressed="${cur === v}">${l}</button>`).join("")}${cur ? `<button type="button" data-dec="${field}" data-v="" style="border-style:dashed">Clear</button>` : ""}</div>`;
}
/* ============================== export ============================== */
// One Excel file per cycle with everything worth keeping, ready to drop into Google Drive.
async function exportCycle(cy) {
  const all = async (qb) => { const { data, error } = await qb; if (error) throw error; return data || []; };
  const [apps, slots, scores, outbox] = await Promise.all([
    all(sb.from("applicants").select("*").eq("cycle_id", cy.id).order("blind_no")),
    all(sb.from("slots").select("*").eq("cycle_id", cy.id).order("starts_at")),
    all(sb.from("applicant_scores").select("*").eq("cycle_id", cy.id)),
    all(sb.from("outbox").select("applicant_id, template_key, to_email, status, sent_at, applicants!inner(cycle_id)").eq("applicants.cycle_id", cy.id)),
  ]);
  const ids = apps.map((a) => a.id);
  const reviews = [];
  for (let i = 0; i < ids.length; i += 150) reviews.push(...(await all(sb.from("reviews").select("*").in("applicant_id", ids.slice(i, i + 150)))));
  const XLSX = await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
  const tz = { timeZone: TIME_ZONE };
  const when = (t) => (t ? new Date(t).toLocaleString("en-US", { ...tz, weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "");
  const who = (id) => S.members.find((m) => m.id === id)?.name || "";
  const nm = (a) => `${a.first_name} ${a.last_name}`.trim();
  const byId = Object.fromEntries(apps.map((a) => [a.id, a]));
  const sc = Object.fromEntries(scores.map((x) => [x.applicant_id, x]));
  const COLOR = { Yes: "Green", Maybe: "Yellow", No: "Red" };
  const slotOf = (id, R) => slots.find((x) => x.applicant_id === id && x.round === R) || {};
  const votesOf = (id) => reviews.filter((r) => r.applicant_id === id && r.vote);
  // ranking: final score, then R1 rating
  const ranked = [...apps].sort((x, y) => (sc[y.id]?.final_score ?? -1) - (sc[x.id]?.final_score ?? -1) || (sc[y.id]?.r1_rating ?? -1) - (sc[x.id]?.r1_rating ?? -1));
  let rank = 0;
  const candidates = ranked.map((a) => {
    const s = sc[a.id] || {}, v = votesOf(a.id), r1 = slotOf(a.id, "R1"), r2 = slotOf(a.id, "R2");
    return {
      "Rank": s.final_score != null ? ++rank : "", "Name": nm(a), "NC State email": a.email, "Other email": a.personal_email || "", "Track": a.track,
      "Year": a.year || "", "Major": a.major || "", "Minor": a.minor || "", "Graduation": a.grad || "", "Applied": when(a.submitted_at || a.created_at),
      "Where they ended": a.stage, "Screening votes": v.map((r) => COLOR[r.vote]).join(" + "), "Screening points": v.reduce((t, r) => t + ({ Yes: 2, Maybe: 1, No: 0 })[r.vote], 0) || (v.length ? 0 : ""),
      "Screening decision": a.app_decision === "Yes" ? "Invited to R1" : a.app_decision === "No" ? "Cut" : "",
      "R1 time": when(r1.starts_at), "R1 interviewers": [who(r1.exec_id), who(r1.shadow_id)].filter(Boolean).join(" + "), "R1 rating": s.r1_rating ?? "",
      "R1 decision": a.r1_decision === "Yes" ? "Advanced to case" : a.r1_decision === "No" ? "Cut" : "",
      "R2 time": when(r2.starts_at), "R2 interviewers": [who(r2.exec_id), who(r2.shadow_id)].filter(Boolean).join(" + "), "R2 rating": s.r2_rating ?? "",
      "R2 decision": a.r2_decision === "Yes" ? "Offer" : a.r2_decision || "", "Final score": s.final_score ?? "", "Final decision": a.final_decision || "", "Team": a.team || "",
      "Advocates": [r1.advocates, r2.advocates].filter(Boolean).join("; "), "Notes": a.notes || "", "Resume": a.resume_url || "",
    };
  });
  const screening = reviews.filter((r) => r.vote || r.comment).map((r) => ({ "Applicant": nm(byId[r.applicant_id]), "Track": byId[r.applicant_id].track, "Reviewer": who(r.member_id), "Vote": COLOR[r.vote] || "", "Comment": r.comment || "" }))
    .sort((x, y) => x.Applicant.localeCompare(y.Applicant));
  const guides = { R1: parseGuide(S.settings[`guide:R1:${cy.id}`] ?? DEFAULT_GUIDE.R1), R2: parseGuide(S.settings[`guide:R2:${cy.id}`] ?? DEFAULT_GUIDE.R2) };
  const interviews = slots.filter((x) => x.applicant_id).map((x) => {
    const a = byId[x.applicant_id], gn = x.guide_notes || {};
    const qn = Object.keys(gn).sort((p, q) => p - q).map((k) => { const g = guides[x.round][+k]; const v = gn[k]; return `${g ? g.q : "Question " + (+k + 1)}${v.skipped ? " (didn't get to it)" : ""}${v.note ? ": " + v.note : ""}`; }).join("\n\n");
    return { "Applicant": a ? nm(a) : "", "Track": a?.track || "", "Round": x.round === "R1" ? "Round 1 (behavioral)" : "Round 2 (case)", "Time": when(x.starts_at), "Room": x.room || "", "Minutes": x.minutes,
      "Interviewer 1": who(x.exec_id), "Rating 1": x.rating ?? "", "Commentary 1": x.comments || "", "Interviewer 2": who(x.shadow_id), "Rating 2": x.rating2 ?? "", "Commentary 2": x.comment2 || "",
      "Attire OK": x.attire == null ? "" : x.attire ? "Yes" : "No", "Advocates": x.advocates || "", "Question notes": qn };
  });
  const qs = [...new Set(apps.flatMap((a) => (a.answers || []).map((x) => x.q)))];
  const answers = apps.map((a) => Object.fromEntries([["Applicant", nm(a)], ["Track", a.track], ...qs.map((q) => [q.length > 250 ? q.slice(0, 250) + "…" : q, (a.answers || []).find((x) => x.q === q)?.a || ""])]));
  const TL = Object.fromEntries(S.templates.map((t) => [t.key, t.label]));
  const emails = outbox.filter((o) => o.status === "sent").map((o) => ({ "Applicant": byId[o.applicant_id] ? nm(byId[o.applicant_id]) : "", "Email": TL[o.template_key] || o.template_key, "To": o.to_email, "Sent": when(o.sent_at) }));
  const count = (st) => apps.filter((a) => a.stage === st).length;
  const summary = [["Cycle", cy.name], ["Status", ST_LABEL[cy.status] || cy.status], ["Exported", when(new Date())], ["Final score", `Round 1 × ${cy.w_r1} + Round 2 × ${cy.w_r2}`], [],
    ["Applied", apps.length], ["Consultant", apps.filter((a) => a.track === "Consultant").length], ["DCP", apps.filter((a) => a.track === "DCP").length],
    ["Invited to round 1", apps.filter((a) => a.app_decision === "Yes").length], ["Advanced to case", apps.filter((a) => a.r1_decision === "Yes").length],
    ["Offers", apps.filter((a) => a.r2_decision === "Yes").length], ["Accepted (members)", count("Member")], [], ["Interviews held", interviews.length], ["Screening votes", screening.length]];
  const wb = XLSX.utils.book_new();
  const add = (name, rows, widths) => {
    const ws = Array.isArray(rows[0]) || !rows.length ? XLSX.utils.aoa_to_sheet(rows.length ? rows : [["Nothing here"]]) : XLSX.utils.json_to_sheet(rows);
    if (widths) ws["!cols"] = widths.map((w) => ({ wch: w }));
    XLSX.utils.book_append_sheet(wb, ws, name);
  };
  add("Summary", summary, [24, 40]);
  add("Candidates and ranking", candidates, [6, 22, 26, 26, 11, 11, 22, 18, 12, 24, 16, 18, 10, 16, 24, 24, 9, 16, 24, 24, 9, 14, 10, 14, 14, 24, 40, 30]);
  add("Screening votes", screening, [22, 11, 20, 8, 70]);
  add("Interviews", interviews, [22, 11, 20, 24, 14, 8, 18, 9, 50, 18, 9, 50, 9, 24, 90]);
  add("Application answers", answers, [22, 11, ...qs.map(() => 45)]);
  add("Emails sent", emails, [22, 26, 28, 24]);
  XLSX.writeFile(wb, `180DC ${cy.name} recruitment export.xlsx`);
  toast(`Exported ${cy.name}: ${apps.length} applicants, ${interviews.length} interviews`);
}

// Interview guides, editable per cycle in Settings. Format: blocks split by a blank line;
// first line is the question ("Extra:" in front = optional), lines starting with "-" are what a good answer looks like.
const DEFAULT_GUIDE = {
  R1: `Tell us about yourself and your background.
- Big resume question: look at their resume beforehand
- Good start to an elevator pitch
- Gives relevant information

We have read your application, but we want to hear from you directly: Why 180DC specifically?
- Mission-driven impact
- Mentions past deliverables
- Wants to contribute
- Personal/professional growth
- Real-world experience
- Creativity / calculated risks
- Desire to see the value of their work

You're on a team with three other Consultants and you're speaking with non-profit X, which expresses concerns over its supply chain management efforts. You are not interested in supply chain, nor have educational experience in supply chain. Your Project Leader is assigning meetings with the team to establish roles for each Consultant, and it appears that they may choose you to work on the supply chain deliverable. How would you approach this?
- Asks the PL about a different deliverable, but not simply as a complaint: backs it up with their major, expertise in another area, or how it helps the team and client reach their strategic objectives
- Understands that "I don't want to do supply chain" isn't a valid response to being assigned a supply chain deliverable
- Is transparent with the PL about hesitancy in an unfamiliar area; understands asking for guidance is acceptable, even encouraged, rather than sweeping concerns under the rug
- Is willing to take on the deliverable but will bring challenges to the PL and seek their support; understands the importance of communication

Tell me about a time you needed to collect information and recommend a solution to a difficult problem.

What do you believe are the biggest challenges facing nonprofits today? How would you address them?
- Awareness of current challenges: relevant, specific ones such as funding shortages, volunteer retention, competition for donations, adapting to digital transformation
- Critical thinking: thoughtful, practical solutions such as new fundraising strategies, partnerships, or technology for efficiency
- Understands the nonprofit sector: mission-driven focus and reliance on community support
- Passion for impact: genuinely cares about helping nonprofits

Ask them about a couple of things on their resume or written application. (Make sure they aren't BS.)
- Explains experiences thoughtfully

Extra: Describe a situation where you took the initiative to learn a new skill or knowledge area. What motivated you, and what did you learn?

Extra: What are your short and long-term goals?`,
  R2: "",
};
const guideKey = (R) => `guide:${R}:${S.cur?.id || ""}`;
const guideText = (R) => S.settings[guideKey(R)] ?? DEFAULT_GUIDE[R] ?? "";
function parseGuide(text) {
  return String(text || "").split(/\n\s*\n/).map((b) => b.split("\n").map((l) => l.trim()).filter(Boolean)).filter((l) => l.length).map((lines) => {
    let q = lines[0], extra = false;
    if (/^extra:\s*/i.test(q)) { extra = true; q = q.replace(/^extra:\s*/i, ""); }
    return { q, extra, good: lines.slice(1).filter((l) => l.startsWith("-")).map((l) => l.replace(/^-\s*/, "")) };
  });
}
const GUIDE_INFO = { R1: "20 minutes, then 5 minutes to debrief. Mark any questions you didn't have time for.", R2: "" };
function ivBlock(a, round) {
  const s = slotFor(a.id, round);
  if (!s) {
    return `<p class="mute small">Not booked yet.</p>
      ${isAdmin() ? `<details class="small"><summary>Add the interview by hand</summary><div class="grid"><label>Date and time<input type="datetime-local" data-hw="${round}"></label><label>Room<input data-hr="${round}"></label></div>
      <p><button class="btn s" type="button" data-hadd="${round}">Add ${round} interview</button></p></details>` : ""}`;
  }
  const ev = eventFor(s.id);
  const g = parseGuide(guideText(round)), gn = s.guide_notes || {};
  const n1 = memberName(s.exec_id) || "Interviewer 1", n2 = memberName(s.shadow_id) || "Interviewer 2";
  const both = [s.rating, s.rating2].filter((v) => v != null);
  const avg = both.length ? both.reduce((x, y) => x + +y, 0) / both.length : null;
  let num = 0;
  return `<div class="iv"><p style="margin:0 0 8px"><b>${s.starts_at ? esc(fmtWhen(s.starts_at)) : "No time recorded"}</b> ${s.room ? "· " + esc(s.room) : ""} <span class="mute small">${ev ? "· booked on Google Calendar" : ""}</span></p>
    <div class="grid"><label>Interviewer 1<select data-iv="${esc(s.id)}" data-f="exec_id">${ivOpts(s.exec_id)}</select></label>
    <label>Interviewer 2<select data-iv="${esc(s.id)}" data-f="shadow_id">${ivOpts(s.shadow_id)}</select></label></div></div>
    ${g.length ? `<h3 class="gh">Questions</h3>${GUIDE_INFO[round] ? `<p class="mute small">${GUIDE_INFO[round]}</p>` : ""}
      ${g.map((x, i) => { const k = String(i), v = gn[k] || {}; const label = x.extra ? "Extra" : String(++num);
        return `<div class="gq ${v.skipped ? "skipped" : ""}"><p class="gqq"><span class="gnum">${label}</span>${esc(x.q)}</p>
          ${x.good.length ? `<details class="good"><summary>What a good answer looks like</summary><ul>${x.good.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></details>` : ""}
          <textarea rows="3" placeholder="Notes" data-gn="${esc(s.id)}" data-k="${k}">${esc(v.note || "")}</textarea>
          <label class="row small" style="font-weight:400;margin-top:4px"><input type="checkbox" data-gs="${esc(s.id)}" data-k="${k}" ${v.skipped ? "checked" : ""}> Didn't get to it</label></div>`; }).join("")}` : ""}
    <h3 class="gh">Post-interview evaluation</h3>
    <div class="row small" style="margin-bottom:10px"><span>Business casual or professional attire?</span>
      <div class="seg" role="group" aria-label="Attire">${[[true, "Yes"], [false, "No"]].map(([v, l]) => `<button type="button" data-attire="${esc(s.id)}" data-v="${v}" aria-pressed="${s.attire === v}">${l}</button>`).join("")}</div></div>
    <div class="grid two">
      <div class="rbox"><b>${esc(n1)}</b><label>Rating /10<input type="number" min="0" max="10" step="0.25" inputmode="decimal" data-iv="${esc(s.id)}" data-f="rating" value="${esc(s.rating ?? "")}"></label>
        <label>Commentary<textarea rows="3" data-iv="${esc(s.id)}" data-f="comments">${esc(s.comments || "")}</textarea></label></div>
      <div class="rbox"><b>${esc(n2)}</b><label>Rating /10<input type="number" min="0" max="10" step="0.25" inputmode="decimal" data-iv="${esc(s.id)}" data-f="rating2" value="${esc(s.rating2 ?? "")}"></label>
        <label>Commentary<textarea rows="3" data-iv="${esc(s.id)}" data-f="comment2">${esc(s.comment2 || "")}</textarea></label></div>
    </div>
    <p class="small" style="margin:8px 0">${avg != null ? `Average: <b>${fmtNum(Math.round(avg * 100) / 100)}</b>${both.length < 2 ? " (one rating so far)" : ""}` : '<span class="mute">No ratings yet.</span>'}</p>
    <label>Advocates<input data-iv="${esc(s.id)}" data-f="advocates" value="${esc(s.advocates || "")}"></label>
    ${ev ? `<p class="mute small">To move or cancel it, change the event in Google Calendar; this updates on the next sync.</p>` : ""}`;
}
// Save one question's notes without overwriting what the other interviewer just typed.
async function saveGuideNote(slotId, k, patch) {
  const { data } = await sb.from("slots").select("guide_notes").eq("id", slotId).single();
  const gn = { ...(data?.guide_notes || {}) };
  gn[k] = { ...(gn[k] || {}), ...patch };
  await q(sb.from("slots").update({ guide_notes: gn }).eq("id", slotId));
  const sl = S.slots.find((x) => x.id === slotId); if (sl) sl.guide_notes = gn;
}
function drawer(id, keepScroll) {
  const a = A(id);
  if (!a) return;
  S.ui.openId = id;
  const scroll = keepScroll ? dlg.scrollTop : 0;
  const r = reached(a), cut = a.stage.startsWith("Cut");
  const revs = S.reviews.filter((x) => x.applicant_id === id);
  const mine = revs.find((x) => x.member_id === S.me.id);
  const s = sc(id);
  const blind = isBlind(a);
  const mineAssigned = assignedTo(id).includes(S.me.id);
  const hideOthers = blind && mineAssigned && !mine?.vote && !isAdmin();
  const queue = myQueue(), qi = queue.findIndex((x) => x.id === id);
  // Tabs: one place for everything about this person, split by stage.
  const TABS = [["app", "Application"], ["r1", "Round 1"], ["r2", "Round 2"], ["fin", "Final"]];
  const tabOn = { app: true, r1: !blind && (r >= 1 || !!a.r1_decision || !!slotFor(id, "R1")), r2: !blind && (r >= 2 || !!a.r2_decision || !!slotFor(id, "R2")), fin: !blind && (r >= 3 || !!a.final_decision) };
  const dflt = ["app", "r1", "r2", "fin"][Math.min(r, 3)];
  let tab = keepScroll && S.ui.dtabFor === id ? S.ui.dtab : dflt;
  if (!tabOn[tab]) tab = "app";
  S.ui.dtab = tab; S.ui.dtabFor = id;
  const tabState = (k, i) => (k === "app" ? (a.app_decision === "No" ? "cut" : a.app_decision ? "on" : "") : k === "r1" ? (a.r1_decision === "No" ? "cut" : a.r1_decision ? "on" : "") : k === "r2" ? (a.r2_decision === "No" ? "cut" : a.r2_decision ? "on" : "") : a.final_decision ? (a.final_decision === "Accepted" ? "on" : "cut") : "");
  const facts = [["NC State email", a.email], ["Other email", a.personal_email], ["Year", a.year], ["Major", a.major], ["Minor", a.minor], ["Graduation", a.grad]].filter(([, v]) => v);
  const pApp = `${blind ? `<div class="panel"><h3>Blind screening</h3>
      ${isAdmin() ? '<p><button class="btn s" type="button" id="reveal">Show names (admins, this session only)</button></p>' : ""}</div>` : `<div class="panel"><h3>Profile</h3>
      <dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}<div><dt>Applied</dt><dd>${esc(fmtWhen(a.submitted_at || a.created_at))}</dd></div></dl>
      ${a.resume_url && /^https:\/\//.test(a.resume_url) ? `<p class="small"><a href="${esc(a.resume_url)}" target="_blank" rel="noopener">Open resume</a></p>` : ""}
      <details class="small"><summary>Edit details</summary><div class="grid" style="margin-top:8px">
      <label>First name<input data-a="first_name" value="${esc(a.first_name)}"></label><label>Last name<input data-a="last_name" value="${esc(a.last_name)}"></label>
      <label>NC State email<input data-a="email" type="email" value="${esc(a.email)}"></label>
      <label>Other email<input data-a="personal_email" type="email" value="${esc(a.personal_email || "")}"></label>
      <label>Track<select data-a="track">${["Consultant", "DCP"].map((t) => `<option ${t === a.track ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label>Year<input data-a="year" value="${esc(a.year || "")}"></label><label>Major<input data-a="major" value="${esc(a.major || "")}"></label>
      <label>Minor<input data-a="minor" value="${esc(a.minor || "")}"></label><label>Graduation<input data-a="grad" value="${esc(a.grad || "")}"></label></div></details></div>`}
    <div class="panel"><h3>Answers</h3>
      ${(blind ? blindAnswers(a.answers) : a.answers || []).map((x) => `<details class="qa" open><summary>${esc(x.q)}</summary><p>${esc(x.a)}</p></details>`).join("") || '<p class="mute">No answers stored.</p>'}</div>
    <div class="panel"><h3>Screening</h3>
      <div class="screen ${mineAssigned ? "mine" : ""}"><h3 style="font-size:18px;margin:0 0 4px">${mineAssigned ? "Your screening vote" : "Your vote"}</h3>
        ${mineAssigned ? `${qi >= 0 ? `<p class="mute small" style="margin:0 0 10px">${queue.filter((x) => !myVote(x.id)).length} left in your queue</p>` : ""}` : ""}
        <div class="vbtns" role="group" aria-label="Your vote">${Object.entries(VOTE).map(([v, [l, c]]) => `<button type="button" class="vbtn ${c}" data-vote="${v}" aria-pressed="${mine?.vote === v}">${l}</button>`).join("")}</div>
        <label style="margin-top:10px">Comment (optional)<textarea id="rvCom" rows="3">${esc(mine?.comment || "")}</textarea></label>
        <p class="row"><button class="btn p" type="button" id="rvSave">${mine?.vote ? "Update vote" : "Save vote"}</button>${qi >= 0 ? `<button class="btn" type="button" id="rvNext">Save and next →</button>` : ""}<span id="rvMsg" class="small mute" role="status"></span></p></div>
      <h3 style="font-size:18px;margin-top:18px">Reviews</h3>
      ${hideOthers ? '<p class="mute small">Other reviewers\' votes show after you vote, so they don\'t sway yours.</p>'
        : revs.filter((x) => x.vote || x.comment).map((x) => `<div class="note"><b>${esc(memberName(x.member_id))}</b> ${voteDot(x.vote)}<p>${esc(x.comment || "")}</p></div>`).join("") || '<p class="mute small">No reviews yet.</p>'}
      ${isAdmin() ? decBtns("app_decision", [["Yes", "Invite to round 1"], ["No", "Cut", 1]], a.app_decision)
        : `<p class="mute small" style="margin-top:12px">${a.app_decision ? `Decision: <b>${a.app_decision === "Yes" ? "Invited to round 1" : "Cut"}</b>` : ""}</p>`}</div>`;
  const pR1 = `<div class="panel"><h3>Round 1 · behavioral ${s.r1_rating != null ? `<span class="mute small">rating ${fmtNum(s.r1_rating)}</span>` : ""}</h3>${ivBlock(a, "R1")}
      ${decBtns("r1_decision", [["Yes", "Advance to case"], ["No", "Cut", 1]], a.r1_decision)}</div>`;
  const pR2 = `<div class="panel"><h3>Round 2 · case ${s.final_score != null ? `<span class="mute small">final score ${fmtNum(s.final_score)}</span>` : ""}</h3>${ivBlock(a, "R2")}
      ${decBtns("r2_decision", [["Yes", "Extend offer"], ["Waitlist", "Waitlist"], ["No", "Cut", 1]], a.r2_decision)}</div>`;
  const pFin = `<div class="panel"><h3>Final</h3>
      <dl class="facts"><div><dt>Round 1 rating</dt><dd>${fmtNum(s.r1_rating)}</dd></div><div><dt>Round 2 rating</dt><dd>${fmtNum(s.r2_rating)}</dd></div><div><dt>Final score</dt><dd>${fmtNum(s.final_score)}</dd></div></dl>
      <label>Team<select data-a="team"><option value="">Unassigned</option>${[...new Set([...(S.cur.teams || []), a.team].filter(Boolean))].map((t) => `<option ${t === a.team ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
      ${decBtns("final_decision", [["Accepted", "Accepted"], ["Waitlist", "Waitlist"], ["No reply", "No reply"], ["Declined", "Declined", 1]], a.final_decision)}</div>`;
  dlg.innerHTML = `<div class="dh"><button class="x" type="button" aria-label="Close">×</button><h2>${esc(label(a))}</h2>
    <div class="mute small">${esc((blind ? [a.track, "Blind screening", a.major] : [a.track, a.stage, a.year, a.major, a.grad && "Grad " + a.grad]).filter(Boolean).join(" · "))}</div>
    <div class="dtabs" role="tablist">${TABS.map(([k, l], i) => `<button type="button" role="tab" data-dtab="${k}" aria-selected="${k === tab}" class="${tabState(k, i)}" ${tabOn[k] ? "" : "disabled"}>${l}</button>`).join("")}</div></div>
  <div class="db">
    ${{ app: pApp, r1: pR1, r2: pR2, fin: pFin }[tab]}
    <div class="panel"><h3>Notes</h3><textarea data-a="notes" placeholder="Anything the team should know, shown on every tab">${esc(a.notes || "")}</textarea>
      ${isAdmin() ? `<p><button class="btn s" type="button" id="del">Delete applicant</button> <span id="delQ"></span></p>` : ""}</div>
  </div>`;
  $$("[data-dtab]", dlg).forEach((b) => (b.onclick = () => { S.ui.dtab = b.dataset.dtab; drawer(id, true); dlg.scrollTop = 0; }));
  dlg.querySelector(".x").onclick = () => dlg.close();
  $$("[data-a]", dlg).forEach((el) => (el.onchange = () => {
    let v = el.value.trim();
    if (["email", "personal_email"].includes(el.dataset.a)) v = v.toLowerCase();
    updApp(id, { [el.dataset.a]: v || (["first_name", "email", "track"].includes(el.dataset.a) ? a[el.dataset.a] : null) });
  }));
  $$("[data-dec]", dlg).forEach((b) => (b.onclick = async () => {
    await updApp(id, { [b.dataset.dec]: b.dataset.v || null });
    const n = S.outbox.filter((o) => o.applicant_id === id && o.status === "pending").length;
    if (n && b.dataset.v) toast("Decision saved. The email is waiting in Outbox.");
  }));
  $$("[data-iv]", dlg).forEach((el) => (el.onchange = () => updSlot(el.dataset.iv, { [el.dataset.f]: ["rating", "rating2"].includes(el.dataset.f) ? num(el.value) : el.value.trim() || null })));
  $$("[data-gn]", dlg).forEach((el) => (el.onchange = () => saveGuideNote(el.dataset.gn, el.dataset.k, { note: el.value.trim() })));
  $$("[data-gs]", dlg).forEach((el) => (el.onchange = async () => { await saveGuideNote(el.dataset.gs, el.dataset.k, { skipped: el.checked }); el.closest(".gq").classList.toggle("skipped", el.checked); }));
  $$("[data-attire]", dlg).forEach((b) => (b.onclick = () => updSlot(b.dataset.attire, { attire: b.dataset.v === "true" })));
  $$("[data-hadd]", dlg).forEach((b) => (b.onclick = () => { const R = b.dataset.hadd; addByHand(id, R, $(`[data-hw="${R}"]`, dlg).value, $(`[data-hr="${R}"]`, dlg).value, R === "R1" ? 25 : 35); }));
  let pick = mine?.vote || null;
  $$("[data-vote]", dlg).forEach((b) => (b.onclick = () => { pick = b.dataset.vote; $$("[data-vote]", dlg).forEach((x) => x.setAttribute("aria-pressed", x === b)); }));
  const saveVote = async () => {
    if (!pick) { $("#rvMsg").textContent = "Pick Green, Yellow or Red first."; return false; }
    const row = { applicant_id: id, member_id: S.me.id, vote: pick, comment: $("#rvCom").value.trim() || null };
    await q(sb.from("reviews").upsert(row, { onConflict: "applicant_id,member_id" }));
    return true;
  };
  if ($("#rvSave")) $("#rvSave").onclick = async () => { if (await saveVote()) { await loadCycle(); toast("Vote saved"); } };
  if ($("#rvNext")) $("#rvNext").onclick = async () => {
    if (!(await saveVote())) return;
    await loadCycle();
    const next = myQueue().find((x) => x.id !== id && !myVote(x.id));
    if (next) drawer(next.id); else { dlg.close(); toast("Your queue is done. Thank you!"); }
  };
  if ($("#reveal")) $("#reveal").onclick = () => { S.ui.reveal = true; render(); drawer(id, true); toast("Names shown for this session"); };
  if ($("#del")) $("#del").onclick = () => {
    $("#delQ").innerHTML = `Delete for everyone? <button class="btn r s" type="button" id="delY">Yes, delete</button>`;
    $("#delY").onclick = async () => { await q(sb.from("applicants").delete().eq("id", id)); dlg.close(); await loadCycle(); toast("Deleted"); };
  };
  if (!dlg.open) dlg.showModal();
  dlg.scrollTop = scroll;
}

start();

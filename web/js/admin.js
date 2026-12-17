import { sb, $, $$, esc, num, fmtNum, fmtWhen, fmtDay, fmtTime, dayKey, toast, errText, configured } from "./common.js";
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
  $("#hdr").hidden = false; $("#numsBand").hidden = false;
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
    q(sb.from("outbox").select("*, applicants!inner(cycle_id, first_name, last_name)").eq("applicants.cycle_id", id).order("created_at", { ascending: false })),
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

const ROUTES = [["pipeline", "Candidates"], ["import", "Import"], ["screening", "Screening"], ["interviews", "Interviews"], ["rankings", "Rankings"], ["final", "Final list"], ["outbox", "Outbox"], ["settings", "Settings"]];
const route = () => { const r = location.hash.slice(1); return ROUTES.some(([k]) => k === r) ? r : "pipeline"; };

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
  const pend = S.outbox.filter((o) => o.status === "pending").length;
  const unm = S.events.filter((e) => e.status === "unmatched").length;
  const todo = S.me ? S.assign.filter((x) => x.member_id === S.me.id && A(x.applicant_id)?.stage === "Applied" && !myVote(x.applicant_id)).length : 0;
  const badge = (k) => (k === "outbox" ? pend : k === "interviews" ? unm : k === "screening" ? todo : 0);
  $("#tabs").innerHTML = ROUTES.map(([k, l]) => `<a href="#${k}" ${k === r ? 'aria-current="page"' : ""}>${l}${badge(k) ? `<span class="n">${badge(k)}</span>` : ""}</a>`).join("");
  renderNums();
  if (!S.cur && r !== "settings") {
    view.innerHTML = `<div class="empty"><h2>No recruitment cycle yet</h2><p>${isAdmin() ? "Create one in Settings." : "Ask an admin to create one."}</p>${isAdmin() ? `<a class="btn p" href="#settings" style="display:inline-block;text-decoration:none;padding-top:10px">Go to Settings</a>` : ""}</div>`;
    return;
  }
  ({ pipeline: vPipeline, import: vImport, screening: vScreening, interviews: vInterviews, rankings: vRankings, final: vFinal, outbox: vOutbox, settings: vSettings })[r]();
  if (S.ui.openId && $("#drawer").open) drawer(S.ui.openId, true);
}
function renderNums() {
  const list = S.apps.filter((a) => S.ui.track === "All" || a.track === S.ui.track);
  const n = [0, 0, 0, 0, 0];
  list.forEach((a) => { const r = reached(a); for (let i = 0; i <= Math.min(r, 3); i++) n[i]++; if (a.stage === "Member") n[4]++; });
  const lab = ["Applied", "Reached round 1", "Reached round 2", "Reached final", "Members"];
  $("#nums").innerHTML = n.map((v, i) => `<div class="${i === 4 ? "hot" : ""}"><b>${v}</b><span>${lab[i]}</span></div>`).join("");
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
    view.innerHTML = head + `<p class="mute small">${list.length} of ${S.apps.length} candidates. Click a name to read the application, vote and log decisions.</p>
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
    <p class="mute small">Cards move on their own when a decision is logged. New Google Form responses come in on the Import tab.</p>`;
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
    ${!hasTrackCol ? '<p class="mute small">Separate Consultant and DCP forms? Import each file and pick the track for it.</p>' : built.unclearTrack ? `<p class="small" style="color:var(--redink)">${built.unclearTrack} responses don't say Consultant or DCP; they'll come in as Consultant.</p>` : ""}
  </div>
  <div class="panel"><h3>2. Columns</h3>
    <p class="mute small">Most columns are read correctly on their own. Every question you leave as "Application answer" shows up on the candidate's page.</p>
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
    <p class="mute small">Blind screening: you see only the answers, never the name, email, year, graduation date or resume. Vote Green, Yellow or Red. Other reviewers' votes stay hidden until you've voted.</p>
  </div>

  ${progress.length ? `<h2 class="sec">Team progress <span class="mute small">${totalDone} of ${totalAsg} reviews done</span></h2>
  <div class="meter"><i style="width:${pct(totalDone, totalAsg)}%"></i></div>
  <table class="stack"><thead><tr><th>Reviewer</th><th>Done</th><th>Left</th><th></th></tr></thead><tbody>
  ${progress.map((p) => `<tr><td>${esc(p.m.name)}${p.m.role === "shadow" ? ' <span class="tag">shadow</span>' : ""}</td><td class="n">${p.done} / ${p.total}</td><td class="n">${p.total - p.done}</td><td style="width:40%"><div class="meter thin"><i style="width:${pct(p.done, p.total)}%"></i></div></td></tr>`).join("")}
  </tbody></table>` : ""}

  ${ad ? `<div class="panel"><h3>Assign reviewers</h3>
    <p class="small">Pick who's screening this cycle. Each applicant still in "Applied" gets <b>${k}</b> different reviewers, split evenly. People already assigned keep their applicants, so run this again after each import and only the new applicants are assigned.</p>
    <div class="rgrid">${eligible.map((m) => `<label class="row small" style="font-weight:400"><input type="checkbox" data-rv="${esc(m.id)}" ${picked.includes(m.id) ? "checked" : ""}> ${esc(m.name)}${m.role === "shadow" ? ' <span class="tag">shadow</span>' : ""}</label>`).join("")}</div>
    ${S.members.some((m) => m.active && !m.email) ? `<p class="mute small">Not listed: ${S.members.filter((m) => m.active && !m.email).map((m) => esc(m.name)).join(", ")}. They need an email on the roster (Settings) to sign in and screen.</p>` : ""}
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
  <p class="mute small">Grouped by color combo so you can go through them together, best first. Nothing moves on until an admin clicks Invite or Cut; that reveals the name, and invite and decline emails wait in Outbox for approval.</p>
  ${groups.length ? `<div class="combos">${groups.map((g) => `<a href="#combo-${esc(g.key.replace(/\W+/g, "-"))}" class="combo">${g.dots.length ? g.dots.map(voteDot).join("") : "<b>Still voting</b>"} <b>${g.rows.length}</b></a>`).join("")}</div>` : ""}
  <div class="scroll"><table class="stack"><thead><tr><th>Applicant</th><th>Track</th><th>Votes</th><th>Score</th><th>Decision</th></tr></thead><tbody>
  ${groups.map((g) => `<tr class="grp" id="combo-${esc(g.key.replace(/\W+/g, "-"))}"><td colspan="5"><b>${esc(g.key)}</b> <span class="mute small">${g.rows.length} applicant${g.rows.length === 1 ? "" : "s"}</span></td></tr>` + g.rows.map((r) => `<tr><td><a href="#" data-open="${esc(r.a.id)}"><b>${esc(label(r.a))}</b></a></td><td>${tag(r.a.track)}</td>
    <td class="small">${r.who.length ? r.who.map((mid, i) => `<span class="nowrap">${esc(memberName(mid))} ${voteDot(r.votes[i])}</span>`).join("<br>") : '<span class="mute">No reviewers yet</span>'}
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
      <td>${a ? `<a href="#" data-open="${esc(a.id)}"><b>${esc(fullName(a))}</b></a>${tag(a.track)}` : '<span class="mute">Nobody</span>'}<div class="mute small">${ev ? "Booked on Google Calendar" : "Added by hand"}</div></td>
      <td><select data-s="${esc(s.id)}" data-f="exec_id" aria-label="Exec">${memberOpts(s.exec_id)}</select></td>
      <td><select data-s="${esc(s.id)}" data-f="shadow_id" aria-label="Shadow">${memberOpts(s.shadow_id)}</select></td>
      <td><input type="number" min="0" max="10" step="0.25" inputmode="decimal" style="width:5.5em" data-s="${esc(s.id)}" data-f="rating" value="${esc(s.rating ?? "")}" aria-label="Rating"></td>
      <td>${!ev && s.rating == null && !s.comments ? `<button class="btn s" type="button" data-del="${esc(s.id)}">Remove</button>` : ""}</td></tr>`;
  };
  const head = `<thead><tr><th>Time</th><th>Room</th><th>Candidate</th><th>Exec</th><th>Shadow</th><th>Rating /10</th><th></th></tr></thead>`;
  const evRow = (e) => `<tr><td class="n">${esc(fmtWhen(e.starts_at))}</td>
      <td><b>${esc(e.guest_name || "No name")}</b><div class="mute small" style="overflow-wrap:anywhere">${esc(e.guest_email || "")}</div>${e.note ? `<div class="small warn">${esc(e.note)}</div>` : ""}</td>
      <td class="small mute">${esc(e.title || "")}</td>
      <td><select data-link="${esc(e.id)}" aria-label="Who is this?"><option value="">Who is this?</option>${byName.map((c) => `<option value="${esc(c.id)}" ${c.id === e.applicant_id ? "selected" : ""}>${esc(label(c))} (${esc(c.stage)})</option>`).join("")}</select></td>
      <td><button class="btn s" type="button" data-ign="${esc(e.id)}">Not an interview</button></td></tr>`;
  view.innerHTML = `<div class="bar"><div class="seg" role="group" aria-label="Round">${[["R1", "Round 1 · behavioral"], ["R2", "Round 2 · case"]].map(([k, l]) => `<button type="button" data-round="${k}" aria-pressed="${R === k}">${l}</button>`).join("")}</div>${trackSeg()}<input type="search" id="q" placeholder="Search candidate" aria-label="Search" value="${esc(S.ui.q)}"></div>
    ${syncLine()}
    ${unm.length ? `<div class="panel alert"><h3>${unm.length} booking${unm.length === 1 ? "" : "s"} we couldn't match</h3>
      <p class="small">These people booked a ${R === "R1" ? "round 1" : "round 2"} time on Google Calendar, but their email and name didn't match anyone imported. Pick who each one is, or mark it as not an interview.</p>
      <div class="scroll"><table class="stack"><thead><tr><th>When</th><th>Booked by</th><th>Event</th><th>Candidate</th><th></th></tr></thead><tbody>${unm.map(evRow).join("")}</tbody></table></div></div>` : ""}
    ${unmOther ? `<p class="small warn">${unmOther} unmatched booking${unmOther === 1 ? "" : "s"} in the other round.</p>` : ""}
    ${waiting.length ? `<div class="note"><b>${waiting.length} in ${stage} haven't booked yet:</b> ${waiting.map((a) => `<a href="#" data-open="${esc(a.id)}">${esc(fullName(a))}</a>`).join(", ")}.${S.cur[R === "R1" ? "r1_booking_url" : "r2_booking_url"] ? ` <button class="btn s" type="button" id="cpLink">Copy booking link</button>` : ""}</div>` : ""}
    ${cancelled.length ? `<p class="small mute">Cancelled on Google Calendar: ${cancelled.map((e) => esc(`${fullName(A(e.applicant_id) || { first_name: e.guest_name || "", last_name: "" })} (${fmtWhen(e.starts_at)})`)).join(", ")}.</p>` : ""}
    ${days.map((d) => { const ds = timed.filter((s) => dayKey(s.starts_at) === d); return `<h2 class="day">${esc(fmtDay(ds[0].starts_at))} <span class="mute small">${ds.length} interview${ds.length === 1 ? "" : "s"}</span></h2><table class="stack">${head}<tbody>${ds.map(row).join("")}</tbody></table>`; }).join("") || `<p class="mute">No ${R === "R1" ? "round 1" : "round 2"} interviews yet. They appear here as candidates book on Google Calendar.</p>`}
    ${list.some((s) => !s.starts_at) ? `<h2 class="day">No time recorded</h2><table class="stack">${head}<tbody>${list.filter((s) => !s.starts_at).map(row).join("")}</tbody></table>` : ""}
    <div class="panel"><h3>Add an interview by hand</h3>
      <p class="mute small">For someone who booked another way. Calendar bookings show up on their own.</p>
      <div class="grid">
        <label>Candidate<select id="hWho"><option value="">Choose</option>${byName.filter((c) => !slotFor(c.id, R)).map((c) => `<option value="${esc(c.id)}">${esc(label(c))} (${esc(c.stage)})</option>`).join("")}</select></label>
        <label>Date and time<input id="hWhen" type="datetime-local"></label>
        <label>Room<input id="hRoom"></label>
        <label>Minutes<input id="hMin" type="number" value="${R === "R1" ? 25 : 35}" min="5"></label>
      </div>
      <p><button class="btn p" type="button" id="hGo">Add ${R} interview</button></p></div>
    ${ignored.length ? `<details class="small"><summary>${ignored.length} calendar event${ignored.length === 1 ? "" : "s"} marked as not an interview</summary>${ignored.map((e) => `<p>${esc(fmtWhen(e.starts_at))} · ${esc(e.guest_name || e.guest_email || "")} · ${esc(e.title || "")} <button class="btn s" type="button" data-unign="${esc(e.id)}">Undo</button></p>`).join("")}</details>` : ""}`;
  $$("[data-round]", view).forEach((b) => (b.onclick = () => { S.ui.round = b.dataset.round; keepUI(); render(); }));
  $$("[data-s]", view).forEach((el) => (el.onchange = () => updSlot(el.dataset.s, { [el.dataset.f]: el.dataset.f === "rating" ? num(el.value) : el.value || null })));
  $$("[data-del]", view).forEach((b) => (b.onclick = async () => { await q(sb.from("slots").delete().eq("id", b.dataset.del)); await loadCycle(); }));
  $$("[data-link]", view).forEach((s) => (s.onchange = async () => {
    if (!s.value) return;
    const r = await q(sb.rpc("link_calendar_event", { p_event: s.dataset.link, p_applicant: s.value }));
    await loadCycle(); toast(r === "matched" ? "Linked. Their interview is on the schedule." : "Saved, but they already have another booking this round.");
  }));
  $$("[data-ign]", view).forEach((b) => (b.onclick = async () => { await q(sb.rpc("ignore_calendar_event", { p_event: b.dataset.ign, p_ignore: true })); await loadCycle(); }));
  $$("[data-unign]", view).forEach((b) => (b.onclick = async () => { await q(sb.rpc("ignore_calendar_event", { p_event: b.dataset.unign, p_ignore: false })); await loadCycle(); }));
  $("#cpLink") && ($("#cpLink").onclick = () => copy(S.cur[R === "R1" ? "r1_booking_url" : "r2_booking_url"], "Booking link copied"));
  $("#hGo").onclick = () => addByHand($("#hWho").value, R, $("#hWhen").value, $("#hRoom").value, $("#hMin").value);
  bindCommon();
}
async function addByHand(who, round, when, room, mins) {
  if (!who) { toast("Choose a candidate"); return; }
  if (!when) { toast("Pick a date and time"); return; }
  await q(sb.from("slots").insert({ cycle_id: S.cur.id, round, applicant_id: who, starts_at: new Date(when).toISOString(), room: room.trim() || null, minutes: Number(mins) || (round === "R1" ? 25 : 35) }));
  await loadCycle(); toast("Interview added");
}

/* ============================== rankings ============================== */
function vRankings() {
  const t = S.ui.rankTrack, c = S.cur;
  const pool = S.apps.filter((a) => a.track === t && (a.r1_decision || sc(a.id).r1_rating != null));
  const r2 = pool.filter((a) => a.r1_decision === "Yes").sort((x, y) => (sc(y.id).final_score ?? -1) - (sc(x.id).final_score ?? -1) || (sc(y.id).r1_rating ?? -1) - (sc(x.id).r1_rating ?? -1));
  const r1 = [...pool].sort((x, y) => (sc(y.id).r1_rating ?? -1) - (sc(x.id).r1_rating ?? -1));
  const adv = (a) => [slotFor(a.id, "R1")?.advocates, slotFor(a.id, "R2")?.advocates].filter(Boolean).join("; ");
  view.innerHTML = `<div class="bar"><div class="seg" role="group" aria-label="Track">${["Consultant", "DCP"].map((k) => `<button type="button" data-rt="${k}" aria-pressed="${t === k}">${k}s</button>`).join("")}</div>
      <span class="mute small">Final score = behavioral × ${esc(c.w_r1)} + case × ${esc(c.w_r2)}</span></div>
    <div class="twocol">
      <div><h2 class="sec" style="margin-top:0">After round 2</h2><table class="stack"><thead><tr><th>#</th><th>Name</th><th>R1</th><th>R2</th><th>Final</th><th>Decision</th></tr></thead><tbody>
      ${r2.map((a, i) => `<tr class="click ${a.r2_decision === "No" ? "cut" : ""}" data-open="${esc(a.id)}"><td class="rank">${i + 1}</td><td>${esc(fullName(a))}${adv(a) ? `<div class="mute small">Advocates: ${esc(adv(a))}</div>` : ""}</td><td class="n">${fmtNum(sc(a.id).r1_rating)}</td><td class="n">${fmtNum(sc(a.id).r2_rating)}</td><td class="n" style="color:var(--brandink)">${fmtNum(sc(a.id).final_score)}</td><td>${chip(a.r2_decision)}</td></tr>`).join("") || '<tr><td colspan="6" class="mute">Nobody has advanced past round 1 yet.</td></tr>'}
      </tbody></table></div>
      <div><h2 class="sec" style="margin-top:0">Round 1</h2><table class="stack"><thead><tr><th>#</th><th>Name</th><th>Rating</th><th>Interviewers</th><th>Decision</th></tr></thead><tbody>
      ${r1.map((a, i) => { const s = slotFor(a.id, "R1"); return `<tr class="click ${a.r1_decision === "No" ? "cut" : ""}" data-open="${esc(a.id)}"><td class="rank">${i + 1}</td><td>${esc(fullName(a))}</td><td class="n">${fmtNum(sc(a.id).r1_rating)}</td><td>${esc([memberName(s?.exec_id), memberName(s?.shadow_id)].filter(Boolean).join(" + "))}</td><td>${chip(a.r1_decision)}</td></tr>`; }).join("") || '<tr><td colspan="5" class="mute">No round 1 results yet.</td></tr>'}
      </tbody></table></div></div>`;
  $$("[data-rt]", view).forEach((b) => (b.onclick = () => { S.ui.rankTrack = b.dataset.rt; keepUI(); render(); }));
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
function vOutbox() {
  const box = S.ui.box;
  const counts = Object.fromEntries(["pending", "approved", "sent", "failed", "skipped"].map((s) => [s, S.outbox.filter((o) => o.status === s).length]));
  const list = S.outbox.filter((o) => o.status === box);
  const label = (k) => S.templates.find((t) => t.key === k)?.label || k;
  view.innerHTML = `<div class="bar"><div class="seg" role="group" aria-label="Status">${[["pending", "Needs approval"], ["approved", "Ready to send"], ["sent", "Sent"], ["failed", "Failed"], ["skipped", "Skipped"]].map(([k, l]) => `<button type="button" data-box="${k}" aria-pressed="${box === k}">${l} (${counts[k]})</button>`).join("")}</div></div>
    <p class="mute small">${box === "pending" ? "Decisions in the active cycle queue an email here (invites include the Google Calendar booking link). Check them, edit if needed, then approve. Sending needs the club Gmail set up (see the README); until then, use Skip." : box === "approved" ? "Approved emails go out when you click Send now, or automatically if the scheduled job is set up." : ""}</p>
    ${box === "pending" && list.length ? `<p class="row"><button class="btn s" type="button" id="selAll">Select all</button><button class="btn p s" type="button" id="approve">Approve selected</button><button class="btn s" type="button" id="skip">Skip selected</button></p>` : ""}
    ${box === "approved" && list.length ? `<p><button class="btn p" type="button" id="send">Send ${list.length} now</button></p>` : ""}
    ${list.map((o) => `<div class="mail"><div class="row">${box === "pending" ? `<input type="checkbox" data-pick="${esc(o.id)}" aria-label="Select">` : ""}
        <b>${esc(o.applicants.first_name + " " + o.applicants.last_name)}</b><span class="mute small">${esc(label(o.template_key))} · ${esc(o.to_email)}${o.sent_at ? " · sent " + esc(fmtWhen(o.sent_at)) : ""}</span>
        ${box === "failed" ? `<button class="btn s" type="button" data-retry="${esc(o.id)}">Retry</button>` : ""}${box === "skipped" ? `<button class="btn s" type="button" data-retry="${esc(o.id)}">Move to ready</button>` : ""}</div>
        ${o.error ? `<p class="small" style="color:var(--redink)">${esc(o.error)}</p>` : ""}
        <details><summary class="small">${esc(o.subject)}</summary>
        ${box === "pending" ? `<label class="small" style="margin-top:8px">Subject<input data-edit="${esc(o.id)}" data-f="subject" value="${esc(o.subject)}"></label><label class="small" style="margin-top:8px">Body<textarea data-edit="${esc(o.id)}" data-f="body" rows="8">${esc(o.body)}</textarea></label>` : `<pre>${esc(o.body)}</pre>`}
        </details></div>`).join("") || '<p class="mute">Nothing here.</p>'}`;
  $$("[data-box]", view).forEach((b) => (b.onclick = () => { S.ui.box = b.dataset.box; keepUI(); render(); }));
  const picked = () => $$("[data-pick]:checked", view).map((c) => c.dataset.pick);
  $("#selAll") && ($("#selAll").onclick = () => $$("[data-pick]", view).forEach((c) => (c.checked = true)));
  $("#approve") && ($("#approve").onclick = () => setOut(picked(), "approved"));
  $("#skip") && ($("#skip").onclick = () => setOut(picked(), "skipped"));
  $$("[data-retry]", view).forEach((b) => (b.onclick = () => setOut([b.dataset.retry], "approved")));
  $$("[data-edit]", view).forEach((el) => (el.onchange = () => q(sb.from("outbox").update({ [el.dataset.f]: el.value }).eq("id", el.dataset.edit))));
  $("#send") && ($("#send").onclick = sendNow);
}
async function setOut(ids, status) {
  if (!ids.length) { toast("Select at least one email"); return; }
  await q(sb.from("outbox").update({ status, error: null }).in("id", ids));
  await loadCycle();
}
async function sendNow() {
  const b = $("#send"); b.disabled = true; b.textContent = "Sending…";
  const { data, error } = await sb.functions.invoke("send-email", { body: {} });
  if (error) toast("Could not send: " + errText(error));
  else toast(`Sent ${data.sent}${data.failed ? `, ${data.failed} failed` : ""}${data.more ? ". Click again for the rest" : ""}`);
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

    <h2 class="sec">Google Calendar</h2>
    <p class="mute small">Candidates book on your Google Calendar booking pages. Bookings sync here every 10 minutes and become interviews.</p>
    <div class="grid">
      <label>Round 1 booking page link<input id="cU1" type="url" placeholder="https://calendar.app.google/…" value="${esc(c.r1_booking_url || "")}" ${dis}></label>
      <label>Round 2 booking page link<input id="cU2" type="url" placeholder="https://calendar.app.google/…" value="${esc(c.r2_booking_url || "")}" ${dis}></label>
      <label>Round 1 event titles contain<input id="cM1" value="${esc(c.r1_match)}" ${dis}></label>
      <label>Round 2 event titles contain<input id="cM2" value="${esc(c.r2_match)}" ${dis}></label>
    </div>
    <p class="mute small">Separate words with commas; whole words only. Events whose title matches neither are ignored, so personal events never come in. Round 2 is checked first.</p>
    ${ad ? '<p><button class="btn p" type="button" id="cSave">Save cycle</button></p>' : ""}
    <div class="panel"><h3>Sync status</h3>
      ${ls ? `<p class="small">Last sync ${esc(ago(ls.at))} from ${esc(ls.calendar || "")} into ${esc(ls.cycle || "")}: ${ls.matched} matched, ${ls.unmatched} need a match, ${ls.cancelled} cancelled, ${ls.skipped} other events ignored.</p>` : '<p class="small">Never synced yet.</p>'}
      ${ad ? `<p class="small">The Apps Script needs this sync secret (see <code>google/CalendarSync.gs</code> and the README). Treat it like a password.</p>
        <p class="row"><button class="btn s" type="button" id="showSec">${S.secret ? "Hide" : "Show"} sync secret</button>${S.secret ? `<code class="secret">${esc(S.secret)}</code><button class="btn s" type="button" id="cpSec">Copy</button><button class="btn s" type="button" id="rotSec">Make a new one</button>` : ""}</p>` : ""}
    </div>` : ""}
    ${ad ? `<div class="panel"><h3>Club name in emails</h3><div class="row"><input id="sClub" value="${esc(S.settings.club_name || "")}" style="flex:1 1 220px;width:auto"><button class="btn s" type="button" id="sSave">Save</button></div></div>` : ""}
   </div>
   <div>
    <h2 class="sec" style="margin-top:0">Roster</h2>
    <p class="mute small">People listed with an email can sign in. Admins can change settings and the roster. If someone's email here matches the calendar a booking came from, they're set as that interview's exec.</p>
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
      await q(sb.from("app_settings").upsert([{ key: "club_name", value: $("#sClub").value.trim() }]));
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
    <p class="mute small">One cycle per recruitment season. The <b>Active</b> cycle is the live one: calendar bookings and decision emails go there, and only one can be Active. Archived cycles stay here to look back at.</p>
    ${S.cycles.length ? `<table class="stack cycles"><thead><tr><th>Cycle</th><th>Status</th><th>Candidates</th><th></th></tr></thead><tbody>
    ${S.cycles.map((x) => `<tr class="${x.id === c?.id ? "cur" : ""}">
      <td><b>${esc(x.name)}</b>${x.id === c?.id ? ' <span class="mute small">· open now</span>' : ""}</td>
      <td>${ad ? `<select data-cst="${esc(x.id)}" aria-label="Status of ${esc(x.name)}">${Object.entries(ST_LABEL).map(([k, l]) => `<option value="${k}" ${x.status === k ? "selected" : ""}>${l}</option>`).join("")}</select>` : esc(ST_LABEL[x.status])}</td>
      <td class="n">${S.counts?.[x.id] || 0}</td>
      <td><span class="row">${x.id !== c?.id ? `<button class="btn s" type="button" data-copen="${esc(x.id)}">Open</button>` : ""}${ad ? `<button class="btn s" type="button" data-cdel="${esc(x.id)}">Delete</button>` : ""}</span></td></tr>`).join("")}
    </tbody></table>` : '<p class="mute">No cycles yet.</p>'}
    <div id="cDelBox"></div>
    ${ad ? `<div class="row" style="margin-top:14px"><input id="ncName" placeholder="New cycle name, e.g. Spring 2027" aria-label="New cycle name" style="flex:1 1 220px;width:auto">
      <label class="row small" style="font-weight:400"><input type="checkbox" id="ncActive" checked> Make it the Active cycle</label>
      <button class="btn p" type="button" id="ncGo">Create cycle</button></div>
      <p class="mute small">Teams, weights, calendar settings and your CSV column choices are copied from ${c ? esc(c.name) : "the cycle you're viewing"}.</p>` : ""}`;
}
async function setCycleStatus(id, st) {
  if (st === "active") {
    const other = S.cycles.find((x) => x.status === "active" && x.id !== id);
    if (other) await q(sb.from("cycles").update({ status: "archived" }).eq("id", other.id));
  }
  await q(sb.from("cycles").update({ status: st }).eq("id", id));
}
function bindCycles(ad) {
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
function ivBlock(a, round) {
  const s = slotFor(a.id, round);
  if (!s) {
    const link = S.cur[round === "R1" ? "r1_booking_url" : "r2_booking_url"];
    return `<p class="mute small">Not booked yet. Their interview appears here once they book on Google Calendar${link ? ` (<a href="${esc(link)}" target="_blank" rel="noopener">booking page</a>)` : ""}.</p>
      <details class="small"><summary>Add the interview by hand</summary><div class="grid"><label>Date and time<input type="datetime-local" data-hw="${round}"></label><label>Room<input data-hr="${round}"></label></div>
      <p><button class="btn s" type="button" data-hadd="${round}">Add ${round} interview</button></p></details>`;
  }
  const ev = eventFor(s.id);
  return `<div class="iv"><p style="margin:0 0 8px"><b>${s.starts_at ? esc(fmtWhen(s.starts_at)) : "No time recorded"}</b> ${s.room ? "· " + esc(s.room) : ""} <span class="mute small">${ev ? "· booked on Google Calendar" : ""}</span></p>
    <div class="grid"><label>Exec<select data-iv="${esc(s.id)}" data-f="exec_id">${memberOpts(s.exec_id)}</select></label>
    <label>Shadow<select data-iv="${esc(s.id)}" data-f="shadow_id">${memberOpts(s.shadow_id)}</select></label>
    <label>Rating /10<input type="number" min="0" max="10" step="0.25" inputmode="decimal" data-iv="${esc(s.id)}" data-f="rating" value="${esc(s.rating ?? "")}"></label></div>
    <label style="margin-top:10px">Comments<textarea data-iv="${esc(s.id)}" data-f="comments">${esc(s.comments || "")}</textarea></label>
    <label style="margin-top:10px">Advocates<input data-iv="${esc(s.id)}" data-f="advocates" value="${esc(s.advocates || "")}"></label>
    ${!ev ? `<label style="margin-top:10px">Room<input data-iv="${esc(s.id)}" data-f="room" value="${esc(s.room || "")}"></label>` : `<p class="mute small">To move or cancel it, change the event in Google Calendar; this updates on the next sync.</p>`}</div>`;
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
  dlg.innerHTML = `<div class="dh"><button class="x" type="button" aria-label="Close">×</button><h2>${esc(label(a))}</h2>
    <div class="mute small">${esc((blind ? [a.track, "Blind screening", a.major] : [a.track, a.stage, a.year, a.major, a.grad && "Grad " + a.grad]).filter(Boolean).join(" · "))}</div>
    <div class="steps">${[0, 1, 2, 3, 4].map((i) => `<i class="${i <= r ? (cut && i === r ? "cut" : "on") : ""}"></i>`).join("")}</div></div>
  <div class="db">
    ${blind ? `<div class="panel"><h3>Blind screening</h3><p class="small">Name, email, year, graduation date and resume stay hidden until this applicant is advanced or cut. Judge the application on its answers.</p>
      ${isAdmin() ? '<p><button class="btn s" type="button" id="reveal">Show names (admins, this session only)</button></p>' : ""}</div>` : `<div class="panel"><h3>Profile</h3><div class="grid">
      <label>First name<input data-a="first_name" value="${esc(a.first_name)}"></label><label>Last name<input data-a="last_name" value="${esc(a.last_name)}"></label>
      <label>NC State email<input data-a="email" type="email" value="${esc(a.email)}"></label>
      <label>Other email<input data-a="personal_email" type="email" value="${esc(a.personal_email || "")}"></label>
      <label>Track<select data-a="track">${["Consultant", "DCP"].map((t) => `<option ${t === a.track ? "selected" : ""}>${t}</option>`).join("")}</select></label>
      <label>Year<input data-a="year" value="${esc(a.year || "")}"></label><label>Major<input data-a="major" value="${esc(a.major || "")}"></label>
      <label>Minor<input data-a="minor" value="${esc(a.minor || "")}"></label><label>Graduation<input data-a="grad" value="${esc(a.grad || "")}"></label></div>
      <p class="small">${a.resume_url && /^https:\/\//.test(a.resume_url) ? `<a href="${esc(a.resume_url)}" target="_blank" rel="noopener">Open resume</a> · ` : ""}Applied ${esc(fmtWhen(a.submitted_at || a.created_at))}</p></div>`}

    <div class="panel"><h3>Application</h3>
      ${(blind ? blindAnswers(a.answers) : a.answers || []).map((x) => `<details class="qa" open><summary>${esc(x.q)}</summary><p>${esc(x.a)}</p></details>`).join("") || '<p class="mute">No answers stored.</p>'}
      <div class="screen ${mineAssigned ? "mine" : ""}"><h3 style="font-size:18px;margin:0 0 4px">${mineAssigned ? "Your screening vote" : "Your vote"}</h3>
        ${mineAssigned ? `<p class="mute small" style="margin:0 0 10px">You're one of this applicant's ${assignedTo(id).length} assigned reviewers.${qi >= 0 ? ` ${queue.filter((x) => !myVote(x.id)).length} left in your queue.` : ""}</p>` : ""}
        <div class="vbtns" role="group" aria-label="Your vote">${Object.entries(VOTE).map(([v, [l, c]]) => `<button type="button" class="vbtn ${c}" data-vote="${v}" aria-pressed="${mine?.vote === v}">${l}</button>`).join("")}</div>
        <label style="margin-top:10px">Comment (optional)<textarea id="rvCom" rows="3">${esc(mine?.comment || "")}</textarea></label>
        <p class="row"><button class="btn p" type="button" id="rvSave">${mine?.vote ? "Update vote" : "Save vote"}</button>${qi >= 0 ? `<button class="btn" type="button" id="rvNext">Save and next →</button>` : ""}<span id="rvMsg" class="small mute" role="status"></span></p></div>
      <h3 style="font-size:18px;margin-top:18px">Reviews</h3>
      ${hideOthers ? '<p class="mute small">Other reviewers\' votes show after you vote, so they don\'t sway yours.</p>'
        : revs.filter((x) => x.vote || x.comment).map((x) => `<div class="note"><b>${esc(memberName(x.member_id))}</b> ${voteDot(x.vote)}<p>${esc(x.comment || "")}</p></div>`).join("") || '<p class="mute small">No reviews yet.</p>'}
      ${isAdmin() ? decBtns("app_decision", [["Yes", "Invite to round 1"], ["No", "Cut", 1]], a.app_decision)
        : `<p class="mute small" style="margin-top:12px">${a.app_decision ? `Decision: <b>${a.app_decision === "Yes" ? "Invited to round 1" : "Cut"}</b>` : "Exec goes over all the votes together. An admin then invites or cuts."}</p>`}</div>

    ${r >= 1 || a.r1_decision || slotFor(id, "R1") ? `<div class="panel"><h3>Round 1 · behavioral ${s.r1_rating != null ? `<span class="mute small">rating ${fmtNum(s.r1_rating)}</span>` : ""}</h3>${ivBlock(a, "R1")}
      ${decBtns("r1_decision", [["Yes", "Advance to case"], ["No", "Cut", 1]], a.r1_decision)}</div>` : ""}
    ${r >= 2 || a.r2_decision || slotFor(id, "R2") ? `<div class="panel"><h3>Round 2 · case ${s.final_score != null ? `<span class="mute small">final score ${fmtNum(s.final_score)}</span>` : ""}</h3>${ivBlock(a, "R2")}
      ${decBtns("r2_decision", [["Yes", "Extend offer"], ["Waitlist", "Waitlist"], ["No", "Cut", 1]], a.r2_decision)}</div>` : ""}
    ${r >= 3 || a.final_decision ? `<div class="panel"><h3>Final</h3>
      <label>Team<select data-a="team"><option value="">Unassigned</option>${[...new Set([...(S.cur.teams || []), a.team].filter(Boolean))].map((t) => `<option ${t === a.team ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>
      ${decBtns("final_decision", [["Accepted", "Accepted"], ["Waitlist", "Waitlist"], ["No reply", "No reply"], ["Declined", "Declined", 1]], a.final_decision)}</div>` : ""}

    <div class="panel"><h3>Notes</h3><textarea data-a="notes">${esc(a.notes || "")}</textarea>
      ${isAdmin() ? `<p><button class="btn s" type="button" id="del">Delete applicant</button> <span id="delQ"></span></p>` : ""}</div>
  </div>`;
  dlg.querySelector(".x").onclick = () => dlg.close();
  $$("[data-a]", dlg).forEach((el) => (el.onchange = () => {
    let v = el.value.trim();
    if (["email", "personal_email"].includes(el.dataset.a)) v = v.toLowerCase();
    updApp(id, { [el.dataset.a]: v || (["first_name", "email", "track"].includes(el.dataset.a) ? a[el.dataset.a] : null) });
  }));
  $$("[data-dec]", dlg).forEach((b) => (b.onclick = async () => {
    await updApp(id, { [b.dataset.dec]: b.dataset.v || null });
    const n = S.outbox.filter((o) => o.applicant_id === id && o.status === "pending").length;
    if (n && b.dataset.v) toast("Decision saved. An email is waiting for approval in Outbox.");
  }));
  $$("[data-iv]", dlg).forEach((el) => (el.onchange = () => updSlot(el.dataset.iv, { [el.dataset.f]: el.dataset.f === "rating" ? num(el.value) : el.value.trim() || null })));
  $$("[data-hadd]", dlg).forEach((b) => (b.onclick = () => { const R = b.dataset.hadd; addByHand(id, R, $(`[data-hw="${R}"]`, dlg).value, $(`[data-hr="${R}"]`, dlg).value, R === "R1" ? 25 : 35); }));
  let pick = mine?.vote || null;
  $$("[data-vote]", dlg).forEach((b) => (b.onclick = () => { pick = b.dataset.vote; $$("[data-vote]", dlg).forEach((x) => x.setAttribute("aria-pressed", x === b)); }));
  const saveVote = async () => {
    if (!pick) { $("#rvMsg").textContent = "Pick Green, Yellow or Red first."; return false; }
    const row = { applicant_id: id, member_id: S.me.id, vote: pick, comment: $("#rvCom").value.trim() || null };
    await q(sb.from("reviews").upsert(row, { onConflict: "applicant_id,member_id" }));
    return true;
  };
  $("#rvSave").onclick = async () => { if (await saveVote()) { await loadCycle(); toast("Vote saved"); } };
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

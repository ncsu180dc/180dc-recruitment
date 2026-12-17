// Google Form CSV -> applicant rows. No DOM here, so it can be tested on its own.

export const FIELDS = [
  ["skip", "Don't import"],
  ["answer", "Application answer"],
  ["first_name", "First name"],
  ["last_name", "Last name"],
  ["full_name", "Full name"],
  ["email", "NC State email"],
  ["personal_email", "Other email"],
  ["track", "Track (Consultant or DCP)"],
  ["year", "Year"],
  ["major", "Major"],
  ["minor", "Minor / concentration"],
  ["grad", "Graduation"],
  ["resume_url", "Resume link"],
  ["submitted_at", "Timestamp"],
];
const ONE_ONLY = new Set(["first_name", "last_name", "full_name", "email", "personal_email", "track", "year", "major", "minor", "grad", "resume_url", "submitted_at"]);

// RFC 4180 CSV: quoted fields, doubled quotes, newlines inside quotes, CRLF, BOM.
export function parseCSV(text) {
  text = String(text || "").replace(/^﻿/, "");
  const rows = [];
  let row = [], f = "", i = 0, q = false;
  while (i < text.length) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { f += '"'; i += 2; continue; }
        q = false; i++; continue;
      }
      f += c; i++; continue;
    }
    if (c === '"' && f === "") { q = true; i++; continue; }
    if (c === ",") { row.push(f); f = ""; i++; continue; }
    if (c === "\r") { i++; continue; }
    if (c === "\n") { row.push(f); rows.push(row); row = []; f = ""; i++; continue; }
    f += c; i++;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  const nonEmpty = rows.filter((r) => r.some((x) => x.trim() !== ""));
  if (!nonEmpty.length) return { headers: [], rows: [] };
  const headers = nonEmpty[0].map((h) => h.replace(/\s+/g, " ").trim());
  const body = nonEmpty.slice(1).map((r) => headers.map((_, k) => (r[k] ?? "").trim()));
  return { headers, rows: body };
}

const isEmail = (v) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v);
const isNcsu = (v) => /@ncsu\.edu$/i.test(v);
const isUrl = (v) => /^https?:\/\//i.test(v);
const share = (vals, test) => { const f = vals.filter(Boolean); return f.length ? f.filter(test).length / f.length : 0; };

// Best guess for what a column is, from its header and a sample of its values.
export function guessField(header, values) {
  const x = header.toLowerCase().replace(/\s+/g, " ").trim();
  if (!x || /^column \d+$/.test(x)) return "skip";
  if (x === "timestamp" || x === "submitted at") return "submitted_at";
  if (/(nc ?state|ncsu|unity).*(email|address)/.test(x)) return "email";
  if (/e-?mail/.test(x)) return share(values, isNcsu) > 0.5 ? "email" : "personal_email";
  if (/first (and|&) la?st|^full name$|^name$|^your name$|^(first and last )?name$/.test(x)) return "full_name";
  if (/first name|^first$|preferred name/.test(x)) return "first_name";
  if (/last name|^last$|surname|family name/.test(x)) return "last_name";
  if (/\btrack\b|which (role|position|program)|applying (for|to)|position/.test(x)) return "track";
  if (/graduat/.test(x)) return "grad";
  if (/what year|^year\b|class standing|academic (year|standing)|^class$/.test(x)) return "year";
  if (/^minor|minor (and|or|\/)|concentration/.test(x)) return "minor";
  if (/^(intended |primary )?major/.test(x)) return "major";
  if (/resume|\bcv\b/.test(x)) return share(values, isUrl) > 0.5 ? "resume_url" : "answer";
  // columns exec adds in the responses sheet (votes, comments, decisions), not form questions
  if (/^(exec|shadow|reviewer)\s*\d*\s*(vote|votes|comments?|commentary|notes?)$|^final (say|decision)|^decision$|^notes?$|^comments?$|^(vote|status)$/.test(x)) return "skip";
  return "answer";
}

// Guess every column, then fix clashes: one column per field, and the NC State column wins "email".
export function guessMap(headers, rows, remembered = {}) {
  // A remembered choice wins, except "answer": that's the default, so a fresh guess (e.g. "skip") beats it.
  const map = headers.map((h, k) => {
    const g = guessField(h, rows.slice(0, 50).map((r) => r[k]));
    return remembered[h] && remembered[h] !== "answer" ? remembered[h] : g;
  });
  // A column titled "NC State email" (or ncsu / Unity ID email) is always the email, even if an older import picked another column.
  const nc = headers.findIndex((h) => /(nc ?state|ncsu|unity).*(email|address)/i.test(h));
  if (nc >= 0 && map[nc] !== "email") { map.forEach((f, k) => { if (f === "email") map[k] = "personal_email"; }); map[nc] = "email"; }
  const emailCols = map.map((f, k) => (f === "email" ? k : -1)).filter((k) => k >= 0);
  if (emailCols.length > 1) {
    const byHeader = emailCols.find((k) => /(nc ?state|ncsu|unity)/i.test(headers[k]));
    const keep = byHeader ?? emailCols[0];
    emailCols.forEach((k) => { if (k !== keep && (byHeader != null || !remembered[headers[k]])) map[k] = "personal_email"; });
  }
  if (!map.includes("email")) { const k = map.indexOf("personal_email"); if (k >= 0) map[k] = "email"; }
  const seen = new Set();
  // A second email or name column is identity, not an answer: never let it show up during blind screening.
  const IDENT = new Set(["first_name", "last_name", "full_name", "email", "personal_email", "year", "grad", "resume_url"]);
  map.forEach((f, k) => { if (ONE_ONLY.has(f)) { if (seen.has(f)) map[k] = IDENT.has(f) ? "skip" : "answer"; else seen.add(f); } });
  return map;
}

export function parseTrack(v) {
  if (/dcp|developing|develop/i.test(v || "")) return "DCP";
  if (/consult/i.test(v || "")) return "Consultant";
  return null;
}

// Google exports "8/18/2026 14:45:18" in the form owner's time zone; read it as local time.
export function parseStamp(v) {
  if (!v) return null;
  let m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) return new Date(+m[3], +m[1] - 1, +m[2], +m[4], +m[5], +(m[6] || 0)).toISOString();
  m = v.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)).toISOString();
  const d = new Date(v);
  return isNaN(d) ? null : d.toISOString();
}

const cap = (s) => s.replace(/\s+/g, " ").trim();

// Turn CSV rows into applicant objects for import_applicants().
// trackMode: "column" (read the mapped Track column) or "Consultant" / "DCP" for the whole file.
export function buildRows(headers, rows, map, trackMode) {
  const out = [], problems = [];
  let unclearTrack = 0;
  for (const r of rows) {
    const o = { answers: [] };
    const emails = [];
    map.forEach((f, k) => {
      const v = r[k] ?? "";
      if (f === "skip" || v === "") return;
      if (f === "answer") { o.answers.push({ q: headers[k], a: v }); return; }
      if (f === "email" || f === "personal_email") { if (isEmail(v)) emails.push([f, v.toLowerCase()]); return; }
      o[f] = v;
    });
    // NC State email is the key. Fall back to any @ncsu.edu address, then any address.
    const nc = emails.find(([f, v]) => f === "email" && isNcsu(v)) || emails.find(([, v]) => isNcsu(v)) || emails.find(([f]) => f === "email") || emails[0];
    o.email = nc ? nc[1] : "";
    const other = emails.find(([, v]) => v !== o.email);
    o.personal_email = other ? other[1] : null;
    if (o.full_name && !o.first_name) {
      const w = cap(o.full_name).split(" ");
      o.first_name = w[0];
      if (!o.last_name) o.last_name = w.slice(1).join(" ");
    }
    delete o.full_name;
    o.first_name = cap(o.first_name || "");
    o.last_name = cap(o.last_name || "");
    if (trackMode === "column") {
      const t = parseTrack(o.track);
      if (!t) unclearTrack++;
      o.track = t || "Consultant";
    } else o.track = trackMode;
    o.submitted_at = parseStamp(o.submitted_at);
    if (o.resume_url && !isUrl(o.resume_url)) { o.answers.push({ q: "Resume", a: o.resume_url }); o.resume_url = null; }
    if (!o.email) { problems.push(`${o.first_name || "(no name)"} ${o.last_name}`.trim() + ": no email"); continue; }
    if (!o.first_name) { problems.push(`${o.email}: no name`); continue; }
    out.push(o);
  }
  // Someone who submitted twice: keep their latest response.
  const byEmail = new Map();
  let dupes = 0;
  for (const o of out) {
    const prev = byEmail.get(o.email);
    if (prev) dupes++;
    if (!prev || (o.submitted_at || "") >= (prev.submitted_at || "")) byEmail.set(o.email, o);
  }
  return { rows: [...byEmail.values()], problems, dupes, unclearTrack };
}

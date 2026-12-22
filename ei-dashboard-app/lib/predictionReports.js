// Weekly (Wednesday) Trainer + Sales reports: "PA Algo today and 30-day Worry Index prediction".
// Same content as the 5 Nov 2026 versions (Trainers v4 — resigned excluded, Sales v3), rebuilt from live data, with:
//   - the "PA/PIP status today" column removed: people whose PA/PIP is RUNNING today (inside its issued..review-by window)
//     are highlighted instead (yellow = PA, orange = PIP);
//   - the "Level (suggested)" cell says why a person is High concern / Watch (the points that put them there).
// "Suggested" Worry Index = the dashboard's signals re-weighted by the 27 Oct back-test (rules written out in the report text).
import ExcelJS from 'exceljs';
import { getEmployees } from './queries.js';
import { getDb } from './db.js';
import { savePredictions } from './wiPredictionStore.js';
import { computeSignalReport, SIGNAL_DEFS, lowActivityDays } from './data.js';
import { PAST_ML } from './pastMl.js';
import { displayDateToIso } from './analysis.js';
import { parseDoj, quarterOf } from './performanceSummary.js';
import { quarterTrueNr } from './quarterTrueNr.js';
import { TRAINER_SALARY_TIERS } from './paAlgo.js';

const DAY = 86400000;
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MON_TITLE = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const ML = new Set(PAST_ML.cases.map((c) => c.id));
// Left out of every prediction report whatever their score (HR instruction).
const ALWAYS_EXCLUDED = new Set([
  'EMP3577', // Amit Mishra (Trainer) - HR instruction, 2026-12-07
]);
const r1 = (n) => Math.round(n * 10) / 10;

// ---------- small helpers ----------
const keyIdx = (k) => { const m = /^([A-Za-z]{3})[a-z]*[-\s](\d{4})$/.exec(String(k || '').trim()); if (!m) return null; const mi = MON.indexOf(m[1].toLowerCase()); return mi < 0 ? null : +m[2] * 12 + mi; };
const dateIdx = (d) => d.getFullYear() * 12 + d.getMonth();
function parseDate(v) {
  if (!v) return null;
  const s = String(v).trim();
  const dm = /^(\d{1,2})-([A-Za-z]{3})[a-z]*-(\d{4})/.exec(s);
  const d = dm ? new Date(+dm[3], MON.indexOf(dm[2].toLowerCase()), +dm[1], 12) : new Date(s);
  return Number.isNaN(d.getTime()) ? null : d;
}
const istDateString = (d) => new Date(d.getTime() + 5.5 * 3600000).toISOString().slice(0, 10);
const longDate = (d) => { const [y, m, dd] = istDateString(d).split('-'); return `${Number(dd)} ${MON_TITLE[Number(m) - 1]} ${y}`; };
const shortDate = (d) => { const [, m, dd] = istDateString(d).split('-'); return `${Number(dd)} ${MON_TITLE[Number(m) - 1]}`; };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// A PA/PIP counts as "on" only while today sits inside its own issued..review-by window (Koenig leaves lapsed cases flagged).
function runningPaPip(e, todayIso) {
  const want = e.status === 'PIP Issued' ? 'PIP' : e.status === 'PA Issued' ? 'PA' : null;
  if (!want) return null;
  return (e.pipHistory || []).some((p) => {
    if (p.type !== want) return false;
    const from = displayDateToIso(p.issuedOn), to = displayDateToIso(p.reviewBy);
    return !!from && !!to && from <= todayIso && todayIso <= to;
  }) ? (want === 'PIP' ? 'PIP Issued' : 'PA Issued') : null;
}

// The current PA/PIP case behind e.status (the open one, else the latest of that type), with its from / to dates as Koenig lists them.
function currentPaPip(e) {
  const want = e.status === 'PIP Issued' ? 'PIP' : e.status === 'PA Issued' ? 'PA' : null;
  if (!want) return null;
  const recs = (e.pipHistory || []).filter((p) => p.type === want)
    .sort((a, b) => (b.isActive ? 1 : 0) - (a.isActive ? 1 : 0) || String(displayDateToIso(b.issuedOn)).localeCompare(String(displayDateToIso(a.issuedOn))));
  const r = recs[0];
  if (!r) return { type: want, from: '', to: '' };
  // Only a PA/PIP whose window touches the current month is shown; one from an earlier month (Feb, Nov, ...) gets no dates.
  const month = istDateString(new Date()).slice(0, 7);
  const from = displayDateToIso(r.issuedOn), to = displayDateToIso(r.reviewBy);
  if (from && to && (from.slice(0, 7) > month || to.slice(0, 7) < month)) return null;
  return { type: want, from: r.issuedOn || '', to: r.reviewBy || '' };
}
const paPipCols = (e) => { const r = currentPaPip(e); return r ? [r.type, r.from || '—', r.to || '—'] : ['', '', '']; };
// Country for anyone based outside India (blank for India or when unknown), shown under the name and in its own Excel column.
const overseasCountry = (e) => { const c = String(e.country || '').trim(); return c && !/^india$/i.test(c) ? c : ''; };
// Name cell for the email tables: the name with the country (outside India only) and PA/PIP window under it.
const nameCell = (e, extra = '') => {
  const r = currentPaPip(e);
  const ctry = overseasCountry(e);
  const ctryLine = ctry ? `<div style="font-size:11px;color:#1F3864;margin-top:2px">${esc(ctry)}</div>` : '';
  const line = r ? `<div style="font-size:11px;color:#7F3F00;margin-top:2px">${esc(r.type)}: ${esc(r.from || '—')} → ${esc(r.to || '—')}</div>` : '';
  return cell(`${esc(e.name)}${ctryLine}${line}`, extra);
};

const LEVELS = {
  Sales: { high: -9, watch: -6 },   // High concern ≤ −9, Watch ≤ −6, else OK
  Trainer: { high: -9, watch: -4 }, // High concern ≤ −9, Watch ≤ −4, else OK
};
const levelOf = (team, wi) => (wi <= LEVELS[team].high ? 'High concern' : wi <= LEVELS[team].watch ? 'Watch' : 'OK');
const LEVEL_FILL = { 'High concern': 'F8CBAD', Watch: 'FFF2CC', OK: 'E2EFDA' };
const STATUS_FILL = { 'PA Issued': 'FFD966', 'PIP Issued': 'F4B183' };

const DISPLAY = {
  'Manager feedback below average (last feedback)': 'Manager feedback below average',
  'Weekly progress email not received': 'Weekly email not received',
  'Weekly response quality (AI rating)': 'Weekly response quality',
  'Low RMS activity (under 5 clicks a day)': 'Low RMS activity',
  'No emails sent (low email activity)': 'Low email activity',
  'Zero assignments since joining, including future': 'Zero assignments since joining',
};
// A stable column name for a parameter whose label carries live data ("Utilization 36% (3-mo avg)", "4 confirmed SCs in the last 30 days", ...).
const paramKey = (n) => (/^Utilization/.test(n) ? 'Utilization (3-month average)'
  : /^(No )?SC utilization/.test(n) ? 'SC utilization (last month)'
  : /SCs? in the last 30 days|^Zero SCs/.test(n) ? 'SCs in the last 30 days'
  : /^Skills marked/.test(n) ? 'Skills marked vs weeks since joining (first 2 months)'
  : /^True NR last 60 days/.test(n) ? 'True NR (last 60 days)'
  : n);
const fmtPts = (p) => (p > 0 ? `+${r1(p)}` : p < 0 ? `-${r1(-p)}` : '0');
const wiBr = (sc) => (!sc || sc.noScore ? '' : `(${fmtPts(sc.wi)})`); // scores are always shown in brackets with their sign

// A copy of the employee as it stood on date T (dated lists cut at T, tenure shifted back) — used for the "30 days before" score.
function asOf(e, T) {
  const cut = (list, field) => (list || []).filter((r) => { const d = parseDate(r[field]); return d && d <= T; });
  const lastIdx = dateIdx(T) - 1;
  const months = (det) => (det || []).filter((d) => { const i = keyIdx(d.month); return i != null && i <= lastIdx; });
  return {
    ...e,
    tenure: Math.max(0, (e.tenure ?? 0) - Math.round((Date.now() - T.getTime()) / DAY)),
    nrMonthlyDetails: months(e.nrMonthlyDetails), trueNrDetails: months(e.trueNrDetails), utilMonthlyDetails: months(e.utilMonthlyDetails),
    scDetails: cut(e.scDetails, 'createdOn'), negFeedbackDetails: cut(e.negFeedbackDetails, 'feedbackDate'),
    rcMainAssignmentsDetails: cut(e.rcMainAssignmentsDetails, 'startDate'), mgrFeedbackDetails: cut(e.mgrFeedbackDetails, 'date'),
    skillsDetails: cut(e.skillsDetails, 'skillAvailableDate'), inHouseSkillsDetails: cut(e.inHouseSkillsDetails, 'markDate'),
    shoddyNegDetails: cut(e.shoddyNegDetails, 'reportedDate'), shoddyPosDetails: cut(e.shoddyPosDetails, 'reportedDate'),
    weeks: (e.weeks || []).filter((w) => !w.week || w.week <= isoWeekKey(T)),
  };
}
function isoWeekKey(d) {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear(); const w = Math.ceil(((t - Date.UTC(y, 0, 1)) / DAY + 1) / 7);
  return `${y}-W${String(w).padStart(2, '0')}`;
}

// Tenure as "4 months 15 days"; once a year is complete, "1 year 4 months".
function tenureText(e, now) {
  const doj = parseDoj(e.doj);
  if (!doj) return '';
  const [ay, am, ad] = doj.split('-').map(Number);
  const [by, bm, bd] = istDateString(now).split('-').map(Number);
  let y = by - ay, m = bm - am, d = bd - ad;
  if (d < 0) { m--; d += new Date(by, bm - 1, 0).getDate(); }
  if (m < 0) { y--; m += 12; }
  const pl = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  if (y >= 1) return m ? `${pl(y, 'year')} ${pl(m, 'month')}` : pl(y, 'year');
  const parts = [];
  if (m) parts.push(pl(m, 'month'));
  if (d || !m) parts.push(pl(d, 'day'));
  return parts.join(' ');
}
const tenureMonths = (e, now) => { const doj = parseDoj(e.doj); return doj ? (now - new Date(doj + 'T12:00:00')) / DAY / 30.4 : 99; };
const dmy = (d) => `${d.getDate()} ${MON_TITLE[d.getMonth()]}`;
// The inputs behind a dashboard signal's points, so each reason can be checked against the source.
function sigData(e, s, since) {
  if (/^Weekly response quality/.test(s.label)) {
    const k = isoWeekKey(since);
    const r = (e.weeks || []).filter((w) => Number.isFinite(w.aiRating) && (w.week || '') >= k).map((w) => `${String(w.week).slice(-3)} ★${w.aiRating}`);
    return r.length ? `weekly check-in AI ratings (★5 +2, ★4 +1, ★3 0, ★2 −1, ★1 −2): ${r.join(', ')}` : '';
  }
  if (s.label === 'Weekly progress email not received') return `${s.count} weekly check-in(s) not received`;
  if (/^Low RMS activity/.test(s.label)) return `days with under 5 RMS clicks: ${s.detail || 'no data'}`;
  if (/^No emails sent/.test(s.label)) return `working days with no email sent: ${s.detail || 'no data'}`;
  const parts = [];
  if (s.count != null) parts.push(`${s.count} × ${r1(s.pts / s.count)}`);
  if (s.detail) parts.push(s.detail);
  return parts.join('; ');
}

// ---------- scoring: the dashboard's signals, re-weighted ----------
// Returns { noScore, wi, parts:[{label, pts}], extras }. `T` is the date the score is "as of"; `isToday` switches on the NR outlook
// (booked revenue ahead is only known for today).
// True NR the API already returns for the 2 months after T's month (forward-booked revenue net of cost); a missing month counts 0.
function upcomingTrueNr(e, T) {
  const i = dateIdx(T);
  return [i + 1, i + 2].reduce((sum, idx) => {
    const m = (e.trueNrFutureDetails || []).find((d) => keyIdx(d.month) === idx && Number.isFinite(Number(d.trueNr)));
    return sum + (m ? Number(m.trueNr) : 0);
  }, 0);
}
// Target achievement (Koenig True NR vs the quarter's CSM target, one definition: lib/quarterTrueNr.js).
// Target achievement: 70% or more of the running quarter's CSM target reached (Koenig True NR, one definition: lib/quarterTrueNr.js;
// cumulative True NR of the quarter as it stands now, API months incl. forward-booked; a past peak does not count) -> the person is OK, whatever the other signals say:
// they delivered what the score is meant to protect.
function targetStatus(e, T) {
  const cur = quarterOf(istDateString(T));
  const tc = (e.quarterTargets || []).find((t) => t.name === cur.name && t.year === cur.year && t.type !== 'ASM' && t.amount > 0);
  if (!tc) return null;
  const c = quarterTrueNr(e, cur);
  if (!c.monthsAvailable) return null;
  let run = 0, peak = -Infinity;
  for (const m of c.months) if (m.trueNr != null) { run += m.trueNr; peak = Math.max(peak, run); }
  const peakPct = Math.round((peak / tc.amount) * 100), nowPct = Math.round((run / tc.amount) * 100);
  const L = (v) => `₹${r1(v / 1e5)} L`;
  return { q: cur.name, peakPct, nowPct, text: `Target ${cur.name}: ${nowPct}% (True NR ${L(run)} of ${L(tc.amount)} target${peakPct > nowPct ? `; peaked at ${peakPct}%` : ''})` };
}
function strongAchiever(e, T) {
  const ts = targetStatus(e, T);
  return ts && ts.nowPct >= 70 ? { curPct: ts.nowPct, note: `Target ${ts.q}: ${ts.nowPct}% achieved now (70%+) → OK whatever the other signals say` } : null;
}
// True NR of the last 60 days, built from the monthly figures: a past month counts for the share of its days that fall inside the window,
// the current month (month-to-date) counts in full. avgL = ₹ lakh per month over the days covered.
function trueNrLast60(e, T, from) {
  const items = [];
  let total = 0;
  for (const d of e.trueNrDetails || []) {
    const i = keyIdx(d.month), v = Number(d.trueNr);
    if (i == null || !Number.isFinite(v) || i > dateIdx(T)) continue;
    const y = Math.floor(i / 12), m = i % 12;
    const mStart = new Date(y, m, 1), mEnd = new Date(y, m + 1, 1);
    const lo = Math.max(mStart.getTime(), from.getTime()), hi = Math.min(mEnd.getTime(), T.getTime());
    if (hi <= lo) continue;
    const frac = i === dateIdx(T) ? 1 : (hi - lo) / (mEnd - mStart);
    total += v * frac;
    items.push({ i, v, frac });
  }
  const days = Math.max(1, (T.getTime() - from.getTime()) / DAY);
  return { items, total, days, avgL: items.length ? total / (days / 30.4) / 1e5 : null };
}
// Overseas people on Watch or High concern: what other Sales people from the SAME country had booked (True NR, the same figure the score uses) after the
// same number of months since joining (joining month + the completed months after it), so a low figure can be read against how that country's ramp-up
// really looks. Only for people still in their first year: for anyone longer in the job a "first months" comparison says nothing.
// The comparison covers the months the API already has True NR for (it can lag the latest month); peers are judged on exactly the same months.
// The people used as same-country peers (confirmed by HR 2026-12-03): only these overseas-market salespeople, by country. Anyone else in a country
// (e.g. an India-based rep covering it) is not a peer. First names are matched against the start of the employee's name.
const PEER_POOL = {
  Canada: ['Faraz'], Australia: ['Chris', 'Mudit', 'Chandni'], 'New Zealand': ['Danish'], Malaysia: ['Vinay'],
  'United States': ['Janet'], 'United Kingdom': ['Shkelzen', 'Ashna'],
};
const inPeerPool = (q) => (PEER_POOL[q.country] || []).some((f) => String(q.name || '').toLowerCase().startsWith(f.toLowerCase() + ' '));
function peerNrNote(e, all, now) {
  const doj = parseDoj(e.doj);
  if (!doj || !e.country || e.country === 'India') return null;
  const jIdx = dateIdx(new Date(doj + 'T12:00:00')), last = dateIdx(now) - 1;
  const n = last - jIdx + 1;
  if (n < 1) return null;
  if (n > 12) return `Joined ${n} months ago — the first-months comparison with same-country peers applies to the first year only.`;
  const tnr = (q, i) => { const d = (q.trueNrDetails || []).find((x) => keyIdx(x.month) === i && x.trueNr != null && Number.isFinite(Number(x.trueNr))); return d ? Number(d.trueNr) : null; };
  // months (from joining) this person has True NR for, without a gap
  const covered = (q, j, upTo) => { let m = 0; while (j + m <= upTo && tnr(q, j + m) != null) m++; return m; };
  const m = covered(e, jIdx, last);
  const L = (v) => `₹${r1(v / 1e5)} L`;
  if (m < 1) return `Same-months comparison not possible — no True NR from the API yet for ${e.name.split(' ')[0]}'s joining month onwards.`;
  const sumFirst = (q, j) => { let t = 0; for (let k = 0; k < m; k++) t += tnr(q, j + k); return t; };
  const peers = [];
  for (const q of all) {
    if (q.id === e.id || q.team !== 'Sales' || q.country !== e.country || isAsm(q) || !inPeerPool(q)) continue;
    const qd = parseDoj(q.doj);
    if (!qd) continue;
    const j = dateIdx(new Date(qd + 'T12:00:00'));
    const base = { name: q.name, join: `${MON_TITLE[j % 12]} ${String(Math.floor(j / 12)).slice(-2)}`, gone: q.active === false || !!q.resignedOn };
    if (j + m - 1 > last) { peers.push({ ...base, total: null, why: 'joined too recently' }); continue; }
    if (covered(q, j, j + m - 1) < m) {
      const first = Math.min(...(q.trueNrDetails || []).map((d) => keyIdx(d.month)).filter((i) => i != null));
      peers.push({ ...base, total: null, why: first > j ? 'joined before the True NR data starts, first months not available' : 'True NR missing for some of those months' });
      continue;
    }
    peers.push({ ...base, total: sumFirst(q, j) });
  }
  peers.sort((x, y) => (y.total ?? -Infinity) - (x.total ?? -Infinity));
  const mine = sumFirst(e, jIdx);
  const head = `True NR after ${m} month${m === 1 ? '' : 's'} of joining${m < n ? ` (latest ${n - m} month${n - m === 1 ? '' : 's'} not in the API yet)` : ''} — ${e.name.split(' ')[0]}: ${L(mine)}`;
  if (!peers.length) return `${head}. ${PEER_POOL[e.country] ? `No other ${e.country} peer on the overseas peer list.` : `${e.country} has no one on the overseas peer list.`}`;
  return `${head}. Same-country (${e.country}) peers over the same ${m} month${m === 1 ? '' : 's'} since joining: ${peers.map((x) => `${x.name} (joined ${x.join}${x.gone ? ', left' : ''}) ${x.total == null ? `n/a — ${x.why}` : L(x.total)}`).join('; ')}`;
}
const upMonths = (T) => [1, 2].map((k) => MON_TITLE[(dateIdx(T) + k) % 12]).join(' + ');

export function suggestedScore(e, T, { isToday, variant = 'old', csmd = null }) {
  const VC = variant === 'new' || variant === 'checkin', VS = variant === 'new' || variant === 'sc', VN = variant === 'new' || variant === 'nr';
  const V2 = VC || VS || VN; // candidate weights: check-ins soft, SCs strong, True NR on completed months + trend credit (Sales)
  const team = e.team;
  const doj = parseDoj(e.doj);
  const dojDate = doj ? new Date(doj + 'T12:00:00') : new Date(Date.now() - (e.tenure ?? 0) * DAY);
  const monitor = new Date(dojDate); monitor.setMonth(monitor.getMonth() + 1); // training month is not scored
  if (T < monitor) return { noScore: true };
  const firstMonthIdx = dateIdx(monitor);
  // Every deduction (and credit) lapses after 4 weeks, for Sales and Trainers alike: event signals (negative audit, negative delivery
  // feedback, manager feedback, HR incidents, ...) count only if they fall in the last 28 days; the week-based ones (missed weekly email,
  // weekly response quality) count only the current ISO week + the 3 before it, so a week missed 5 weeks back no longer counts.
  const since = new Date(Math.max(T.getTime() - 28 * DAY, monitor.getTime()));
  const wkSince = (() => { const m = new Date(T.getFullYear(), T.getMonth(), T.getDate()); m.setDate(m.getDate() - ((m.getDay() + 6) % 7) - 21); return new Date(Math.max(m.getTime(), monitor.getTime())); })();
  const parts = [];
  const add = (label, pts, extra) => { if (pts || extra?.hard) parts.push({ label, pts, ...extra }); };
  // Trainers: the dashboard's all-time signals as they stood at T (no window); Sales: the 90-day window.
  const WEEKLY = new Set(['Weekly progress email not received', 'Weekly response quality (AI rating)']);
  // Every dashboard parameter that applies to this person (fired or not), so the breakdown can show what was checked and scored 0.
  const allSigs = [...computeSignalReport(e, { since, until: T }).filter((s) => !WEEKLY.has(s.label)), ...computeSignalReport(e, { since: wkSince, until: T }).filter((s) => WEEKLY.has(s.label))];
  const sigs = allSigs.filter((s) => s.status === 'fired');
  const scoredLabels = new Set();
  const last = dateIdx(T) - 1; // last completed month
  const extras = {};
  const checked = [];
  {
    const lad = (w) => { const r = lowActivityDays(e, w, since, T); return r && r.total ? r : null; };
    const rr = lad('rms'), em = lad('email'), mt = lad('meeting');
    extras.rmsLowPct = rr ? r1((rr.flagged / rr.total) * 100) : null;
    extras.emailNoPct = em ? r1((em.flagged / em.total) * 100) : null;
    extras.meetingAttPct = mt ? r1(((mt.total - mt.flagged) / mt.total) * 100) : null;
  }

  // --- new signals first (they lead the reasons) ---
  if (team === 'Trainer') {
    const tenMo = (T - dojDate) / DAY / 30.4; // months since joining at T: a new joiner is not expected to be highly utilised
    const u = (e.utilMonthlyDetails || []).map((d) => ({ i: keyIdx(d.month), v: Number(d.util) })).filter((d) => d.i != null && d.i <= last && d.i >= Math.max(last - 2, dateIdx(dojDate)) && Number.isFinite(d.v));
    if (!u.length) checked.push({ name: 'Utilization (3-mo avg)', status: 'No data on file', value: '' });
    if (u.length) {
      const avg = u.reduce((s, d) => s + d.v, 0) / u.length;
      extras.util3 = r1(avg);
      const uPts = tenMo < 2 ? 0 : tenMo < 6 ? (avg < 15 ? -6 : avg < 25 ? -3 : 0) : (avg < 30 ? -6 : avg < 40 ? -3 : 0);
      const uRule = tenMo < 2 ? 'first 2 months: not penalised' : tenMo < 6 ? '2–6 months: under 15% = −6, 15–25% = −3' : 'under 30% = −6, 30–40% = −3';
      add(`Utilization ${Math.round(avg)}% (3-mo avg)`, uPts, { hard: true, data: `${u.map((d) => `${MON_TITLE[d.i % 12]} ${r1(d.v)}%`).join(', ')} → average ${r1(avg)}% (${uRule})` });
    }
    // No SC utilization in the last completed month (assignment counts are not used: an assignment can be 4 hours or a week).
    const lm = (e.utilMonthlyDetails || []).find((d) => keyIdx(d.month) === last);
    if (lm && lm.scUtil != null && Number.isFinite(Number(lm.scUtil)) && last >= firstMonthIdx && tenMo >= 2) {
      const sc = Number(lm.scUtil);
      extras.scUtilLast = r1(sc);
      add(sc <= 0 ? `No SC utilization in ${MON_TITLE[last % 12]} (0%)` : `SC utilization in ${MON_TITLE[last % 12]} ${r1(sc)}%`, sc <= 0 ? -3 : 0, { hard: true, data: `${MON_TITLE[last % 12]} SC utilization ${r1(sc)}% (0% = −3; not applied in the first 2 months)` });
    }
  }

  // Trainers in their first 2 months: weeks since joining minus skills marked, -1 for every week short (HR rule, 2026-12-08).
  const njSkills = team === 'Trainer' && (T - dojDate) / DAY / 30.4 <= 2;
  if (njSkills) {
    const wks = Math.floor((T - dojDate) / (7 * DAY));
    const marked = isToday && e.skillsCount != null ? e.skillsCount : (e.skillsDetails || []).filter((x) => { const d = parseDate(x.skillAvailableDate); return d && d <= T; }).length;
    const short = Math.max(0, wks - marked);
    extras.skillsMarked = marked;
    if (short) add(`Skills marked ${marked} vs ${wks} weeks since joining`, -short, { data: `${marked} skill(s) marked, ${wks} week(s) since joining: ${short} week(s) short (−1 per week; first 2 months only)` });
    else checked.push({ name: 'Skills marked vs weeks since joining (first 2 months)', status: 'Not triggered', value: `${marked} skill(s) marked, ${wks} week(s) since joining` });
  }

  // --- dashboard signals, re-weighted ---
  for (const s of sigs) {
    const L = s.label;
    let pts = s.pts;
    if (team === 'Sales') {
      if (L === 'Tech calls' || L === 'Tech calls < 1 per week' || L === 'External meetings < 1 per week') continue; // 0 / on hold
      if (L === 'Negative enquiry audit') pts = -5 * Math.min(s.count || 1, 2); // −5 each, capped −10
      if (L === 'Weekly progress email not received') pts = -10 * (s.count || 1); // -10 for every weekly report missed in the last 4 weeks
      if (VC && /^Weekly response quality/.test(L) && pts < 0) pts = Math.max(-3, pts / 2); // soft signal: half weight, capped at -3
    } else {
      if (L === 'Tech calls converted' || L === 'Polls participated') continue; // 0
      // Not counted in the Trainer prediction (they swamp the score; matches the 5 Nov Trainer report): skills-shortfall penalty, positive HR incidents.
      if (L === 'Skills count < weeks since joining' || L === 'HR incidents (positive)' || L === 'Zero assignments since joining, including future') continue;
      if (L === 'Marking course inhouse') pts = Math.min(pts, 5); // capped +5
      if (L === 'Negative feedback on delivery') pts = -2 * (s.count || 1);
      if (L === 'Manager feedback below average (last feedback)') pts = -2;
      if (L === 'Weekly progress email not received') pts = Math.max(-6, -2 * (s.count || 1)); // capped -6
    }
    if (pts) scoredLabels.add(L);
    add(DISPLAY[L] || L, pts, { data: sigData(e, s, WEEKLY.has(L) ? wkSince : since) });
  }
  // Parameters checked that add no points: clear, no data, not tracked, or not weighted in this report. Each one keeps its value so nothing is left out.
  for (const s of allSigs) {
    if (scoredLabels.has(s.label)) continue;
    const name = DISPLAY[s.label] || s.label;
    const def = SIGNAL_DEFS.find((d) => d.label === s.label);
    const win = WEEKLY.has(s.label) ? wkSince : since;
    let value = s.detail || '';
    if (/^Low RMS activity/.test(s.label) && value) value = `days with under 5 RMS clicks: ${value}`;
    if (/^No emails sent/.test(s.label) && value) value = `working days with no email sent: ${value}`;
    if (s.label === 'Days with no meeting attended') {
      const m = lowActivityDays(e, 'meeting', win, T);
      value = m && m.total ? `meetings attended on ${m.total - m.flagged} of ${m.total} working days (${Math.round(((m.total - m.flagged) / m.total) * 100)}%); no meeting on ${m.flagged}` : 'no meeting data in the window';
    } else if (!value && def?.countInWindow && s.status !== 'no-data' && s.status !== 'not-tracked') {
      let cnt = null; try { cnt = def.countInWindow(e, win, T); } catch { /* leave blank */ }
      if (cnt != null) value = `${cnt} in ${dmy(win)}–${dmy(T)}`;
    }
    const zeroWeight = (team === 'Sales' && ['Tech calls', 'Tech calls < 1 per week', 'External meetings < 1 per week'].includes(s.label)) || (team === 'Trainer' && ['Tech calls converted', 'Polls participated', ...(njSkills ? [] : ['Skills count < weeks since joining']), 'HR incidents (positive)', 'Zero assignments since joining, including future'].includes(s.label));
    if (!value && /^Weekly response quality/.test(s.label) && s.status !== 'not-tracked') value = 'no AI-rated weekly responses in the window';
    const status = s.label === 'Days with no meeting attended' ? 'Shown only (no points)' : s.status === 'fired' ? (zeroWeight ? 'Not scored in this report (weight 0)' : 'Zero points')
      : s.status === 'clear' ? 'Not triggered' : s.status === 'no-data' ? 'No data on file' : s.status === 'not-tracked' ? 'Not tracked yet' : 'Not dated, not scored';
    checked.push({ name, status, value });
  }

  if (team === 'Sales') {
    // Negative HR incidents in the last 4 weeks: −2 each, capped −4
    const negList = (e.shoddyNegDetails || []).filter((x) => { const d = parseDate(x.reportedDate); return d && d >= since && d <= T; });
    const neg = negList.length;
    if (!neg) checked.push({ name: 'Negative HR incidents (4 weeks)', status: 'Not triggered', value: 'none in the last 4 weeks' });
    add('Negative HR incidents (4 weeks)', -2 * Math.min(neg, 2), { data: `${neg} incident(s) since ${dmy(since)}: ${negList.map((x) => `${x.reportedDate} ${x.reason || ''}`.trim()).join('; ')} (−2 each, max −4)` });
    // CSM Dashboard usage over the same 4 weeks (CsmDashboardUsage API, CSMs only; prediction report only, not the PA Algo or the live dashboard):
    // never opened = -4, opened on 1-3 days = -2, 4 or more days (about weekly) = 0. A soft signal: on its own it cannot reach Watch (-6).
    if (csmd && Number.isFinite(csmd.days)) {
      const dd = csmd.days;
      const cp = dd === 0 ? -4 : dd < 4 ? -2 : 0;
      const info = `CSM Dashboard opened on ${dd} day(s), ${csmd.opens ?? 0} open(s) in ${dmy(csmd.from)}–${dmy(csmd.to)} (never = −4; 1–3 days = −2; 4 or more days = 0; CSMs only)`;
      extras.csmdDays = dd;
      if (cp) add('CSM Dashboard not used (4 weeks)', cp, { data: info });
      else checked.push({ name: 'CSM Dashboard usage (4 weeks)', status: 'Not triggered', value: info });
    } else checked.push({ name: 'CSM Dashboard usage (4 weeks)', status: 'No data on file', value: '' });
    // SCs in the last 30 days: zero SCs raised = -15; +1 (flat) when 3 or more are CONFIRMED (HR rule, 2026-12-08); otherwise 0.
    // Cancelled SCs never count (e.scDetails already leaves them out); tentative SCs count as raised (so they avoid the -15) but not toward the 3.
    // People in their first 30 days since joining are never scored (T >= monitor above), so the full last-30-days window is always judged.
    {
      const scFrom = new Date(T.getTime() - 30 * DAY);
      const inWin = (e.scDetails || []).filter((x) => { const d = parseDate(x.createdOn); return d && d > scFrom && d <= T; });
      const confirmed = inWin.filter((x) => /^confirmed$/i.test(String(x.quotationStatus || '').trim()));
      const n = inWin.length, c = confirmed.length;
      extras.sc30 = n; extras.sc30Confirmed = c;
      const pts = n === 0 ? -15 : c >= 3 ? 1 : 0;
      const label = n === 0 ? 'Zero SCs in the last 30 days' : `${c} confirmed SC${c === 1 ? '' : 's'} in the last 30 days${n > c ? ` (${n - c} not confirmed)` : ''}`;
      parts.push({ label, pts, sc: true, data: `${n} SC(s) raised ${dmy(scFrom)}–${dmy(T)}, ${c} confirmed (zero SCs = −15; 3 or more CONFIRMED SCs = +1; fewer = 0; cancelled SCs do not count; not applied in the first 30 days since joining)` });
    }
    // True NR over the last 60 days only (older months lapse), as an average ₹L per month
    const nrFrom = new Date(Math.max(T.getTime() - 60 * DAY, monitor.getTime()));
    const t = trueNrLast60(e, T, nrFrom);
    let tPts = 0;
    if (t.avgL != null) {
      const avgL = t.avgL;
      extras.tnrAvgL = r1(avgL);
      extras.tnr60L = r1(t.total / 1e5);
      const joiner = (T - dojDate) / DAY / 30.4 < 6; // first 6 months from joining: graded bands, low-but-positive NR is normal
      tPts = avgL < 0 ? -6 : avgL < (joiner ? 3 : 5) ? -3 : 0;
      parts.push({ label: `True NR last 60 days ₹${r1(t.total / 1e5)} L (₹${r1(avgL)} L a month)`, pts: tPts, tnr: true, data: `${t.items.map((d) => `${MON_TITLE[d.i % 12]} ₹${r1(d.v / 1e5)} L${d.frac < 1 ? ` (${Math.round(d.frac * 100)}% of the month in the window)` : ''}`).join(', ')} → ₹${r1(t.total / 1e5)} L over ${Math.round(t.days)} days = ₹${r1(avgL)} L a month (${joiner ? 'joiner, first 6 months: negative = −6, under ₹3 L = −3' : 'negative = −6, under ₹5 L = −3'})` });
    }
    // True NR and NR before salary & marketing cost, last 3 completed months + the current month so far (information, not scored).
    {
      const idxs = [last - 2, last - 1, last, last + 1];
      const line = idxs.map((i) => {
        const t = (e.trueNrDetails || []).find((d) => keyIdx(d.month) === i && Number.isFinite(Number(d.trueNr)));
        const n = (e.nrMonthlyDetails || []).find((d) => keyIdx(d.month) === i && Number.isFinite(Number(d.nr)));
        if (!t && !n) return null;
        return `${MON_TITLE[i % 12]}${i === last + 1 ? ' (so far)' : ''}: True NR ${t ? '₹' + r1(Number(t.trueNr) / 1e5) + ' L' : 'n/a'}, NR ${n ? '₹' + r1(Number(n.nr) / 1e5) + ' L' : 'n/a'}`;
      }).filter(Boolean).join(' | ');
      checked.unshift({ name: 'True NR vs NR (before salary & marketing cost)', status: 'Information', value: line || 'no NR data on file' });
      extras.nrMonths = idxs.map((i) => {
        const t = (e.trueNrDetails || []).find((d) => keyIdx(d.month) === i && Number.isFinite(Number(d.trueNr)));
        const n = (e.nrMonthlyDetails || []).find((d) => keyIdx(d.month) === i && Number.isFinite(Number(d.nr)));
        return { label: `${MON_TITLE[i % 12]}${i === last + 1 ? ' (so far)' : ''}`, trueL: t ? r1(Number(t.trueNr) / 1e5) : null, nrL: n ? r1(Number(n.nr) / 1e5) : null };
      });
    }
    // True NR direction (display only, not scored): last completed month vs the one before, with the current month so far for context.
    {
      const mm = (i) => (e.trueNrDetails || []).find((d) => keyIdx(d.month) === i && Number.isFinite(Number(d.trueNr)));
      const a = mm(last - 1), b = mm(last), c = mm(last + 1);
      if (a && b) {
        const diff = (Number(b.trueNr) - Number(a.trueNr)) / 1e5;
        const lbl = diff >= 1 ? 'Improving' : diff <= -1 ? 'Declining' : 'Steady';
        const L = (d) => `${MON_TITLE[keyIdx(d.month) % 12]} ₹${r1(Number(d.trueNr) / 1e5)} L`;
        extras.nrTrend = `${lbl}: ${L(a)} → ${L(b)}${c ? ` (${L(c)} so far)` : ''}`;
      }
    }
    // True NR already booked for the next 2 months (straight from the API): shown for context only. It no longer removes any points.
    if (isToday) extras.bookedL = r1(upcomingTrueNr(e, T) / 1e5);
  }
  // Target achievers (70%+ of this quarter's target): level is forced to OK in levelFor; the real score and breakdown stay visible.
  // so only the soft factors (check-ins, manager feedback, HR incidents, ...) can put them on Watch.
  const sa = null; // target achievement is information only now: it no longer overrides the level
  if (team === 'Sales' && isToday) { const ts = targetStatus(e, T); extras.targetStatus = ts ? ts.text : 'No quarter target on file'; if (extras.tnr60L != null) extras.nrStatus = `True NR last 60 days ₹${extras.tnr60L} L (₹${extras.tnrAvgL} L a month)`; }
  // Hard performance factors (Sales: True NR and SCs; Trainers: utilization and SC utilization) cannot be rectified by soft factors:
  // while the hard factors add up to a deficit, positive points from the soft ones (check-in ratings, positive incidents, ideas, F2F, ...)
  // are set aside and not counted. They are still listed in the breakdown so nobody has to wonder where a point went.
  const isHard = (p) => !!(p.sc || p.tnr || p.hard);
  const hardTotal = parts.filter(isHard).reduce((t, p) => t + p.pts, 0);
  const setAside = hardTotal < 0 ? parts.filter((p) => !isHard(p) && p.pts > 0) : [];
  const counted = parts.filter((p) => !setAside.includes(p));
  const display = [...counted, ...setAside.map((p) => ({ ...p, setAside: true }))];
  extras.hardTotal = r1(hardTotal);
  parts.length = 0; parts.push(...counted);
  const clean = parts.filter((p) => p.pts);
  const wi = r1(clean.reduce((s, p) => s + p.pts, 0) + 0);
  if (sa) { extras.targetNote = sa.note; extras.targetPct = sa.curPct; }
  const wiNoEmail = r1(clean.filter((p) => p.label !== (DISPLAY['Weekly progress email not received'] || 'Weekly progress email not received')).reduce((s, p) => s + p.pts, 0));
  const allParams = [
    ...display.map((p) => ({ key: paramKey(p.label), name: p.label, value: p.data || '', pts: p.pts, status: p.setAside ? 'Set aside (not counted)' : p.pts < 0 ? 'Negative' : p.pts > 0 ? 'Positive' : 'Zero points' })),
    ...checked.map((c) => ({ key: paramKey(c.name), name: c.name, value: c.value, pts: 0, status: c.status })),
  ];
  return { noScore: false, checked, allParams, wi, wiNoEmail, emailSoft: team === 'Trainer', parts: clean, display, hardNeg: hardTotal < 0, extras, achieved: !!sa };
}
function levelFor(team, sc) {
  if (!sc || sc.noScore) return 'No score';
  if (sc.achieved) return 'OK'; // 70%+ of the quarter target reached
  let lv = levelOf(team, sc.wi);
  // Sales: a deficit on the hard factors (True NR / SCs) is never "OK", whatever the soft factors say.
  if (team === 'Sales' && sc.hardNeg && lv === 'OK') lv = 'Watch';
  // Trainers: missed weekly emails are a soft signal — they count in full, but cannot by themselves make someone High concern.
  if (sc.emailSoft && lv === 'High concern' && levelOf(team, sc.wiNoEmail) !== 'High concern') lv = 'Watch';
  return lv;
}
// Forecast = today's suggested score read forward (the 27 Oct back-test: a bad score today flags most people who get a PA/PIP ~30 days later).
const forecastDay = (now) => shortDate(new Date(now.getTime() + 30 * DAY));
const FORECAST_TEXT = { 'High concern': 'High concern', Watch: 'Watch — at risk of becoming one', OK: 'OK — not expected', 'No score': 'Not scored yet (training month)' };
const forecastLabel = (p) => FORECAST_TEXT[p.level] || p.level;
// Direction since 30 days ago (look-back, shown only as supporting context).
function trendOf(p) {
  if (p.sc30.noScore) return 'New — not scored 30 days ago';
  const arrow = `${p.sc30.wi} → ${p.sc.wi}`;
  const d = r1(p.sc.wi - p.sc30.wi);
  return d <= -3 ? `Worsening (${arrow})` : d >= 3 ? `Improving (${arrow})` : `Steady (${arrow})`;
}
const dataText = (sc) => (sc && !sc.noScore ? sc.parts.filter((p) => p.pts < 0 && p.data).map((p) => `${p.label}: ${p.data}`).join(' | ') : '');
// Full score breakdown for any level: the total, then every point behind it (negatives first); credits set aside by the hard-factor rule are marked.
const breakdownText = (sc) => {
  if (!sc || sc.noScore) return '';
  const rows = (sc.display || []).slice().sort((a, b) => (a.setAside ? 1 : 0) - (b.setAside ? 1 : 0) || a.pts - b.pts);
  const items = rows.map((p) => (p.setAside ? `${p.label} (${fmtPts(p.pts)}) — set aside, not counted (the hard factors are negative)` : `${p.label} (${fmtPts(p.pts)})`));
  const chk = (sc.checked || []).length ? ` | Also checked, no points: ${sc.checked.map((c) => `${c.name} (0): ${c.status.toLowerCase()}${c.value ? ' — ' + c.value : ''}`).join('; ')}` : '';
  return `Total (${fmtPts(sc.wi)})${items.length ? ' = ' + items.join('; ') : ' (no signals fired)'}${chk}${sc.achieved && sc.extras?.targetNote ? ` | ${sc.extras.targetNote}` : ''}`;
};
const reasonText = (sc) => (sc && !sc.noScore ? sc.parts.filter((p) => p.pts < 0).sort((a, b) => 0).map((p) => `${p.label} (${fmtPts(p.pts)})`).join('; ') : '');

// ---------- evidence bullets (what the PA Algo fired on) ----------
// The PA Algo rules that fired for a person, one item per rule: { key (stable column name), text }.
function evidenceItems(e, algo) {
  const items = [];
  const mon = (m) => String(m).slice(0, 3);
  const bracket = (ev, n, col) => { const rows = (ev.rows || []).slice(-n); return rows.length ? ` [${rows.map((r) => `${mon(r[0])} ${r[col]}`).join(', ')}]` : ''; };
  for (const ev of algo.evidence || []) {
    const label = ev.label || '';
    const summary = ev.summary || '';
    let m;
    if (e.team === 'Trainer') {
      if (/^Main Trainer assignments/.test(label)) { items.push({ key: 'Main Trainer assignments', text: summary }); continue; }
      if ((m = /^Utilization .* — trailing (\d+) days/.exec(label))) { items.push({ key: 'Utilization rule', text: `last ${m[1]} days: ${summary}${bracket(ev, 6, 3)}` }); continue; }
      if ((m = /^Negative-feedback assignments — trailing (\d+) days/.exec(label))) { items.push({ key: 'Negative-feedback assignments', text: `last ${m[1]} days: ${summary}` }); continue; }
    } else {
      if (/^Most recent SCs on file/.test(label)) {
        items.push({ key: 'Zero SCs in last 30 days', text: /^No SCs on file at all/.test(summary) ? summary : `Most recent SC: ${(ev.rows && ev.rows[0] && ev.rows[0][1]) || summary}` });
        continue;
      }
      if (/^True NR since joining/.test(label)) { items.push({ key: 'True NR since joining', text: `${summary}${bracket(ev, 4, 1)}` }); continue; }
      if (/^True NR — trailing 3 months/.test(label)) { items.push({ key: 'True NR, last 3 months', text: `${summary}${bracket(ev, 4, 1)}` }); continue; }
      if (/^NR — trailing 12 months/.test(label)) { items.push({ key: 'Avg NR, last 12 months', text: `${summary}${bracket(ev, 4, 1)}` }); continue; }
      if (/^NR — all months since joining/.test(label)) { items.push({ key: 'Avg NR since joining', text: `${summary}${bracket(ev, 4, 1)}` }); continue; }
    }
    items.push({ key: label || 'Other', text: summary || label });
  }
  return items;
}
const EV_BULLET = {
  'Main Trainer assignments': 'Main-trainer assignments: ', 'Utilization rule': 'Utilization, ', 'Negative-feedback assignments': 'Negative-feedback assignments, ',
  'Zero SCs in last 30 days': 'Zero SCs in last 30 days — ', 'True NR since joining': 'True NR since joining below the bar: ', 'True NR, last 3 months': 'Negative True NR over last 3 months: ',
  'Avg NR, last 12 months': 'Avg NR, last 12 months, below the bar: ', 'Avg NR since joining': 'Avg NR since joining below the bar: ',
};
function evidenceText(e, algo) {
  return evidenceItems(e, algo).map((i) => `• ${EV_BULLET[i.key] ?? (i.key + ': ')}${i.text}`).join(String.fromCharCode(10));
}

// ---------- pools ----------
// Koenig's designations can carry trailing spaces ("Assistant Technical Manager "), so compare trimmed and case-insensitive.
const desig = (e) => String(e.designation || '').trim().toLowerCase();
const isAsm = (e) => desig(e) === 'assistant sales manager' || (e.quarterTargets || []).some((t) => t.type === 'ASM');
const isAtm = (e) => desig(e) === 'assistant technical manager';
const TIER = { [TRAINER_SALARY_TIERS.UNDER_125K]: 'Under ₹1.25 L', [TRAINER_SALARY_TIERS.BETWEEN_125K_200K]: '₹1.25–2 L', [TRAINER_SALARY_TIERS.OVER_200K]: 'Over ₹2 L' };

function utilByMonth(e, idx) {
  const m = (e.utilMonthlyDetails || []).find((d) => keyIdx(d.month) === idx);
  return m && m.util != null ? r1(Number(m.util)) : null;
}

// CSM Dashboard usage (CsmDashboardUsage API) for the 28 days ending at T, for the given Sales employees -> Map(empId -> { days, opens, from, to }).
// One batched call per window. A failed call returns an empty map (the signal is then "no data" and scores 0), never a thrown error.
export async function csmdUsageWindow(ids, T) {
  const out = new Map();
  if (!ids.length || !process.env.KOENIG_CSMDUSAGE_API_KEY) return out;
  const from = new Date(T.getTime() - 27 * DAY);
  try {
    const { getCsmDashboardUsage } = await import('./koenigCsmDashboardUsageApi.js');
    const rows = await getCsmDashboardUsage(ids, istDateString(from), istDateString(T));
    for (const r of rows) if (r.Status === 'OK' && Number.isFinite(r.DaysOpened)) out.set(r.EmpId, { days: r.DaysOpened, opens: r.Opens, from, to: T });
  } catch (err) { console.error('CSM Dashboard usage fetch failed — signal skipped:', err.message); }
  return out;
}

export async function buildReportData({ now = new Date(), employees, excludeIds = [], includeMl = false } = {}) {
  const skip = new Set([...excludeIds, ...ALWAYS_EXCLUDED]); // people HR asked to leave out of a particular send
  const all = (employees || (await getEmployees())).filter((e) => !skip.has(e.id));
  const todayIso = istDateString(now);
  const T = now;
  const T30 = new Date(now.getTime() - 30 * DAY);
  const out = {};
  for (const team of ['Trainer', 'Sales']) {
    const algoKey = team === 'Trainer' ? 'trainerPaAlgo' : 'salesPaAlgo';
    const pool = all.filter((e) => e.team === team && (includeMl || (team === 'Trainer' ? !isAtm(e) : !isAsm(e))) && e[algoKey] && (includeMl || !ML.has(e.id)) && e.active !== false && !e.resignedOn);
    const csmdNow = team === 'Sales' ? await csmdUsageWindow(pool.map((e) => e.id), T) : new Map();
    const csmd30 = team === 'Sales' ? await csmdUsageWindow(pool.map((e) => e.id), T30) : new Map();
    const people = pool.map((e) => {
      const onStatus = runningPaPip(e, todayIso); // 'PA Issued' | 'PIP Issued' | null — running today
      const sc = suggestedScore(e, T, { isToday: true, csmd: csmdNow.get(e.id) || null });
      const sc30 = suggestedScore(e, T30, { isToday: false, csmd: csmd30.get(e.id) || null });
      const level = levelFor(team, sc);
      const peerNote = team === 'Sales' && (level === 'Watch' || level === 'High concern') ? peerNrNote(e, all, now) : null;
      return { e, algo: e[algoKey], onStatus, sc, level, peerNote, sc30, level30: sc30.noScore ? 'No score' : levelFor(team, sc30) };
    });
    const fired = people.filter((p) => p.algo.status === 'fired').sort((a, b) => (a.onStatus ? 1 : 0) - (b.onStatus ? 1 : 0) || a.e.name.localeCompare(b.e.name));
    const notOn = people.filter((p) => !p.onStatus && !p.sc.noScore).sort((a, b) => a.sc.wi - b.sc.wi);
    const notOnNoScore = people.filter((p) => !p.onStatus && p.sc.noScore);
    out[team] = { pool: people.length, people, fired, notOn: [...notOn, ...notOnNoScore], T, T30 };
  }
  return { ...out, now, todayIso };
}

// ---------- rendering: email HTML ----------
const TH = 'background:#3F4A8A;color:#fff;padding:6px;border:1px solid #ccc;font-size:12px;text-align:left';
const TD = 'padding:5px;border:1px solid #ddd;font-size:12px;vertical-align:top';
const table = (heads, rows) => `<table style="border-collapse:collapse;font-family:Segoe UI,Arial"><tbody><tr>${heads.map((h) => `<th style="${TH}">${esc(h)}</th>`).join('')}</tr>${rows.join('')}</tbody></table>`;
const cell = (v, extra = '') => `<td style="${TD}${extra}">${v}</td>`;
const levelCell = (p) => {
  const lv = p.level;
  const base = LEVEL_FILL[lv] ? `;background:#${LEVEL_FILL[lv]}` : '';
  const why = p.sc && !p.sc.noScore ? `<div style="font-size:11px;color:#444;margin-top:3px">${esc(breakdownText(p.sc))}</div>` : '';
  const peer = p.peerNote ? `<div style="font-size:11px;color:#1F3864;margin-top:4px"><b>Peers:</b> ${esc(p.peerNote)}</div>` : '';
  const okInfo = p.sc?.extras?.targetStatus ? `<div style="font-size:11px;color:#1F3864;margin-top:4px"><b>NR status:</b> ${esc(p.sc.extras.nrStatus || 'no True NR data')}<br/><b>Target status:</b> ${esc(p.sc.extras.targetStatus)}</div>` : '';
  return cell(`<b>${esc(lv)}</b>${why}${peer}${okInfo}`, base);
};
// The dashboard's own (complete) Worry Index for the person: every signal, all time. Null when the dashboard does not score them.
const completeWi = (p) => (p.e.score == null ? '—' : `(${fmtPts(p.e.score)})`);
const rowFill = (p) => (p.onStatus ? `;background:#${STATUS_FILL[p.onStatus]}` : '');
const nl = (s) => esc(s).replace(/\n/g, '<br/>');

function trainerMonths(now) {
  const i = dateIdx(now);
  const mk = (idx) => ({ idx, name: MON_TITLE[((idx % 12) + 12) % 12] });
  return { m3: [i - 3, i - 2, i - 1].map(mk), cur: mk(i) };
}

function trainerPart1Rows(data, now) {
  const { m3, cur } = trainerMonths(now);
  return data.Trainer.fired.map((p) => {
    const e = p.e;
    const fill = rowFill(p);
    const c = (v) => cell(v == null ? '' : esc(v), fill);
    const curUtil = utilByMonth(e, cur.idx);
    return `<tr>${nameCell(e, fill)}${c(e.manager || '—')}${c(p.algo.band)}${cell(nl(evidenceText(e, p.algo)), fill)}${m3.map((m) => c(utilByMonth(e, m.idx))).join('')}${c(curUtil)}${c(wiBr(p.sc))}${c(completeWi(p))}${levelCell({ ...p })}</tr>`;
  });
}
function mainLast60(e, now) {
  const from = new Date(now.getTime() - 60 * DAY);
  return (e.rcMainAssignmentsDetails || []).filter((a) => { const d = parseDate(String(a.startDate || '').split(' ')[0]); return d && d > from && d <= now; }).length;
}
function trainerPart2Rows(list, data, label30) {
  const firedIds = new Set(data.Trainer.fired.map((p) => p.e.id));
  return list.map((p) => {
    const e = p.e;
    const c = (v, extra = '') => cell(v == null ? '' : esc(v), extra);
    const lvFill = LEVEL_FILL[p.level] ? `;background:#${LEVEL_FILL[p.level]}` : '';
    return `<tr>${nameCell(e)}${c(e.manager || '—')}${c(tenureText(e, data.now))}${c(wiBr(p.sc))}${c(forecastLabel(p), lvFill)}${c(p.sc.extras?.util3 ?? '')}${c(breakdownText(p.sc) || '—')}${c(firedIds.has(e.id) ? 'Yes' : 'No')}</tr>`;
  });
}

function salesPart1Rows(data) {
  return data.Sales.fired.map((p) => {
    const e = p.e;
    const fill = rowFill(p);
    const c = (v) => cell(v == null ? '' : esc(v), fill);
    const m = salesFacts(e, data.now);
    return `<tr>${nameCell(e, fill)}${c(e.manager || '—')}${c(p.algo.band)}${cell(nl(evidenceText(e, p.algo)), fill)}${c(m.sc30)}${c(m.lastSc)}${c(m.tnr3)}${c(m.booked)}${c(wiBr(p.sc))}${c(completeWi(p))}${levelCell(p)}</tr>`;
  });
}
function salesFacts(e, now) {
  const scDates = (e.scDetails || []).map((s) => parseDate(s.createdOn)).filter(Boolean).sort((a, b) => b - a);
  const i = dateIdx(now);
  const tnr = trueNrLast60(e, now, new Date(now.getTime() - 60 * DAY)).items;
  return {
    sc30: scDates.filter((d) => now - d <= 30 * DAY).length,
    lastSc: scDates[0] ? istDateString(scDates[0]) : 'None on file',
    tnr3: tnr.map((d) => `${MON_TITLE[d.i % 12]} ${r1(d.v / 1e5)}`).join(', '),
    booked: r1(upcomingTrueNr(e, now) / 1e5),
  };
}
function salesPart2Rows(list, data) {
  const firedIds = new Set(data.Sales.fired.map((p) => p.e.id));
  return list.map((p) => {
    const e = p.e;
    const c = (v, extra = '') => cell(v == null ? '' : esc(v), extra);
    const lvFill = LEVEL_FILL[p.level] ? `;background:#${LEVEL_FILL[p.level]}` : '';
    const x = p.sc.extras || {};
    return `<tr>${nameCell(e)}${c(e.manager || '—')}${c(wiBr(p.sc))}${c(forecastLabel(p), lvFill)}${c(x.sc30 ?? '')}${c(x.tnrAvgL ?? '')}${c(x.bookedL ?? '')}${c(x.targetStatus || '')}${cell(esc(breakdownText(p.sc) || '—') + (p.peerNote ? `<div style="font-size:11px;color:#1F3864;margin-top:4px"><b>Peers:</b> ${esc(p.peerNote)}</div>` : ''))}${c(firedIds.has(e.id) ? 'Yes' : 'No')}</tr>`;
  });
}

function legend(team) {
  return `<p>Rows highlighted <span style="background:#FFD966;padding:1px 6px">yellow</span> are on a <b>PA</b> and <span style="background:#F4B183;padding:1px 6px">orange</span> on a <b>PIP</b> that is running today (today falls between its issue date and due date). Rows without a highlight have no PA/PIP running.</p>`;
}

// One row of the merged Trainer table: PA Algo people and everyone else share the same columns.
function trainerMergedRow(p, data, now, isFired) {
  const e = p.e; const { m3, cur } = trainerMonths(now);
  const fill = rowFill(p);
  const c = (v, extra = fill) => cell(v == null ? '' : esc(v), extra);
  const lvFill = LEVEL_FILL[p.level] ? `;background:#${LEVEL_FILL[p.level]}` : '';
  return `<tr>${nameCell(e, fill)}${c(e.manager || '—')}${c(tenureText(e, now))}${c(isFired ? `Yes — ${p.algo.band}` : 'No')}${cell(isFired ? nl(evidenceText(e, p.algo)) : '', fill)}${m3.map((m) => c(utilByMonth(e, m.idx))).join('')}${c(utilByMonth(e, cur.idx))}${c(wiBr(p.sc))}${c(completeWi(p))}${c(forecastLabel(p), lvFill)}${levelCell(p)}</tr>`;
}
export function buildTrainerEmail(data, { greeting = 'Hi team,' } = {}) {
  const now = data.now;
  const { m3, cur } = trainerMonths(now);
  const t = data.Trainer;
  const d30 = shortDate(t.T30); const fd = forecastDay(now);
  const concern = t.notOn.filter((p) => p.level === 'High concern' || p.level === 'Watch');
  const lowUtilOk = t.notOn.filter((p) => p.level === 'OK' && (p.sc.extras?.util3 ?? 100) < 30 && tenureMonths(p.e, now) >= 6);
  const onPa = t.fired.filter((p) => p.onStatus);
  const firedSet = new Set(t.fired.map((p) => p.e.id));
  const trainerRows = [...t.fired, ...concern.filter((p) => !firedSet.has(p.e.id))].map((p) => trainerMergedRow(p, data, now, firedSet.has(p.e.id)));
  const subject = `Trainers — PA Algo today and 30-day Worry Index prediction (${longDate(now)})`;
  const html = `<div style="font-family:Segoe UI,Arial;font-size:13px"><p>${esc(greeting)}</p>`
    + `<p>Trainer report as of ${longDate(now)}. The full version (every trainer, every column) is attached.</p>`
    + `<p><b>${t.fired.length} trainers</b> are firing on the PA Algo today (${onPa.length} on a running PA/PIP) and are listed first; below them, the trainers not on the PA Algo today who are High concern or Watch (${concern.filter((p) => !firedSet.has(p.e.id)).length}). One table: the \"On PA Algo today\" column tells them apart.</p>${legend('Trainer')}`
    + `<p>The prediction column is today's suggested score read forward 30 days (to ${fd}). Suggested Trainer Worry Index; High concern = −9 or below, Watch = −4 to −9. Utilization is judged by tenure: under 2 months is not penalised, 2–6 months uses lower bars, 6 months and over uses the standard bars (see section 3). Back-test (Mar–Oct 2026, a score every 14 days, PA/PIP within the next 30 days): 35% of the cases that got a PA/PIP were on High concern or Watch, against 15% of those that did not. Below: High concern and Watch only (${concern.length}) — the full list is in the attachment. Early-warning list for a manager check-in, not a recommendation to issue a PA/PIP.${lowUtilOk.length ? ` Caution: ${lowUtilOk.length} trainer${lowUtilOk.length === 1 ? '' : 's'} with utilization under 30% still score OK because skills / exam / course-marking points outweigh it (${lowUtilOk.map((p) => esc(p.e.name)).join(', ')}).` : ''}</p>`
    + table(['Employee', 'Manager', 'Tenure', 'On PA Algo today? (band)', 'What fired (with data)', `Util ${m3[0].name} %`, `Util ${m3[1].name} %`, `Util ${m3[2].name} %`, `Util ${cur.name} % (booked so far)`, 'Suggested WI today', 'Complete WI (dashboard, all signals)', `Prediction for ${fd} (30 days ahead)`, 'Level (suggested) — total score and breakdown'], trainerRows)
    + trainerWeightsSection()
    + `<p style="color:#666;font-size:11px">Generated from the EI dashboard data. Assistant Technical Managers, trainers on maternity leave and resigned trainers are excluded.</p></div>`;
  return { subject, html };
}

// The weights behind the Trainer suggested score (dashboard weight vs the weight used here), for the email and the workbook.
export const TRAINER_WEIGHT_ROWS = [
    ['Utilization — average of the last 3 completed months (SC + non-SC hours)', 'not scored', '6 months and over: below 30% = −6, 30–40% = −3. 2–6 months: below 15% = −6, 15–25% = −3. First 2 months: not penalised'],
    ['Negative feedback on delivery', '−5 each', '−2 each'],
    ['Manager feedback below average (latest rated feedback)', '−5', '−2'],
    ['Weekly response quality (AI rating of each weekly check-in)', '+2 to −2 per response', '★5 +2, ★4 +1, ★3 0, ★2 −1, ★1 −2 (same)'],
    ['Weekly progress email not received', '−2 each, capped at −6', '−2 each up to −6 — and a soft signal: it can put a trainer on Watch, never on High concern by itself (High concern needs −9 or below from the other signals)'],
    ['Failure in exam / Passed exam', '−5 / +1', 'same'],
    ['No SC utilization in the last completed month (replaces the main-trainer count and zero-assignments points)', 'zero assignments −1', '0% SC utilization = −3 (not in the first 2 months)'],
    ['Marking course in-house', '+0.5 each', 'capped at +5 in total'],
    ['Skills marked vs weeks since joining (first 2 months only)', '−0.5 per week short', '−1 per week short (weeks since joining − skills marked; not applied after 2 months)'],
    ['Positive HR incidents', '+3', 'not counted'],
    ['Leave taken — approved working days of leave per 30 days (maternity/paternity and medical leave over 7 days not counted)', '3–4 days −0.5 · 5–7 −1 · 8–10 −2 · 11+ −3', 'same'],
    ['Tech calls converted; polls participated', '+5 / +0.1', '0'],
    ['Other positives: TBTs requested +1, applied for KGT +1, ideas for improvement +1, F2F attended +1, F2F presenter +0.5; low RMS activity and no emails sent 0 to −2 each', 'as listed', 'same'],
];
function trainerWeightsSection() {
  const rows = TRAINER_WEIGHT_ROWS;  const body = rows.map((r) => `<tr>${cell(esc(r[0]))}${cell(esc(r[1]))}${cell(esc(r[2]))}</tr>`).join('');
  return `<h3 style="color:#3F4A8A">Weights behind the suggested score</h3>`
    + `<p>Suggested score = the sum of the points below for each trainer, counted from the end of their first (training) month. While utilization or SC utilization adds up to a deficit, positive points from soft factors (weekly check-in ratings, course marking, ideas, F2F, ...) are set aside and not counted; they are still listed in each person's breakdown. Every deduction lapses after 4 weeks: negative feedback, manager feedback, HR incidents and similar events count only if they fall in the last 28 days, and a weekly email missed more than 4 weeks ago no longer counts. Level: High concern = −9 or below, Watch = −9 to −4, OK = above −4. New joiners are not expected to be highly utilised, so utilization is judged by tenure (tenure is shown in the prediction table).</p>`
    + table(['Signal', 'Dashboard weight', 'Suggested weight used here'], [body]);
}

// The weights behind the Sales suggested score, for the end of the email: dashboard weight vs the weight used here.
export const SALES_WEIGHT_ROWS = [
    ['Weekly response quality (AI rating of each weekly check-in, last 4 weeks)', '+2 to −2 per response', '★5 +2, ★4 +1, ★3 0, ★2 −1, ★1 −2 (same)'],
    ['Weekly report (progress email) not received (last 4 weeks only)', '−2 each', '−10 for every weekly report missed (no cap)'],
    ['Manager feedback below average (latest rated feedback)', '−5', '−5 (same)'],
    ['Negative enquiry audit (last 4 weeks only)', '−5 each', '−5 each, max −10'],
    ['Negative HR incidents (last 4 weeks)', 'not scored', '−2 each, max −4'],
    ['CSM Dashboard usage, last 4 weeks (CSMs only; new in this report, from the CsmDashboardUsage API)', 'not scored', 'Never opened = −4; opened on 1–3 days = −2; 4 or more days = 0'],
    ['SCs in the last 30 days (not applied in the first 30 days since joining; cancelled SCs do not count)', 'not scored', 'Zero SCs = −15; 3 or more confirmed SCs in the last 30 days = +1 (flat); otherwise 0'],
    ['True NR of the last 60 days, as a monthly average (older months lapse)', 'not scored', 'Past 6 months: below ₹0 = −6, below ₹5 L = −3. First 6 months: below ₹0 = −6, below ₹3 L = −3. Otherwise 0'],
    ['Positive signals: HR incidents (positive) +3, Ideas for improvement +1, Applied for KGT +1, F2F attended +1, F2F presenter +0.5', 'as listed', 'same'],
    ['Low RMS activity; no emails sent', '0 to −2 each', 'same'],
    ['Tech calls, tech calls under 1 a week, external meetings under 1 a week', '+1 / −0.5 / −5', '0 (on hold)'],
];

function salesWeightsSection() {
  const rows = SALES_WEIGHT_ROWS;
  const body = rows.map((r) => `<tr>${cell(esc(r[0]))}${cell(esc(r[1]))}${cell(esc(r[2]))}</tr>`).join('');
  return `<h3 style="color:#3F4A8A">Weights behind the suggested score</h3>`
    + `<p>Suggested score = the sum of the points below, counted from the end of each person's first (training) month, over the last 4 weeks unless stated; every deduction lapses after 4 weeks (a weekly email missed 5 weeks ago or an audit older than 4 weeks no longer counts). Level: High concern = −9 or below, Watch = −9 to −6, OK = above −6.</p>`
    + table(['Signal', 'Dashboard weight', 'Suggested weight used here'], [body])
    + `<p><b>Hard factors come first.</b> True NR and SCs are the factors that matter most: while they add up to a deficit, positive points from soft factors (weekly check-in ratings, positive HR incidents, ideas, F2F, ...) are set aside and not counted, and the level can never be OK. The set-aside credit is still listed in each person's breakdown.</p><p>Target achievement is not an override: someone at 88% or 90% of target with no SC in the last month is still scored on the points above and can be on Watch or High concern. The target status is shown for information only.</p>`;
}

// One row of the merged Sales table: PA Algo people and everyone else share the same columns.
function salesMergedRow(p, data, isFired) {
  const e = p.e;
  const fill = rowFill(p);
  const c = (v, extra = fill) => cell(v == null ? '' : esc(v), extra);
  const lvFill = LEVEL_FILL[p.level] ? `;background:#${LEVEL_FILL[p.level]}` : '';
  const m = salesFacts(e, data.now);
  return `<tr>${nameCell(e, fill)}${c(e.manager || '—')}${c(isFired ? `Yes — ${p.algo.band}` : 'No')}${cell(isFired ? nl(evidenceText(e, p.algo)) : '', fill)}${c(m.sc30)}${c(m.lastSc)}${c(m.tnr3)}${c(m.booked)}${c(p.sc.extras?.targetStatus || '')}${c(wiBr(p.sc))}${c(completeWi(p))}${c(forecastLabel(p), lvFill)}${levelCell(p)}</tr>`;
}
export function buildSalesEmail(data, { greeting = 'Hi team,' } = {}) {
  const now = data.now;
  const s = data.Sales;
  const d30 = shortDate(s.T30); const fd = forecastDay(now);
  const concern = s.notOn.filter((p) => p.level === 'High concern' || p.level === 'Watch');
  const onPa = s.fired.filter((p) => p.onStatus);
  const firedSet = new Set(s.fired.map((p) => p.e.id));
  const salesRows = [...s.fired, ...concern.filter((p) => !firedSet.has(p.e.id))].map((p) => salesMergedRow(p, data, firedSet.has(p.e.id)));
  const subject = `Sales — PA Algo today and 30-day Worry Index prediction (${longDate(now)})`;
  const html = `<div style="font-family:Segoe UI,Arial;font-size:13px"><p>${esc(greeting)}</p>`
    + `<p>Sales report as of ${longDate(now)}. The full version with every column is attached.</p>`
    + `<p><b>${s.fired.length} salespeople</b> are firing on the PA Algo today (${onPa.length} on a running PA/PIP) and are listed first; below them, the salespeople not on the PA Algo today who are High concern or Watch (${concern.filter((p) => !firedSet.has(p.e.id)).length}). One table: the \"On PA Algo today\" column tells them apart.</p>${legend('Sales')}`
    + `<p>The prediction column is today's suggested score read forward 30 days (to ${fd}). Suggested Worry Index; High concern = −9 or below, Watch = −6 to −9. These Sales weights changed on 3 Dec 2026 (zero SCs −15, missed weekly report −10, no target override) and have not been back-tested yet. Target achievement does not override the level. Below: High concern and Watch only (${concern.length}) — the full list is in the attachment. Early-warning list for a manager check-in, not a recommendation to issue a PA/PIP.</p>`
    + table(['Employee', 'Manager', 'On PA Algo today? (band)', 'What fired (with data)', 'SCs last 30 days', 'Last SC raised', 'True NR last 60 days ₹L (months)', `True NR booked ${upMonths(now)} ₹L`, 'Target status (this quarter)', 'Suggested WI today', 'Complete WI (dashboard, all signals)', `Prediction for ${fd} (30 days ahead)`, 'Level (suggested) — total score and breakdown'], salesRows)
    + salesWeightsSection()
    + `<p style="color:#666;font-size:11px">True NR = NR net of salary and marketing cost. Generated from the EI dashboard data. Excluded from the lists: ASMs, salespeople on maternity leave and inactive employees.</p></div>`;
  return { subject, html };
}

// ---------- rendering: the Excel attachment (one tab, same layout as before) ----------
function fillCell(cellRef, hex) { cellRef.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF' + hex } }; }

async function workbook(title, intro, part1Title, part1Heads, part1Rows, part1Note, part2Heads, part2Rows, part2Intro, weights, extra, style = {}) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('PA Algo and Prediction');
  const head = (row) => { row.eachCell((c, i) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; fillCell(c, (style.headColors && style.headColors(i)) || '3F4A8A'); c.alignment = { wrapText: true, vertical: 'top', horizontal: style.centerFrom && i >= style.centerFrom ? 'center' : 'left' }; }); };
  const applyCells = (row, r) => { for (const x of r.cells || []) { const c = row.getCell(x.col); if (x.fill) fillCell(c, x.fill); if (x.note) c.note = { texts: [{ text: x.note.slice(0, 600) }] }; if (x.numFmt) c.numFmt = x.numFmt; if (style.centerFrom && x.col >= style.centerFrom) c.alignment = { horizontal: 'center', vertical: 'top' }; } };
  ws.addRow([title]).font = { bold: true, size: 14 };
  ws.addRow([intro]);
  ws.addRow([]);
  ws.addRow([part1Title]).font = { bold: true, size: 12 };
  head(ws.addRow(part1Heads));
  for (const r of part1Rows) {
    const row = ws.addRow(r.values);
    row.eachCell({ includeEmpty: true }, (c) => { c.alignment = { wrapText: true, vertical: 'top' }; if (r.rowFill) fillCell(c, r.rowFill); });
    if (r.levelCol) { for (const lc of [].concat(r.levelCol)) { const c = row.getCell(lc); if (LEVEL_FILL[r.level]) fillCell(c, LEVEL_FILL[r.level]); } }
    applyCells(row, r);
  }
  ws.addRow([part1Note]);
  if (style.single) ws.addRow([part2Intro.text]); // one merged table: no second section, its note follows the table
  if (!style.single) {
  ws.addRow([]);
  ws.addRow([part2Intro.title]).font = { bold: true, size: 12 };
  ws.addRow([part2Intro.text]);
  head(ws.addRow(part2Heads));
  }
  for (const r of style.single ? [] : part2Rows) {
    const row = ws.addRow(r.values);
    row.eachCell({ includeEmpty: true }, (c) => { c.alignment = { wrapText: true, vertical: 'top' }; });
    if (r.levelCol) { for (const lc of [].concat(r.levelCol)) { if (LEVEL_FILL[r.level]) fillCell(row.getCell(lc), LEVEL_FILL[r.level]); } }
    applyCells(row, r);
  }
  if (weights) {
    ws.addRow([]);
    ws.addRow(['3. Weights — current (dashboard) vs suggested (used in this report)']).font = { bold: true, size: 12 };
    ws.addRow([weights.note]);
    head(ws.addRow(['Signal', '', 'Current weight (dashboard)', '', 'Suggested weight (used here)']));
    for (const r of weights.rows) {
      const row = ws.addRow([r[0], '', r[1], '', r[2]]);
      row.eachCell({ includeEmpty: true }, (c) => { c.alignment = { wrapText: true, vertical: 'top' }; });
      ws.mergeCells(row.number, 1, row.number, 2); ws.mergeCells(row.number, 3, row.number, 4); ws.mergeCells(row.number, 5, row.number, 8);
    }
  }
  const widths = Math.max(part1Heads.length, part2Heads.length);
  ws.columns.forEach((col, i) => { col.width = (style.widths || [24, 10, 22, 18, 16, 60, 12, 12, 12, 14, 14, 14, 40])[i] || (style.defaultWidth || 16); });
  for (let i = ws.columns.length; i < widths; i++) ws.getColumn(i + 1).width = style.defaultWidth || 16;
  if (style.freezeCols) ws.views = [{ state: 'frozen', xSplit: style.freezeCols }];
  ws.getRow(1).alignment = { wrapText: false };
  if (extra) extra(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

// One easy-to-read tab: every parameter for every person, one row each (filterable), with its value, points and status.
function addAllParamsSheet(wb, people) {
  const ws = wb.addWorksheet('All parameters (detail)');
  ws.addRow(['Every Worry Index parameter for every person (suggested weights): the value behind it, the points, and why. Nothing is left out: zero and unscored parameters are listed too. Filter by employee, level or status.']).font = { bold: true };
  ws.addRow([]);
  const hr = ws.addRow(['Employee', 'Emp ID', 'Manager', 'Level', 'Suggested WI', 'Parameter', 'Value / data', 'Points', 'Status']);
  hr.eachCell((c) => { c.font = { bold: true, color: { argb: 'FFFFFFFF' } }; fillCell(c, '3F4A8A'); c.alignment = { wrapText: true, vertical: 'top' }; });
  const FILL = { Negative: 'F8CBAD', Positive: 'E2EFDA', 'Set aside (not counted)': 'D9D9D9', Information: 'DDEBF7' };
  const order = (r) => (r.pts < 0 ? 0 : r.status === 'Set aside (not counted)' ? 3 : r.pts > 0 ? 1 : r.status === 'Information' ? 2 : 2.5);
  for (const p of people) {
    if (!p.sc || p.sc.noScore) continue;
    const rows = (p.sc.allParams || []).slice().sort((a, b) => order(a) - order(b) || a.pts - b.pts);
    rows.forEach((r, i) => {
      const row = ws.addRow([p.e.name, p.e.id, p.e.manager || '\u2014', p.level, p.sc.wi, r.name, r.value, r.pts, r.status]);
      row.getCell(8).numFmt = '+0.##;-0.##;0';
      row.getCell(5).numFmt = '+0.##;-0.##;0';
      row.eachCell({ includeEmpty: true }, (c) => { c.alignment = { wrapText: true, vertical: 'top' }; });
      if (FILL[r.status]) fillCell(row.getCell(8), FILL[r.status]);
      if (LEVEL_FILL[p.level]) fillCell(row.getCell(4), LEVEL_FILL[p.level]);
      if (i === 0) { row.getCell(1).font = { bold: true }; row.eachCell({ includeEmpty: true }, (c) => { c.border = { top: { style: 'medium', color: { argb: 'FF3F4A8A' } } }; }); }
    });
  }
  [22, 10, 20, 14, 12, 42, 80, 9, 26].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: 3 }];
  ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: 3, column: 9 } };
}

// The same column layout for both parts of the Excel main tab: identity and level, the total, then each PA Algo rule in its own column,
// the key data as numbers (blue), and then one column per Worry Index parameter showing its points. Nothing is packed into one text cell.
function wideLayout(team, data, now) {
  const part = data[team];
  const everyone = [...part.fired, ...part.notOn.filter((p) => !part.fired.includes(p))];
  const scored = everyone.filter((p) => p.sc && !p.sc.noScore);
  const fd = forecastDay(now); const mUp = upMonths(now);
  // parameter columns: every parameter anyone has, most-used first
  const counts = new Map();
  for (const p of scored) for (const r of p.sc.allParams || []) { if (r.status === 'Information') continue; counts.set(r.key, (counts.get(r.key) || 0) + (r.pts ? 1 : 0)); }
  const paramKeys = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
  // PA Algo rule columns
  const ruleCount = new Map();
  for (const p of part.fired) for (const i of evidenceItems(p.e, p.algo)) ruleCount.set(i.key, (ruleCount.get(i.key) || 0) + 1);
  const ruleKeys = [...ruleCount.keys()].sort((a, b) => ruleCount.get(b) - ruleCount.get(a) || a.localeCompare(b));
  const nrMonths = team === 'Sales' ? ((scored.find((p) => p.sc.extras?.nrMonths) || {}).sc?.extras?.nrMonths || []) : [];
  const dataCols = [
    ['Low RMS days %', (x) => x.rmsLowPct], ['No-email days %', (x) => x.emailNoPct], ['Meeting attendance % of days', (x) => x.meetingAttPct],
    ...(team === 'Trainer' ? [['Utilization, 3-month avg %', (x) => x.util3], ['SC utilization, last month %', (x) => x.scUtilLast]] : []),
    ...nrMonths.flatMap((m, i) => [[`True NR ${m.label} ₹L`, (x) => x.nrMonths?.[i]?.trueL], [`NR before salary & mktg ${m.label} ₹L`, (x) => x.nrMonths?.[i]?.nrL]]),
  ];
  let infoHeads, infoVals;
  if (team === 'Trainer') {
    const { m3, cur } = trainerMonths(now);
    infoHeads = [...m3.map((m) => `Util ${m.name} %`), `Util ${cur.name} % (booked so far)`];
    infoVals = (e) => [...m3.map((m) => utilByMonth(e, m.idx)), utilByMonth(e, cur.idx)];
  } else {
    infoHeads = ['SCs last 30 days', 'Last SC raised', 'True NR last 60 days ₹L (months)', `True NR booked ${mUp} ₹L`, 'Target status (this quarter)'];
    infoVals = (e, p) => { const m = salesFacts(e, now); return [m.sc30, m.lastSc, m.tnr3, m.booked, p.sc.extras?.targetStatus || '']; };
  }
  const lead = ['Employee', 'Emp ID', 'Manager', team === 'Trainer' ? 'Salary tier' : 'Region', 'Tenure (PA Algo band)', 'Level (suggested)', 'Suggested WI today (total)', `Prediction for ${fd} (30 days ahead)`, 'Complete WI today (dashboard, all signals)', 'Also on PA Algo today?', 'PA/PIP', 'PA/PIP from', 'PA/PIP to', 'Country (outside India)'];
  const tailHeads = team === 'Sales' ? ['Peers — same-country True NR comparison', 'NR status'] : [];
  const heads = [...lead, ...infoHeads, ...ruleKeys.map((k) => `PA Algo rule: ${k}`), ...dataCols.map((d) => d[0]), ...paramKeys, ...tailHeads];
  const nLead = lead.length, nInfo = infoHeads.length, nRule = ruleKeys.length, nData = dataCols.length;
  const dataFrom = nLead + nInfo + nRule + 1, paramFrom = dataFrom + nData;
  const FILL = { Negative: 'F8CBAD', Positive: 'E2EFDA', 'Set aside (not counted)': 'D9D9D9' };
  const firedIds = new Set(part.fired.map((p) => p.e.id));
  const mkRow = (p, isFired) => {
    const e = p.e; const x = p.sc.extras || {}; const noScore = p.sc.noScore;
    const items = isFired ? evidenceItems(e, p.algo) : [];
    const byKey = new Map(items.map((i) => [i.key, i.text]));
    const lvl = noScore ? p.level : p.level;
    const values = [e.name, e.id, e.manager || '—', team === 'Trainer' ? (TIER[p.algo.tier] || p.algo.tier || '') : (p.algo.region || '').replace(/^./, (c) => c.toUpperCase()),
      `${tenureText(e, now)} (${p.algo.band})`, lvl, noScore ? '' : p.sc.wi, forecastLabel(p), (e.oldScore ?? e.score) == null ? '' : r1(e.oldScore ?? e.score), isFired || firedIds.has(e.id) ? 'Yes' : 'No', ...paPipCols(e), overseasCountry(e),
      ...infoVals(e, p), ...ruleKeys.map((k) => byKey.get(k) ?? ''), ...dataCols.map((d) => d[1](x) ?? ''), ...paramKeys.map(() => ''),
      ...(team === 'Sales' ? [p.peerNote || '', x.nrStatus || ''] : [])];
    const cells = [{ col: 7, numFmt: '+0.##;-0.##;0' }, ...dataCols.map((_, i) => ({ col: dataFrom + i, fill: 'DDEBF7' }))];
    if (!noScore) for (const r of p.sc.allParams || []) {
      if (r.status === 'Information') continue;
      const col = paramFrom + paramKeys.indexOf(r.key);
      const noData = r.status === 'No data on file' || r.status === 'Not tracked yet';
      values[col - 1] = noData ? 'n/a' : r.pts;
      cells.push({ col, numFmt: '+0.##;-0.##;0', fill: FILL[r.status], note: `${r.name}\n${r.status}${r.value ? '\n' + r.value : ''}` });
    }
    return { values, rowFill: isFired && p.onStatus ? STATUS_FILL[p.onStatus] : null, level: p.level, levelCol: [6, 8], cells };
  };
  const widths = [26, 10, 20, 14, 22, 14, 13, 24, 14, 10, 13, ...infoHeads.map(() => 14), ...ruleKeys.map(() => 42), ...dataCols.map(() => 13), ...paramKeys.map(() => 13), ...tailHeads.map(() => 60)];
  const style = { widths, defaultWidth: 13, centerFrom: dataFrom, freezeCols: 2, headColors: (i) => (i >= dataFrom && i < paramFrom ? '2E75B6' : i >= paramFrom && i < paramFrom + paramKeys.length ? '548235' : null) };
  return { heads, all: everyone.map((p) => mkRow(p, firedIds.has(p.e.id))), fired: part.fired.map((p) => mkRow(p, true)), notOn: part.notOn.map((p) => mkRow(p, false)), style, everyone, nRule, paramCount: paramKeys.length };
}

export async function buildTrainerWorkbook(data) {
  const now = data.now; const t = data.Trainer;
  const d30 = shortDate(t.T30);
  const w = wideLayout('Trainer', data, now);
  return workbook(
    `Trainers — PA Algo today and 30-day Worry Index prediction (as of ${longDate(now)})`,
    `One table. Every active trainer the PA Algo fires for today (same rules as the dashboard's Trainer PA Algo screen; Assistant Technical Managers, maternity cases and resigned employees excluded). Rows are highlighted yellow (PA) or orange (PIP) when a PA/PIP is running today. Everyone else (no running PA/PIP) is scored with the suggested Trainer Worry Index weights today and 30 days before (${d30}). Columns: level and total, then each PA Algo rule, the key numbers (blue), and one green-headed column per Worry Index parameter with the points it gave (hover a points cell for the value behind it; n/a = no data or not tracked).`,
    'People the PA Algo fires for today come first (running PA = yellow, running PIP = orange), then everyone else with the Worry Index prediction. The column "Also on PA Algo today?" tells them apart.',
    w.heads,
    w.all,
    'Utilization = SC + Non-SC hours as on the dashboard. Highlighted = PA/PIP running today. Current-month utilization counts hours already scheduled. The PA Algo rule columns are filled only for people the PA Algo fires for today.',
    w.heads,
    [],
    { title: `2. Prediction — trainers not on a running PA/PIP, suggested Worry Index`, text: 'Levels: High concern = −9 or below, Watch = −4 to −9, OK = above −4. Suggested Trainer weights: utilization over the last 3 completed months — 6 months and over: below 30% −6, 30–40% −3; 2–6 months: below 15% −6, 15–25% −3; first 2 months: not penalised; tech calls converted and polls 0; course marking capped at +5; negative delivery feedback −2 each; manager feedback below average −2; the rest as on the dashboard. Back-test (Mar–Oct 2026, a score every 14 days, PA/PIP within the next 30 days): the suggested score had 35% of the cases that got a PA/PIP on High concern or Watch, against 15% of those that did not. Early-warning list for a manager check-in — not a recommendation to issue a PA or PIP.' },
    { note: 'Suggested score = the sum of these points per trainer, counted from the end of the training month. Levels: High concern = −9 or below, Watch = −9 to −4, OK = above −4. Utilization is judged by tenure.', rows: TRAINER_WEIGHT_ROWS },
    (wb) => addAllParamsSheet(wb, w.everyone),
    { ...w.style, single: true }
  );
}

export async function buildSalesWorkbook(data) {
  const now = data.now; const s = data.Sales;
  const d30 = shortDate(s.T30); const mUp = upMonths(now);
  const w = wideLayout('Sales', data, now);
  return workbook(
    `Sales — PA Algo today and 30-day Worry Index prediction (as of ${longDate(now)})`,
    `One table. Every active salesperson the PA Algo fires for today (same list as the dashboard's Sales PA Algo screen: ASMs and maternity cases excluded). Rows are highlighted yellow (PA) or orange (PIP) when a PA/PIP is running today. Everyone else (no running PA/PIP) is scored with the suggested Worry Index weights today and 30 days before (${d30}). Quarter targets are not used. Columns: level and total, then each PA Algo rule, the key numbers (blue, including True NR and NR before salary and marketing cost), and one green-headed column per Worry Index parameter with the points it gave (hover a points cell for the value behind it; n/a = no data or not tracked).`,
    'People the PA Algo fires for today come first (running PA = yellow, running PIP = orange), then everyone else with the Worry Index prediction. The column "Also on PA Algo today?" tells them apart.',
    w.heads,
    w.all,
    `True NR = NR net of salary and marketing cost. True NR booked = Koenig's True NR for ${mUp}, straight from the API. Highlighted = PA/PIP running today. The PA Algo rule columns are filled only for people the PA Algo fires for today.`,
    w.heads,
    [],
    { title: `2. Prediction — salespeople not on a running PA/PIP, suggested Worry Index`, text: `Levels: High concern = −9 or below, Watch = −6 to −9, OK = above −6. These Sales weights changed on 3 Dec 2026 (zero SCs −15, missed weekly report −10, no target override) and have not been back-tested yet. Target achievement does not override the level. This is an early-warning list for a manager check-in — not a recommendation to issue a PA or PIP.` },
    null,
    (wb) => addAllParamsSheet(wb, w.everyone),
    { ...w.style, single: true }
  );
}

// ---------- assemble + send ----------
// One row per scored person, for the dashboard's stored prediction Worry Index (lib/wiPredictionStore.js).
export function predictionRows(data) {
  const rows = [];
  for (const team of ['Trainer', 'Sales']) for (const p of data[team]?.people || []) {
    if (!p.sc || p.sc.noScore || p.sc.wi == null) continue;
    rows.push({ id: p.e.id, team, score: p.sc.wi, level: p.level, breakdown: breakdownText(p.sc) });
  }
  return rows;
}

export async function buildReports({ now = new Date(), greeting, excludeIds } = {}) {
  const data = await buildReportData({ now, excludeIds });
  const [tw, sw] = await Promise.all([buildTrainerWorkbook(data), buildSalesWorkbook(data)]);
  const stamp = istDateString(now);
  const mk = (email, wbBuf, name) => ({ ...email, attachments: [{ name, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', content: wbBuf.toString('base64') }] });
  return {
    data,
    trainer: mk(buildTrainerEmail(data, { greeting }), tw, `Trainer_PA_Algo_and_Prediction_${stamp}.xlsx`),
    sales: mk(buildSalesEmail(data, { greeting }), sw, `Sales_PA_Algo_and_Prediction_${stamp}.xlsx`),
  };
}

export const REPORT_TO = ['HR@koenig-solutions.com', 'EA@koenig-solutions.com'];

export async function sendPredictionReports({ to = REPORT_TO, cc, prefix = '', greeting, now, store = false } = {}) {
  const { sendMail } = await import('./graphMailer.js');
  const rep = await buildReports({ now, greeting });
  if (store) await savePredictions(getDb(), predictionRows(rep.data), { now: now || new Date() }).catch((err) => console.error('Storing the prediction Worry Index failed:', err.message));
  for (const r of [rep.trainer, rep.sales]) await sendMail({ to, cc, subject: prefix + r.subject, html: r.html, attachments: r.attachments });
  const c = (t) => `${rep.data[t].fired.length} fired, ${rep.data[t].notOn.filter((p) => p.level === 'High concern' || p.level === 'Watch').length} High concern/Watch`;
  return { message: `Sent Trainer (${c('Trainer')}) and Sales (${c('Sales')}) prediction reports to ${[].concat(to).join(', ')}.` };
}

// Wednesday cron entry point (feed "predictionreports").
export async function sendWeeklyPredictionReports() {
  const res = await sendPredictionReports({ store: true });
  return res;
}
export { asOf, levelFor, LEVELS };

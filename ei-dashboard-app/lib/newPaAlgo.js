// NEW PA ALGO — built step by step, SEPARATE from lib/paAlgo.js, the Worry Index and the prediction reports (those stay untouched).
// Pure (no DB, no network). Only read helpers are imported from paAlgo.js.
//
// Step 1 — Trainer condition 1 (HR, "New PA Algo.docx"):
//   Tenure up to 90 days: zero assignments as main trainer (excluding a -ve feedback assignment), trainer < 1.25 lac salary.
//   Tenure up to 45 days: the same, trainer >= 1.25 lac salary.
import { hasCleanAssignment } from './paAlgo.js';

export const SALARY_LINE = 125000;               // 1.25 lac per month (INR)
// Overseas salaries (employee country is not India) come from the Koenig salary API in USD. They are converted to INR with this
// rate before the 1.25 lac split. Rate set by HR on 2026-12-20.
export const USD_TO_INR = 92;
const USD_MAX = 30000; // a "USD" figure this large is not a monthly trainer salary in dollars: treated as already INR and flagged
// -> { inr, note } — INR monthly salary used for the 1.25 lac split, plus a short text for the screen.
// Overseas-based trainers HR confirmed are paid in INR (2026-12-19): Soumik Purkayastha, Shruti Kulshrestha.
const PAID_IN_INR = new Set(['EMP3639', 'EMP2607']);
export function salaryInr(e) {
  if (e.salary == null) return { inr: null, note: null };
  const s = Number(e.salary);
  if (PAID_IN_INR.has(e.id)) return { inr: s, note: 'Overseas-based, paid in INR (HR confirmed)' };
  const overseas = e.country && String(e.country).trim().toLowerCase() !== 'india';
  if (overseas && s < USD_MAX) return { inr: Math.round(s * USD_TO_INR), note: `USD ${s.toLocaleString('en-IN')} × ${USD_TO_INR} = ₹${Math.round(s * USD_TO_INR).toLocaleString('en-IN')}` };
  if (overseas) return { inr: s, note: `Overseas but ${s.toLocaleString('en-IN')} looks like INR — used as is` };
  return { inr: s, note: null };
}
export const isAtm = (e) => /assistant technical manager/i.test(e.designation || '');
export const WINDOW_DAYS = { low: 90, high: 45 }; // tenure window by salary side

const fmtDate = (raw) => {
  const d = raw ? new Date(raw) : null;
  return d && !isNaN(d) ? d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : (raw || '—');
};

// One row per active Trainer still inside their window. status: 'fired' | 'clear' | 'no-data' | 'no-salary-data'
export function computeCondition1(e) {
  const { inr: salary, note: salaryNote } = salaryInr(e);
  if (salary == null) return { status: 'no-salary-data', window: null };
  const high = salary >= SALARY_LINE;
  const window = high ? WINDOW_DAYS.high : WINDOW_DAYS.low;
  const tenure = e.tenure ?? 0;
  const all = e.rcMainAssignmentsDetails || [];
  const neg = new Set((e.negFeedbackDetails || []).map((f) => f.assignmentId));
  const clean = all.filter((a) => !neg.has(a.assignmentId));
  const base = {
    window, salaryLabel: high ? '1.25 lac or more' : 'under 1.25 lac', salaryNote, salaryInr: salary, tenure, daysLeft: Math.max(0, window - tenure),
    total: all.length, clean: clean.length, excluded: all.length - clean.length,
    assignments: all.map((a) => ({ id: a.assignmentId, course: a.courseName || '—', start: fmtDate(a.startDate), negative: neg.has(a.assignmentId) })),
  };
  if (e.rcMainAssignmentsCount == null) return { ...base, status: 'no-data' };
  return { ...base, status: hasCleanAssignment(e.rcMainAssignmentsDetails, e.negFeedbackDetails) ? 'clear' : 'fired' };
}

// Rows for the dashboard: Trainers (not resigned / not past last working day) whose tenure is within their window.
export function newPaAlgoCondition1Rows(employees, todayIso = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)) {
  const out = [];
  for (const e of employees) {
    if (e.team !== 'Trainer' || e.active === false || e.resignedOn) continue;
    if (isAtm(e)) continue; // Assistant Technical Managers are not assessed in the New PA Algo
    if (e.lastWorkingDay && String(e.lastWorkingDay).slice(0, 10) < todayIso) continue;
    const c = computeCondition1(e);
    if (c.status === 'no-salary-data') { if ((e.tenure ?? 0) <= WINDOW_DAYS.low) out.push({ id: e.id, name: e.name, manager: e.manager || '—', doj: e.doj || '—', tenure: e.tenure ?? 0, ...c }); continue; }
    if ((e.tenure ?? 0) > c.window) continue;
    out.push({ id: e.id, name: e.name, manager: e.manager || '—', doj: e.doj || '—', salary: e.salary, ...c });
  }
  return out.sort((a, b) => (a.status === 'fired' ? 0 : 1) - (b.status === 'fired' ? 0 : 1) || a.tenure - b.tenure || a.name.localeCompare(b.name));
}

// ---------- Steps 2 and 3 — Trainer utilization conditions (same measure, different bar and tenure bands) ----------
//   Condition 2 — < 15% utilization in the last 180 days:  under 1.25 lac: 3-6 months;  1.25 lac and up: 45 days-3 months.
//   Condition 3 — < 25% utilization in the last 180 days:  under 1.25 lac: 6-12 months; 1.25 lac and up: 3-5 months.
// "Last 180 days" = the last 6 months (condition 4: last 360 days = 12 months) of synced utilization (the most recent month included, even if still in progress),
// averaged over the months that have data — the same reading the existing PA Algo uses.
const MONTH_DAYS = 30;
const mo = (n) => n * MONTH_DAYS;
export const UTIL_CONDITIONS = {
  c2: { threshold: 15, windowMonths: 6, low: { minDays: mo(3), maxDays: mo(6), label: '3–6 months' }, high: { minDays: 45, maxDays: mo(3), label: '45 days–3 months' } },
  c3: { threshold: 25, windowMonths: 6, low: { minDays: mo(6), maxDays: 365, label: '6–12 months' }, high: { minDays: mo(3), maxDays: mo(5), label: '3–5 months' } },
  // Condition 4 — beyond the bands above: average utilization below 60% over the last 360 days (the last 12 months, or fewer if the person has less data).
  c4: { threshold: 60, windowMonths: 12, low: { minDays: 365, maxDays: Infinity, label: '12 months and above' }, high: { minDays: mo(5), maxDays: Infinity, label: '5 months and above' } },
};

export function computeUtilCondition(e, cfg) {
  const { inr: salary, note: salaryNote } = salaryInr(e);
  if (salary == null) return { status: 'no-salary-data' };
  const high = salary >= SALARY_LINE;
  const band = high ? cfg.high : cfg.low;
  const months = (e.utilMonthlyDetails || []).slice(-cfg.windowMonths);
  const used = months.filter((m) => m.util != null);
  const avg = used.length ? used.reduce((s, m) => s + m.util, 0) / used.length : null;
  const nowKey = `${new Date().toLocaleString('en-US', { month: 'short' })} ${new Date().getFullYear()}`;
  return {
    status: avg == null ? 'no-data' : avg < cfg.threshold ? 'fired' : 'clear',
    salaryLabel: high ? '1.25 lac or more' : 'under 1.25 lac', salaryNote, salaryInr: salary, band, bandLabel: band.label, threshold: cfg.threshold, windowMonths: cfg.windowMonths,
    avg: avg == null ? null : Math.round(avg * 10) / 10, monthsUsed: used.length,
    months: months.map((m) => ({ month: m.month, sc: m.scUtil ?? null, nonSc: m.nonScUtil ?? null, util: m.util ?? null, current: m.month === nowKey })),
  };
}

export function newPaAlgoUtilRows(employees, cfg, todayIso = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)) {
  const out = [];
  const widest = { min: Math.min(cfg.low.minDays, cfg.high.minDays), max: Math.max(cfg.low.maxDays, cfg.high.maxDays) };
  for (const e of employees) {
    if (e.team !== 'Trainer' || e.active === false || e.resignedOn) continue;
    if (isAtm(e)) continue; // Assistant Technical Managers are not assessed in the New PA Algo
    if (e.lastWorkingDay && String(e.lastWorkingDay).slice(0, 10) < todayIso) continue;
    const tenure = e.tenure ?? 0;
    const c = computeUtilCondition(e, cfg);
    const base = { id: e.id, name: e.name, manager: e.manager || '—', doj: e.doj || '—', salary: e.salary, tenure };
    if (c.status === 'no-salary-data') { if (tenure >= widest.min && tenure < widest.max) out.push({ ...base, ...c }); continue; }
    if (tenure < c.band.minDays || tenure >= c.band.maxDays) continue;
    out.push({ ...base, ...c });
  }
  return out.sort((a, b) => (a.status === 'fired' ? 0 : 1) - (b.status === 'fired' ? 0 : 1) || (a.avg ?? 999) - (b.avg ?? 999) || a.name.localeCompare(b.name));
}
export const newPaAlgoCondition2Rows = (employees) => newPaAlgoUtilRows(employees, UTIL_CONDITIONS.c2);
export const newPaAlgoCondition3Rows = (employees) => newPaAlgoUtilRows(employees, UTIL_CONDITIONS.c3);
export const newPaAlgoCondition4Rows = (employees) => newPaAlgoUtilRows(employees, UTIL_CONDITIONS.c4);


// ---------- Step 5 — Sales: NR growth (HR doc, as written) ----------
//   Tenure up to 2 years: acceptable = CONSTANTLY growing NR quarter on quarter.  Tenure over 2 years: NR growing year on year for the same quarter.
// Calendar quarters (Q1 Jan-Mar ... Q4 Oct-Dec), COMPLETED quarters only. Up to 2 years: every completed full quarter since joining (as far back as NR
// history goes) must be higher than the one before it — Needs Review if ANY step did not grow. Over 2 years: the latest completed quarter is compared
// with the same quarter a year earlier. "Growing" = strictly higher NR.
// Both quarters must be complete months with NR on file, and (for quarter on quarter) fully after the person joined.
// Lead-quality file (Good Leads): the NR from SCs on Tier A (good) leads and repeat sales in the latest quarter is shown as information only —
// it does NOT change the result.
const QNAME = (idx) => `Q${(idx % 4) + 1} ${Math.floor(idx / 4)}`;
const qMonths = (qi) => [0, 1, 2].map((k) => `${MON3[(qi % 4) * 3 + k]}-${Math.floor(qi / 4)}`);
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function parseJoin(doj) { const d = doj ? new Date(doj) : null; return d && !isNaN(d) ? d : null; }

// ---- "Lucky" deals (HR, 2026-12-21) ----
// Good Leads file: an SC on a Tier A lead, or a repeat sale, was closed with little effort and is unlikely to repeat. The person's NR is split into
// lucky NR and the rest; for the quarter-on-quarter test lucky NR is credited at LUCKY_CREDIT (50%) — it is real revenue, but not a sign of lasting performance.
// The file covers 2026-06-01 .. 2026-11-30, so the adjusted comparison is only made when BOTH quarters have at least one covered month; a quarter that is only
// part covered (e.g. Q4 with Oct-Nov covered, Dec still running) uses the lucky share of its covered months for the whole quarter.
export const LUCKY_CREDIT = 0.5;
function luckyMonths(name, leadQuality) {
  const out = new Map();
  if (!leadQuality?.scs || !name) return out;
  const nm = String(name).trim().toLowerCase();
  for (const x of leadQuality.scs) {
    if (x.by.toLowerCase() !== nm) continue;
    if (!(x.type === 'Repeat' || (x.type === 'New' && x.tier === 'A'))) continue;
    const d = new Date(x.date + 'T00:00:00Z'); const key = `${MON3[d.getUTCMonth()]}-${d.getUTCFullYear()}`;
    const cur = out.get(key) || { nr: 0, count: 0 }; cur.nr += x.nr; cur.count++; out.set(key, cur);
  }
  return out;
}
function monthCovered(key, leadQuality) {
  const [m, y] = key.split('-'); const mi = MON3.indexOf(m);
  const first = new Date(Date.UTC(+y, mi, 1)), last = new Date(Date.UTC(+y, mi + 1, 0));
  return !!leadQuality && first >= new Date(leadQuality.from) && last <= new Date(leadQuality.through);
}
// -> { nr, covered: n months, luckyNr, share (0..1), adjNr } or null when no month of the quarter is covered / has NR
function quarterLucky(qi, nrMap, lucky, leadQuality) {
  const months = qMonths(qi).filter((k) => nrMap.has(k));
  const cov = months.filter((k) => monthCovered(k, leadQuality));
  const covNr = cov.reduce((t, k) => t + (nrMap.get(k) || 0), 0);
  if (!cov.length || covNr <= 0) return null;
  const luckyNr = cov.reduce((t, k) => t + (lucky.get(k)?.nr || 0), 0);
  const share = Math.min(1, luckyNr / covNr);
  const total = months.reduce((t, k) => t + (nrMap.get(k) || 0), 0);
  return { nr: Math.round(total), covered: cov.length, of: months.length, luckyNr: Math.round(luckyNr), share, adjNr: Math.round(total * (1 - LUCKY_CREDIT * share)) };
}

export function computeSalesGrowth(e, leadQuality, now = new Date(Date.now() + 5.5 * 3600000)) {
  const nr = new Map((e.nrMonthlyDetails || []).map((m) => [m.month, m.nr ?? 0]));
  const have = (qi) => qMonths(qi).every((k) => nr.has(k));
  const sum = (qi) => qMonths(qi).reduce((t, k) => t + (nr.get(k) || 0), 0);
  const curQ = now.getUTCFullYear() * 4 + Math.floor(now.getUTCMonth() / 3);
  // HR (2026-12-21): once the current quarter is almost over (75% of its days gone) it is counted as the LATEST quarter, using NR to date —
  // otherwise the latest completed quarter is used. Applies to quarter on quarter and year on year.
  const qStartMs = Date.UTC(Math.floor(curQ / 4), (curQ % 4) * 3, 1), qEndMs = Date.UTC(Math.floor(curQ / 4), (curQ % 4) * 3 + 3, 1);
  const toDate = (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - qStartMs) / (qEndMs - qStartMs) >= 0.75;
  const latest = toDate ? curQ : curQ - 1;
  const tenure = e.tenure ?? 0;
  const yoy = tenure > 730;
  const cmp = yoy ? latest - 4 : latest - 1;
  const join = parseJoin(e.doj);
  const joinQ = join ? join.getFullYear() * 4 + Math.floor(join.getMonth() / 3) : null;
  const joinedMidQ = join ? (join.getMonth() % 3 !== 0 || join.getDate() > 1) : false;
  const fullQuarterAfterJoin = (qi) => joinQ == null || qi > joinQ || (qi === joinQ && !joinedMidQ);
  const rule = yoy ? 'Year on year (same quarter)' : 'Quarter on quarter';
  const trail = [];
  for (let k = 0; k < (yoy ? 5 : 4); k++) { const qi = latest - k; if (have(qi)) trail.push({ quarter: QNAME(qi), nr: Math.round(sum(qi)), partial: !fullQuarterAfterJoin(qi) }); }
  const qtd = qMonths(curQ).filter((k) => nr.has(k)).reduce((t, k) => t + (nr.get(k) || 0), 0);
  // Quarter-wise series for the chart and table: every quarter with NR on file since joining (up to 6), oldest first, plus the quarter in progress.
  const pctOf = (x, y) => (y > 0 ? Math.round((x / y - 1) * 1000) / 10 : null);
  const quarters = [];
  for (let qi = Math.max(joinQ ?? latest - 5, latest - 5); qi <= curQ; qi++) {
    const inProg = qi === curQ;
    const present = qMonths(qi).filter((k) => nr.has(k)).length;
    if (inProg ? present === 0 : present < 3) continue;
    quarters.push({ idx: qi, quarter: QNAME(qi), nr: Math.round(qMonths(qi).reduce((t, k) => t + (nr.get(k) || 0), 0)), inProgress: inProg, partial: !inProg && !fullQuarterAfterJoin(qi), latest: qi === latest, compared: qi === cmp });
  }
  // Quarters before this person joined (NR history starts Q3 2025): show them as "No data · Joined <date>".
  for (let qi = Math.max(latest - 5, 2025 * 4 + 2); qi <= latest; qi++) {
    if (!quarters.some((x) => x.idx === qi) && joinQ != null && qi <= joinQ) quarters.push({ idx: qi, quarter: QNAME(qi), nr: 0, noData: true, partial: true, joined: e.doj });
  }
  quarters.sort((x, y) => x.idx - y.idx);
  for (const q of quarters) {
    const judge = (o) => (o && !o.partial && !q.partial && !o.inProgress && (!q.inProgress || q.latest) ? { pct: pctOf(q.nr, o.nr), up: q.nr > o.nr } : null);
    q.qoq = judge(quarters.find((x) => x.idx === q.idx - 1));
    q.yoy = judge(quarters.find((x) => x.idx === q.idx - 4));
  }
  const base = { rule, toDate, tenure, yoy, latestLabel: QNAME(latest), compareLabel: QNAME(cmp), trail, quarters, inProgress: { quarter: QNAME(curQ), nr: Math.round(qtd) } };
  if (!have(latest) || !have(cmp)) return { ...base, status: 'no-data', note: `NR for ${QNAME(latest)} and ${QNAME(cmp)} is not on file` };
  if (!fullQuarterAfterJoin(cmp) || !fullQuarterAfterJoin(latest)) return { ...base, status: 'no-data', note: `Joined ${e.doj} — fewer than two full quarters since joining` };
  const a = sum(latest), b = sum(cmp);
  const pct = (x, y) => (y > 0 ? Math.round((x / y - 1) * 1000) / 10 : null);
  const change = pct(a, b);
  // Steps judged: quarter on quarter = every consecutive pair of full quarters since joining; year on year = the one same-quarter pair.
  const steps = [];
  if (yoy) steps.push({ from: QNAME(cmp), to: QNAME(latest), fromNr: Math.round(b), toNr: Math.round(a), change, grew: a > b });
  else {
    let q = latest;
    while (have(q - 1) && fullQuarterAfterJoin(q - 1)) { steps.unshift({ from: QNAME(q - 1), to: QNAME(q), fromNr: Math.round(sum(q - 1)), toNr: Math.round(sum(q)), change: pct(sum(q), sum(q - 1)), grew: sum(q) > sum(q - 1) }); q--; }
  }
  const grewCount = steps.filter((x) => x.grew).length;
  // Tenure up to 2 years (HR, 2026-12-21): judged on the LATEST completed quarter vs the one before it — higher = growth. Earlier steps are shown for context only.
  const lk = luckyMonths(e.name, leadQuality);
  const qa = quarterLucky(latest, nr, lk, leadQuality), qb = quarterLucky(cmp, nr, lk, leadQuality);
  const adjusted = !yoy && qa && qb ? { latestNr: qa.adjNr, compareNr: qb.adjNr, change: pct(qa.adjNr, qb.adjNr), grew: qa.adjNr > qb.adjNr, rawGrew: a > b, latestShare: Math.round(qa.share * 100), compareShare: Math.round(qb.share * 100), latestLucky: qa.luckyNr, compareLucky: qb.luckyNr, latestCovered: `${qa.covered} of ${qa.of} months`, credit: LUCKY_CREDIT } : null;
  const luckyInfo = qa ? { share: Math.round(qa.share * 100), nr: qa.luckyNr, covered: `${qa.covered} of ${qa.of} months`, label: QNAME(latest) } : null;
  const grew = yoy ? grewCount === steps.length : adjusted ? adjusted.grew : a > b;
  // Best-quarter flag: the latest quarter is below 50% of the person's best full quarter since joining.
  let best = null;
  for (const q of quarters) if (!q.noData && !q.partial && !q.inProgress && (!best || q.nr > best.nr)) best = q;
  const bestInfo = !yoy && best && best.nr > 0 ? { quarter: best.quarter, nr: best.nr, ratio: Math.round((a / best.nr) * 100), flag: a / best.nr < 0.5 } : null;
  let streak = 0; for (let i = steps.length - 1; i >= 0 && steps[i].grew; i--) streak++;
  const failed = steps.filter((x) => !x.grew).map((x) => `${x.to} vs ${x.from}`);
  const prior = null;
  return { ...base, status: grew ? 'clear' : 'fired', latestNr: Math.round(a), compareNr: Math.round(b), change, steps, grewCount, stepCount: steps.length, streak, failed, lucky: luckyInfo, adjusted, best: bestInfo };
}

// Tenure up to 6 months: month on month. Every completed calendar month since joining (full months only, as far back as NR history goes) must be
// higher than the month before it — Needs Review if any step did not grow. The month in progress is shown but never judged.
export const MONTHLY_MAX_DAYS = 183;
export function computeSalesMonthly(e, now = new Date(Date.now() + 5.5 * 3600000)) {
  const nr = new Map((e.nrMonthlyDetails || []).map((m) => [m.month, m.nr ?? 0]));
  const mi = (y, m) => y * 12 + m;
  const key = (i) => `${MON3[i % 12]}-${Math.floor(i / 12)}`;
  const name = (i) => `${MON3[i % 12]} ${Math.floor(i / 12)}`;
  const cur = mi(now.getUTCFullYear(), now.getUTCMonth()), latest = cur - 1;
  const join = parseJoin(e.doj);
  const joinI = join ? mi(join.getFullYear(), join.getMonth()) : null;
  const fullAfterJoin = (i) => joinI == null || i > joinI || (i === joinI && join.getDate() === 1);
  const pctOf = (x, y) => (y > 0 ? Math.round((x / y - 1) * 1000) / 10 : null);
  const have = (i) => nr.has(key(i));
  const months = [];
  const firstI = Math.max(cur - 6, 2025 * 12 + 6); // NR history starts Jul 2025
  for (let i = firstI; i <= cur; i++) {
    if (joinI != null && i <= joinI && !fullAfterJoin(i)) { months.push({ idx: i, quarter: name(i), nr: 0, noData: true, partial: true, joined: e.doj }); continue; }
    if (!have(i)) continue;
    months.push({ idx: i, quarter: name(i), nr: Math.round(nr.get(key(i)) || 0), inProgress: i === cur, latest: i === latest, compared: i === latest - 1 });
  }
  for (const m of months) {
    const o = months.find((x) => x.idx === m.idx - 1);
    m.qoq = o && !o.noData && !o.inProgress && !m.inProgress && !m.noData ? { pct: pctOf(m.nr, o.nr), up: m.nr > o.nr } : null;
  }
  const base = { rule: 'Month on month', monthly: true, tenure: e.tenure ?? 0, yoy: false, latestLabel: name(latest), compareLabel: name(latest - 1), trail: [], quarters: months, inProgress: { quarter: name(cur), nr: Math.round(nr.get(key(cur)) || 0) } };
  if (!have(latest) || !have(latest - 1)) return { ...base, status: 'no-data', note: `NR for ${name(latest)} and ${name(latest - 1)} is not on file` };
  if (!fullAfterJoin(latest) || !fullAfterJoin(latest - 1)) return { ...base, status: 'no-data', note: `Joined ${e.doj} — fewer than two full months since joining` };
  const steps = []; let i = latest;
  while (have(i - 1) && fullAfterJoin(i - 1)) { steps.unshift({ from: name(i - 1), to: name(i), change: pctOf(nr.get(key(i)), nr.get(key(i - 1))), grew: (nr.get(key(i)) || 0) > (nr.get(key(i - 1)) || 0) }); i--; }
  const grewCount = steps.filter((x) => x.grew).length;
  const a = Math.round(nr.get(key(latest)) || 0), b = Math.round(nr.get(key(latest - 1)) || 0);
  let streak = 0; for (let k = steps.length - 1; k >= 0 && steps[k].grew; k--) streak++;
  return { ...base, status: grewCount === steps.length ? 'clear' : 'fired', latestNr: a, compareNr: b, change: pctOf(a, b), steps, grewCount, stepCount: steps.length, streak, failed: steps.filter((x) => !x.grew).map((x) => `${x.to} vs ${x.from}`), lucky: null };
}

// People grouped with the Assistant Sales Managers at HR's request, whatever their designation (Kunal Singh is a Regional Manager).
const ASM_EXTRA = new Set(['EMP2318']);
export function newPaAlgoSalesRows(employees, leadQuality, todayIso = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10)) {
  const out = [];
  for (const e of employees) {
    if (e.team !== 'Sales' || e.active === false || e.resignedOn) continue;
    if (e.id === 'EMP84') continue; // Subodh Chaudhary (Group Manager) — removed from the New PA Algo at HR's request
    if (e.lastWorkingDay && String(e.lastWorkingDay).slice(0, 10) < todayIso) continue;
    out.push({ id: e.id, name: e.name, manager: e.manager || '—', doj: e.doj || '—', designation: e.designation || '—', isAsm: /assistant sales manager/i.test(e.designation || '') || ASM_EXTRA.has(e.id), ...((e.tenure ?? 0) <= MONTHLY_MAX_DAYS && !(/assistant sales manager/i.test(e.designation || '') || ASM_EXTRA.has(e.id)) ? computeSalesMonthly(e) : computeSalesGrowth(e, leadQuality)) });
  }
  return out.sort((a, b) => (a.status === 'fired' ? 0 : a.status === 'clear' ? 1 : 2) - (b.status === 'fired' ? 0 : b.status === 'clear' ? 1 : 2) || (a.change ?? 1e9) - (b.change ?? 1e9) || a.name.localeCompare(b.name));
}

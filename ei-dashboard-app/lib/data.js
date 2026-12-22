import { getIsoWeek, isPastWednesdayCheckIn, weekDateRange } from './weekUtils.js';
import { structuredFeedbackRating } from './feedbackStructured.js';
import { F2F_EVENTS } from './f2fAttendees.js';

export const C = { rose: '#F43F5E', amber: '#F59E0B', indigo: '#8B8CF6', teal: '#14B8A6', purple: '#A855F7' };

// Same cutoff as NJ_TRACKING_DAYS in lib/syncRunners.js (kept as a separate
// constant since that one gates which employees get newly INSERTed as NJs,
// while this one is just "is this employee still within the NJ window" for
// display/filtering — same number, different purpose, so not imported from
// there to avoid a syncRunners->data.js dependency for a client component).
export const NJ_TENURE_DAYS = 182;
export const isNewJoiner = (tenureDays) => (tenureDays ?? 0) < NJ_TENURE_DAYS;

// Whether the Worry Index should compute a real score for this employee.
// Previously limited to New Joiners + active PA/PIP cases, because every
// count-based signal (SCs raised, tech calls, audits...) is "since joining"
// or all-time — meaningful over an NJ's first ~6 months, but capable of
// exploding into a nonsensical number over a multi-year veteran's tenure
// (a real case: 1074 SCs raised over 18 years scored +5,370 on a scale that
// only spans -12/+12 — see commit 22087af). Explicitly reopened to score
// everyone regardless of tenure/status; the out-of-range-score risk for
// long-tenured employees is accepted, not fixed.
export const isScoredEmployee = () => true;

export const STATUS = {
  'PIP Issued': { bg: 'rgba(244,63,94,0.12)', color: '#F87171', border: 'rgba(244,63,94,0.3)' },
  'PA Issued': { bg: 'rgba(245,158,11,0.12)', color: '#F59E0B', border: 'rgba(245,158,11,0.3)' },
  'In Progress': { bg: 'rgba(99,102,241,0.12)', color: '#A5A7FA', border: 'rgba(99,102,241,0.3)' },
  Confirmed: { bg: 'rgba(20,184,166,0.12)', color: '#5EEAD4', border: 'rgba(20,184,166,0.3)' },
};

export function band(s) {
  if (s == null) return { label: 'Not scored', color: '#6E7488' };
  if (s <= -4) return { label: 'Critical', color: C.rose };
  if (s <= 0) return { label: 'Low', color: C.amber };
  if (s <= 5) return { label: 'Medium', color: C.indigo };
  return { label: 'Good', color: C.teal };
}

// Real "is this PA/PIP currently inside its own issued_on..review_by
// window" check — same logic as hasOngoingPipWindow in
// lib/weeklyReportRunner.js (Koenig's own is_active flag alone isn't
// enough, since Koenig doesn't auto-close a case just because its review
// date passed). Only meaningful when e.status itself is PA Issued/PIP
// Issued; null otherwise, or if pipHistory has no window actually covering
// today (a lapsed case, even if Koenig still reports the status as issued).
function activePipWindow(e, today = new Date()) {
  if (e.status !== 'PA Issued' && e.status !== 'PIP Issued') return null;
  const wantType = e.status === 'PIP Issued' ? 'PIP' : 'PA';
  const hit = (e.pipHistory || []).find((p) => {
    if (p.type !== wantType) return false;
    const start = p.issuedOn && new Date(p.issuedOn);
    const end = p.reviewBy && new Date(p.reviewBy);
    if (!start || isNaN(start) || !end || isNaN(end)) return false;
    return start <= today && today <= end;
  });
  return hit ? { type: wantType, issuedOn: hit.issuedOn, reviewBy: hit.reviewBy } : null;
}

export function decorate(e) {
  // Status pill only ever shows PA Issued / PIP Issued — In Progress and
  // Confirmed (the "not currently under a formal action" states) render
  // blank instead. Doesn't touch e.status itself, so the Close/Closed
  // action button and the isScoredEmployee/filter logic keyed off the raw
  // status keep working exactly as before.
  const showStatus = e.status === 'PA Issued' || e.status === 'PIP Issued';
  const st = showStatus ? STATUS[e.status] : { bg: 'rgba(255,255,255,0.03)', color: '#6E7488', border: 'rgba(255,255,255,0.08)' };
  const PRED_BAND = { 'High concern': { label: 'High concern', color: C.rose }, Watch: { label: 'Watch', color: C.amber }, OK: { label: 'OK', color: C.teal } };
  const b = (e.predLevel && PRED_BAND[e.predLevel]) || band(e.score);
  const inactive = e.active === false;
  const activeWindow = activePipWindow(e);
  return {
    ...e,
    statusBg: inactive ? 'rgba(255,255,255,0.06)' : st.bg,
    statusColor: inactive ? '#6E7488' : st.color,
    statusBorder: inactive ? 'rgba(255,255,255,0.12)' : st.border,
    statusLabel: inactive ? 'Inactive' : showStatus ? e.status : '',
    bandColor: inactive ? '#6E7488' : b.color,
    bandLabel: inactive ? 'Inactive' : b.label,
    scoreStr: e.score == null ? '—' : (e.score > 0 ? '+' : '') + e.score.toFixed(1),
    short: e.status === 'PIP Issued' ? 'PIP' : e.status === 'PA Issued' ? 'PA' : '—',
    inactive,
    rowStyle: inactive ? { opacity: 0.45, filter: 'grayscale(0.6)' } : undefined,
    // Only set when there's a genuinely active (not lapsed) PA/PIP window —
    // shown under the employee's name on PA Algo/Worry Index so it's clear
    // at a glance they're already under a real, ongoing case.
    activePipRange: activeWindow ? `${activeWindow.type} issued ${activeWindow.issuedOn} · due ${activeWindow.reviewBy}` : null,
  };
}

export const NAV = [
  { label: 'Overview', screen: 'overview', count: '42' },
  { label: 'Sales', screen: 'dept', dept: 'Sales', count: '18' },
  { label: 'Trainer', screen: 'dept', dept: 'Trainer', count: '15' },
  { label: 'PT Team', screen: 'dept', dept: 'PT Team', count: '9' },
  { label: 'FM Team', screen: 'dept', dept: 'FM Team', count: '0' },
  { label: 'Recruitment Team', screen: 'dept', dept: 'Recruitment Team', count: '0' },
  { label: 'PA/PIP tracking', screen: 'papip', count: '0' },
  { label: 'PA Algo', screen: 'paalgo', count: '0' },
  { label: 'New PA Algo', screen: 'newpaalgo', count: '0' },
  { label: 'Worry Index', screen: 'worryindex', count: '42' },
  { label: 'Analysis', screen: 'analysis', count: '0' },
  { label: 'Graph API Calls', screen: 'graphcalls', count: '0' },
  { label: 'Reports', screen: 'reports', count: '2' },
];

export const TITLES = {
  overview: ['Overview', 'God view of every new joiner under Extended Interview'],
  dept: [null, 'Department view · status filters, revenue and feedback columns'],
  papip: ['PA/PIP tracking', 'Active PAs and PIPs, and whether each person has improved or declined since it was issued — tick All records to see every case in this section'],
  paalgo: ['PA Algo', 'Proposed PA/PIP candidacy, not issued — Trainer (salary-tier and delivery-based) or Sales (Net Revenue-based).'],
  newpaalgo: ['New PA Algo', 'Growth-based PA algo, built one condition at a time — separate from the PA Algo above. Preview only: nothing is issued.'],
  worryindex: ['Worry Index', 'How every signal is scored, and where every NJ lands · 2026-W30'],
  analysis: ['Analysis', 'What changed after each appraisal, RnR award, PA and PIP — Sales NR and SCs, Trainer utilization and negative feedback'],
  graphcalls: ['Graph API Calls', "Sales' Teams meetings via Microsoft Graph — join timing and audio/video quality. Not yet feeding the Worry Index."],
  reports: ['Reports', 'Weekly and 15-day reporting'],
};

export const PATHS = (screen, dept) =>
  ({ overview: '/', dept: '/' + dept.toLowerCase().replace(' ', ''), papip: '/papip-detection', paalgo: '/pa-algo', newpaalgo: '/new-pa-algo', worryindex: '/worry-index', analysis: '/analysis', reports: '/reports' }[screen]);

export const NOTES_BY = {
  overview: [
    { tag: 'TOTALS', text: 'Three cards, all clickable. Team chips route straight to that department. Worry distribution and overdue feedback are visible before a single click.' },
    { tag: 'REVIEW QUEUE', text: 'Top 5 NJs ranked PIP → PA → In Progress. Row click opens the full employee record — the only place HR needs to go.' },
    { tag: 'PA / PIP PANEL', text: 'Open cases with review dates, scrollable, always in the corner of the eye.' },
  ],
  dept: [
    { tag: 'STATUS CARDS', text: 'Each card filters the table below. Sales gets zero tech calls, negative audits and zero SC; Trainer gets TBTs, assignments and skills.' },
    { tag: 'TABLE', text: 'Search by name or ID, filter by date of joining. Role-specific columns: net revenue for Sales, utilisation for Trainer.' },
    { tag: 'INLINE ACTIONS', text: 'HR notes save on change, Feedback Alert emails the manager, Mark Closed asks for confirmation before flipping status.' },
  ],
  papip: [
    { tag: 'SUMMARY', text: 'Total cases split into PA and PIP so HR sees escalation load at a glance.' },
    { tag: 'DEPARTMENT TABS', text: 'Each tab carries its own case count and filters the table beneath it.' },
    { tag: 'BREACHES', text: 'The parameters that actually caused the case are shown on the row — no drilling required to know why.' },
  ],
  newpaalgo: [
    { tag: 'STEP 1', text: 'Trainer conditions, one step at a time: (1) zero main-trainer assignments in the first 90/45 days; (2) under 15% utilization in the last 180 days; (3) under 25%; (4) under 60% (12 months); Sales: NR growth (quarter on quarter up to 2 years, year on year after).' },
  ],
  paalgo: [
    { tag: 'TRAINER', text: 'Salary tier (<1.25L, 1.25L-2L, >2L K11) and tenure band set the delivery bar — plus an independent negative-feedback escalation ladder.' },
    { tag: 'SALES', text: 'India-based reps are judged on Net Revenue as a multiple of salary; Overseas reps against a flat NR bar — both tenure-banded.' },
    { tag: 'PROPOSED, NOT ISSUED', text: 'A fired row means this employee\'s numbers meet the PA Algo bar — it does not create or change a real PA/PIP case.' },
    { tag: 'DATA GAPS SHOWN', text: 'Missing payroll or NR/utilization/assignment data is called out separately from a genuine "clear" result.' },
  ],
  worryindex: [
    { tag: 'BANDS', text: 'Critical, Low, Medium and Good come straight from the cumulative credit score for the week.' },
    { tag: 'SIGNAL TABLE', text: 'Every positive and negative signal that feeds the score, with its weight and which teams it applies to.' },
    { tag: 'PER-EMPLOYEE', text: 'Every NJ scored this week, ranked worst to best, with the same band colour used everywhere else in the app.' },
  ],
  reports: [
    { tag: 'AUTOMATIC', text: 'The weekly report fires on a Vercel cron, Monday 09:00 IST, and needs no HR involvement.' },
    { tag: 'ON DEMAND', text: 'The 15-day report is generated per department when HR needs a snapshot for review meetings.' },
    { tag: 'TRACKING', text: 'Every send and response is logged with an AI rating of the response quality.' },
  ],
};

export const CARD_DEFS = {
  Sales: [['Total', 18, C.purple], ['Not to be Monitored', 6, C.teal], ['Under Watch', 7, C.indigo], ['PA Issued', 2, C.amber], ['PIP Issued', 1, C.rose], ['Zero Tech Calls', 3, '#60A5FA'], ['Negative Audits', 2, '#F472B6']],
  Trainer: [['Total', 15, C.purple], ['Not to be Monitored', 5, C.teal], ['Under Watch', 6, C.indigo], ['PA Issued', 1, C.amber], ['PIP Issued', 1, C.rose], ['Zero TBTs Attended', 4, '#60A5FA'], ['< 2 Skills in 15 days', 3, C.teal]],
  'PT Team': [['Total', 9, C.purple], ['Not to be Monitored', 3, C.teal], ['Under Watch', 4, C.indigo], ['PA Issued', 1, C.amber], ['PIP Issued', 0, C.rose], ['Feedback Pending', 2, '#FB923C'], ['Below Satisfactory', 2, '#F472B6']],
  'FM Team': [['Total', 9, C.purple], ['Not to be Monitored', 3, C.teal], ['Under Watch', 4, C.indigo], ['PA Issued', 1, C.amber], ['PIP Issued', 0, C.rose], ['Feedback Pending', 2, '#FB923C'], ['Below Satisfactory', 2, '#F472B6']],
  'Recruitment Team': [['Total', 9, C.purple], ['Not to be Monitored', 3, C.teal], ['Under Watch', 4, C.indigo], ['PA Issued', 1, C.amber], ['PIP Issued', 0, C.rose], ['Feedback Pending', 2, '#FB923C'], ['Below Satisfactory', 2, '#F472B6']],
};
export const STATUS_MAP = { 'PA Issued': 'PA Issued', 'PIP Issued': 'PIP Issued' };
export const METRIC_HEADS = { Sales: ['M1 NR', 'M2 NR', 'M3 NR', 'M4 NR', 'M5 NR', 'M6 NR'], Trainer: ['M1 Util', 'M2 Util', 'M3 Util', 'M4 Util', 'M5 Util', 'M6 Util'], 'PT Team': [], 'FM Team': [], 'Recruitment Team': [] };

export const WORRY_BANDS = [
  { label: 'Critical', color: C.rose, range: 'score ≤ −4', desc: 'PIP review triggered, HR intervenes this week.' },
  { label: 'Low', color: C.amber, range: '−3.5 to 0', desc: 'PA candidate. Manager feedback requested early.' },
  { label: 'Medium', color: C.indigo, range: '+0.5 to +5', desc: 'Under watch, no action needed yet.' },
  { label: 'Good', color: C.teal, range: '> +5', desc: 'On track for confirmation. Not to be monitored.' },
];

// Single source of truth for the Worry Index scoring model. `live: true` means
// a real synced field backs the signal, so it's actually counted in the score;
// `live: false` signals have no data source yet (no weekly-email, HR-incident,
// manager-feedback or polls/KGT tracking built) and are excluded from scoring
// until that plumbing exists — shown in the reference table as "not tracked".
// `hasData` tells apart a genuine, confirmed reading (e.g. 0 tech calls, the
// API really returned none) from a field that was never synced for this NJ
// (null/undefined) — the two look identical as "didn't fire" otherwise, and
// the whole point of tracking this is telling HR which is which.
// Koenig's manager feedback feed has no structured rating field, and mixes
// two different surveys under one endpoint — actual performance feedback
// (sometimes structured, "Discipline : Average; Suitable for the role hired
// for? : Above Average; WFH capable - Below Average"; sometimes plain-
// English prose with no rating keywords at all, e.g. "Improve your meeting
// preparation...") and an unrelated onboarding-formalities checklist that
// isn't performance feedback at all.
//
// scripts/sync-mgrfeedback.mjs has Claude/OpenAI (lib/classifyFeedback.js)
// read every entry and store the verdict as entry.aiRating — 'below' |
// 'satisfactory' | 'above' | 'not-applicable' (onboarding checklist, never
// counted). That's authoritative when present. The literal keyword match
// below only remains as a fallback for entries synced before this existed.
// Returns 'below' | 'satisfactory' | 'above' | null (no signal either way — not-applicable,
// or a blank/unrated entry).
const RATING_ALIAS = { 'below average': 'below average', average: 'average', 'above average': 'above average', below: 'below average', satisfactory: 'average', above: 'above average' };
export function feedbackRating(entry) {
  // A manager's weekly PA/PIP answer (lib/managerPipFeedback.js) is already rated; its free text is not a Koenig-style survey.
  if (entry?.source === 'weekly-pip') return RATING_ALIAS[entry.aiRating] || null;
  // The manager's own per-question picks (lib/feedbackStructured.js) outrank
  // the AI read of the free-text comment, including for entries whose stored
  // aiRating was produced before that rule existed.
  const picked = structuredFeedbackRating(entry);
  if (picked) return picked;
  if (entry?.aiRating) {
    // Stored values are 'below average' | 'average' | 'above average'; the older 'below' | 'satisfactory' | 'above' still read correctly.
    const canon = RATING_ALIAS[entry.aiRating];
    if (canon) return canon;
    return null; // 'not-applicable'
  }
  const text = [entry?.strength, entry?.improvement, entry?.other].filter(Boolean).join(' ').toLowerCase();
  if (!text) return null;
  if (/below average|below satisfactory|unsatisfactory/.test(text)) return 'below average';
  if (/above average|excellent/.test(text)) return 'above average';
  if (/average|satisfactory|good/.test(text)) return 'average';
  return null;
}

// Display for the three categories - shared by every place a rating is shown.
export const FEEDBACK_RATING_UI = {
  'below average': { label: 'Below average', color: '#F87171', border: 'rgba(244,63,94,0.4)', bg: 'rgba(244,63,94,0.06)' },
  'average': { label: 'Average', color: '#A5A7FA', border: 'rgba(139,140,246,0.4)', bg: 'rgba(139,140,246,0.06)' },
  'above average': { label: 'Above average', color: '#5EEAD4', border: 'rgba(20,184,166,0.4)', bg: 'rgba(20,184,166,0.05)' },
};

// `count` is only present on signals backed by a real occurrence count (not
// a one-off boolean/threshold state) — computeSignalReport multiplies pts by
// this count when the signal fires, so 3 negative audits score 3 × -2, not
// a flat -2 regardless of how many happened. Signals without a `count`
// (thresholds like "skills ≥ weeks since joining", or single per-week
// booleans like "zero assignments" / "email overdue") stay flat — there's
// no meaningful "how many times" for those.
export function assignmentsOverlapping(details, since, until) {
  return (details || []).filter((a) => {
    const start = a.startDate ? new Date(a.startDate) : null;
    if (!start || isNaN(start)) return false;
    const endRaw = a.endDate ? new Date(a.endDate) : null;
    const end = endRaw && !isNaN(endRaw) ? endRaw : start;
    if (since && end < since) return false;
    if (until && start > until) return false;
    return true;
  }).length;
}

export function belowSatisfactoryCount(e) {
  return (e.mgrFeedbackDetails || []).filter((f) => feedbackRating(f) === 'below average').length;
}

// Scoring uses only the single most recent applicable feedback entry, not a
// running historical count — mgrFeedbackDetails is already sorted newest-
// first (scripts/sync-mgrfeedback.mjs), so this is just the first entry that
// isn't 'not-applicable' (an onboarding-checklist item, never a real
// performance read). An older 'below' stops counting once a newer entry
// exists, applicable or not — what matters is where they stand now.
export function lastFeedbackIsBelow(e) {
  const latest = (e.mgrFeedbackDetails || []).find((f) => feedbackRating(f) != null);
  return latest ? feedbackRating(latest) === 'below average' : false;
}

// Same rule, scoped to a date window: the newest applicable entry dated
// inside [since, until] (mgrFeedbackDetails is newest-first). null = no
// applicable feedback in the window.
export function latestFeedbackInWindow(e, since, until) {
  return (e.mgrFeedbackDetails || []).find((f) => {
    if (feedbackRating(f) == null) return false;
    if (!since && !until) return true;
    const dt = f.date ? new Date(f.date) : null;
    if (!dt || isNaN(dt)) return false;
    if (since && dt < since) return false;
    if (until && dt > until) return false;
    return true;
  }) || null;
}

// Every week this NJ has been tracked that isn't 'Received' — cumulative,
// not just the current week. The current week only counts once past
// Wednesday 6PM IST (see the signal def below); every earlier week is
// already closed out (effectiveState in lib/queries.js already resolved
// any lingering 'Pending' there to 'Overdue').
export function missedWeeksCount(e) {
  const currentWeek = getIsoWeek(new Date());
  return (e.weeks || []).filter((w) => {
    if (w.state === 'Received') return false;
    return w.week !== currentWeek || isPastWednesdayCheckIn(currentWeek);
  }).length;
}

// Date-window support for the Worry Index screen's Weekly/Monthly/6 Months
// filter. Only signals backed by a per-event dated record (see each
// `countInWindow` below) can honestly be scoped to a window — count-only
// fields like techCallsCount or examPass never had per-occurrence dates
// synced, so there's nothing to filter; computeSignalReport surfaces those
// as status 'not-windowed' rather than silently keeping the all-time count
// under a window label that would misrepresent it.
// Skills dates arrive as "15-Jun-2026", which not every browser's Date parser
// accepts — parsed by hand; everything else (ISO strings, YYYY-MM-DD) goes
// straight to Date.
const MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function parseRecordDate(v) {
  if (!v) return null;
  const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/.exec(String(v));
  const d = m ? new Date(Number(m[3]), MON.indexOf(m[2].toLowerCase()), Number(m[1])) : new Date(v);
  return isNaN(d) ? null : d;
}
// Signed-in F2F attendees by lowercased email -> [{ date, presenter }], one
// entry per event.
const F2F_BY_EMAIL = new Map();
for (const ev of F2F_EVENTS) {
  for (const a of ev.attendees) {
    if (!a.signedIn || !a.email) continue;
    const key = a.email.toLowerCase();
    if (!F2F_BY_EMAIL.has(key)) F2F_BY_EMAIL.set(key, []);
    F2F_BY_EMAIL.get(key).push({ date: ev.date, presenter: !!a.presenter });
  }
}
const f2fRecords = (e) => F2F_BY_EMAIL.get(String(e.email || '').toLowerCase()) || [];
const f2fPresented = (e) => f2fRecords(e).filter((r) => r.presenter);
// Events attended / presented (all time) and the Worry Index points they carry, for the
// "Attended F2F" / "Delivered F2F PPT" filters — points come from the two signals' own weights.
export function f2fSummary(e) {
  const attended = f2fRecords(e).length, presented = f2fPresented(e).length;
  const w = (label) => (SIGNAL_DEFS.find((d) => d.label === label) || {}).pts || 0;
  return { attended, presented, pts: Math.round((attended * w('Attending F2F (if invited)') + presented * w('Delivering PPTs (F2F presenter)')) * 100) / 100 };
}
function countDatedRecords(details, dateField, since, until) {
  return (details || []).filter((d) => {
    const dt = parseRecordDate(d?.[dateField]);
    return dt && dt >= since && (!until || dt <= until);
  }).length;
}
// Same, for records whose relevant date is the first available of several
// (e.g. an exam's result date, else its scheduled date, else when it was
// added), optionally restricted to one result.
function countDatedRecordsBy(details, dateFields, since, until, filter) {
  return (details || []).filter((d) => {
    if (filter && !filter(d)) return false;
    const field = dateFields.find((f) => d?.[f]);
    const dt = field && parseRecordDate(d[field]);
    return dt && dt >= since && (!until || dt <= until);
  }).length;
}
// Whole weeks the employee has been here inside the window — the window's
// length, but never counting time before they joined (tenure is in days).
// Powers the windowed versions of the "per week" pace signals.
// First Graph (Teams) meeting on record — the External meetings signal has no
// data before this date.
const EXTERNAL_MEETINGS_TRACKED_FROM = new Date('2026-09-09T00:00:00+05:30');
function weeksInWindow(e, since, until) {
  const end = until || new Date();
  const joined = new Date(Date.now() - (e.tenure ?? 0) * 86400000);
  const start = since > joined ? since : joined;
  return Math.max(0, Math.floor((end - start) / (7 * 86400000)));
}
// Records dated up to 'now' when no explicit end is given — a call booked for
// next week isn't one this window's employee has attended yet.
const untilOrNow = (until) => until || new Date();

// ---- Low-activity days (RMS / email / meetings) ----------------------------
// scripts/sync-lowactivity.mjs stores, per employee, the working days on which
// each check was low (lib/lowActivity.js). Scoring is by SHARE of working days
// in the chosen window — flagged days out of working days, leaving out
// weekends, approved-leave days and days before joining — so a 1-, 3- or
// 6-month window is judged on the same scale. A check is only judged on the
// days it has data for (email starts later than RMS; meetings from 20 Sep).
const ymd = (d) => d.toISOString().slice(0, 10);
const LOW_ACTIVITY_MIN_DAYS = 5;      // fewer evaluated days than this isn't scored
const LOW_ACTIVITY_CAP = -3;          // RMS + email together can never take off more than this
const rmsLowPts = (s) => (s >= 0.8 ? -2 : s >= 0.6 ? -1 : s >= 0.4 ? -0.5 : 0);
const emailLowPts = (s) => (s >= 0.9 ? -2 : s >= 0.7 ? -1 : s >= 0.5 ? -0.5 : 0);
function lowActivityShare(e, list, key, since, until) {
  const first = e.lowActivityMeta?.from?.[key];
  if (!Array.isArray(list) || !first) return null;
  const yesterday = new Date(Date.now() - 864e5);
  const endDay = ymd(until && until < yesterday ? until : yesterday);
  let startDay = first;
  if (since && ymd(since) > startDay) startDay = ymd(since);
  if (e.tenure != null) { const join = ymd(new Date(Date.now() - e.tenure * 864e5)); if (join > startDay) startDay = join; }
  const leave = new Set(e.lowActivityMeta?.leave || []);
  let total = 0;
  for (let t = new Date(`${startDay}T00:00:00Z`); ymd(t) <= endDay; t = new Date(t.getTime() + 864e5)) {
    const dow = t.getUTCDay();
    if (dow !== 0 && dow !== 6 && !leave.has(ymd(t))) total++;
  }
  const days = list.filter((d) => d >= startDay && d <= endDay && !leave.has(d)).sort();
  return { flagged: days.length, total, days, startDay, endDay };
}
// The flagged dates behind one low-activity signal, for the on-demand "View days" popup.
// which: 'rms' | 'email' | 'meeting'. Same window rules as the score.
export function lowActivityDays(e, which, since, until) {
  const list = which === 'rms' ? e.lowRmsDays : which === 'email' ? e.lowEmailDays : e.lowMeetingDays;
  return lowActivityShare(e, list, which, since, until);
}
function lowActivityPoints(e, since, until) {
  const r = lowActivityShare(e, e.lowRmsDays, 'rms', since, until);
  const m = lowActivityShare(e, e.lowEmailDays, 'email', since, until);
  const rms = r && r.total >= LOW_ACTIVITY_MIN_DAYS ? rmsLowPts(r.flagged / r.total) : 0;
  const email = Math.max(m && m.total >= LOW_ACTIVITY_MIN_DAYS ? emailLowPts(m.flagged / m.total) : 0, LOW_ACTIVITY_CAP - rms);
  return { r, m, rms, email };
}
const lowActivityDetail = (x) => (x && x.total ? `${x.flagged} of ${x.total} working days (${Math.round((x.flagged / x.total) * 100)}%)` : null);

// ---- Trainer "Leave taken" ---------------------------------------------------
// Approved full-day leave on working days in the window, from the same leave feed
// as the low-activity signals (low_activity_meta.leaveCounted — maternity/paternity and
// medical leave over a week are already left out). Points step with the number of days,
// per 30 days: 3-4 = -0.5, 5-7 = -1, 8-10 = -2, 11+ = -3 (the cap). A longer window scales
// the day thresholds (a 90-day window needs 3x the days for the same points); a window
// shorter than 30 days, or no window, is judged on 30 days. Leave days after today don't count.
const LEAVE_STEPS = [[11, -3], [8, -2], [5, -1], [3, -0.5]];
function leaveTakenPoints(e, since, until) {
  const list = e.lowActivityMeta?.leaveCounted;
  if (!Array.isArray(list)) return { days: 0, pts: 0, windowDays: 0 };
  const end = until && until < new Date() ? until : new Date();
  const start = since || new Date(end.getTime() - 30 * 864e5);
  const lo = ymd(start), hi = ymd(end);
  const days = list.filter((d) => d >= lo && d <= hi).length;
  const windowDays = Math.max(1, Math.round((end - start) / 864e5));
  const scale = Math.max(1, windowDays / 30);
  const norm = days / scale;
  const step = LEAVE_STEPS.find(([min]) => norm >= min);
  return { days, pts: step ? step[1] : 0, windowDays };
}


// Same "cumulative, not just current" rule as missedWeeksCount, restricted
// to weeks whose date range (weekUtils.weekDateRange) falls at or after the
// window start — a week is "in the window" if it hadn't fully ended before
// the window began.
export function missedWeeksInWindow(e, since, until) {
  const currentWeek = getIsoWeek(new Date());
  return (e.weeks || []).filter((w) => {
    if (w.state === 'Received') return false;
    if (w.week === currentWeek && !isPastWednesdayCheckIn(currentWeek)) return false;
    const range = weekDateRange(w.week);
    return range.end.getTime() >= since.getTime() && (!until || range.start.getTime() <= until.getTime());
  }).length;
}

export function belowSatisfactoryCountInWindow(e, since, until) {
  return (e.mgrFeedbackDetails || []).filter((f) => {
    if (feedbackRating(f) !== 'below average' || !f.date) return false;
    const dt = new Date(f.date);
    return dt >= since && (!until || dt <= until);
  }).length;
}

// Weekly check-in response quality, scored per response by its AI rating
// (weekly_responses.ai_rating, 1-5 — see lib/rateWeeklyResponse.js) rather
// than a fixed per-unit weight: 5 -> +2, 4 -> +1, 3 -> 0, 2 -> -1, 1 or 0 ->
// -2. Summed across every rated response on file (or within since/until),
// not just the latest — a strong recent week doesn't erase an earlier weak
// one, unlike lastFeedbackIsBelow above.
const RESPONSE_RATING_POINTS = { 5: 2, 4: 1, 3: 0, 2: -1, 1: -2, 0: -2 };
export function weeklyResponseRatingPoints(e, since, until) {
  return (e.weeks || []).reduce((sum, w) => {
    if (w.aiRating == null) return sum;
    if (since || until) {
      const dt = w.receivedAt ? new Date(w.receivedAt) : null;
      if (!dt || isNaN(dt)) return sum;
      if (since && dt < since) return sum;
      if (until && dt > until) return sum;
    }
    return sum + (RESPONSE_RATING_POINTS[w.aiRating] ?? 0);
  }, 0);
}

// PT Team is deliberately NOT tagged onto the Sales-only/Trainer-only
// signals below (Tech calls, SCs raised, Neg. enquiry audit are Sales-only;
// Tech calls converted, TBTs, Skills count, Marking course inhouse, Zero
// assignments, Exams, Negative feedback are Trainer-only) — per HR, PT
// Team's own applicable set is narrower: the 'All'-scoped signals plus just
// Polls participated. Matches the same narrowing already applied to the
// 15-Day Report's PT_COLUMNS (lib/report15Runner.js) and to
// DEPT_MISSING_FILTERS['PT Team'] (empty) in DashboardClient.js — keep all
// three in sync if PT's applicable set ever changes.
// The only signal below with no `countInWindow` is Tech calls converted
// (Trainer; Koenig's feed for it only returns a summary count, no dated list),
// so it can't be scoped to a date window. Under a
// date-windowed view (computeSignalReport's `since` option) they surface as
// status 'not-windowed' rather than quietly keeping their all-time count.
// Tech calls, Polls, Exam pass/fail and Skills now carry per-event dates
// (techCallsDetails, pollsDetails, examDetails, skillsDetails) and window
// like the rest; the "per week" pace signals compare dated records in the
// window to the weeks the employee was actually here during it.
export const SIGNAL_DEFS = [
  // positive, live
  { label: 'Tech calls', teams: 'Sales', pts: 1, live: true,
    hasData: (e) => e.techCallsCount != null,
    fires: (e) => e.techCallsCount > 0,
    count: (e) => e.techCallsCount,
    countInWindow: (e, since, until) => countDatedRecords(e.techCallsDetails, 'startDate', since, untilOrNow(until)) },
  { label: 'Tech calls converted', teams: 'Trainer', pts: 5, live: true,
    hasData: (e) => e.techCallsConverted != null,
    fires: (e) => e.techCallsConverted > 0,
    count: (e) => e.techCallsConverted,
    countInWindow: (e, since, until) => countDatedRecordsBy(e.techCallsConvertedDetails, ['date'], since, until, (c) => c.converted) },
  { label: 'TBTs requested', teams: 'Trainer', pts: 1, live: true,
    hasData: (e) => e.tbtCount != null,
    fires: (e) => e.tbtCount > 0,
    count: (e) => e.tbtCount,
    countInWindow: (e, since, until) => countDatedRecords(e.tbtDetails, 'requestedOn', since, until) },
  // Sourced from Koenig's incident feed (lib/koenigShoddyApi.js) — despite the
  // "shoddy" naming on that module, its positive-nature records are HR
  // incidents logged in the NJ's favor, not specifically about catching
  // someone else's shoddy work. "Shoddy marked by NJ on others" was a mislabel
  // of the same data and has been folded into this signal rather than double-
  // counted separately.
  { label: 'HR incidents (positive)', teams: 'All', pts: 3, live: true,
    hasData: (e) => e.shoddyPosCount != null,
    fires: (e) => e.shoddyPosCount > 0,
    count: (e) => e.shoddyPosCount,
    countInWindow: (e, since, until) => countDatedRecords(e.shoddyPosDetails, 'reportedDate', since, until) },
  // Penalty scales with the shortfall — -0.5 for every week skillsCount
  // trails behind weeks since joining.
  { label: 'Skills count < weeks since joining', teams: 'Trainer', pts: -0.5, live: true,
    hasData: (e) => e.skillsCount != null,
    fires: (e) => { const wks = Math.floor((e.tenure ?? 0) / 7); return wks > 0 && (e.skillsCount ?? 0) < wks; },
    count: (e) => Math.floor((e.tenure ?? 0) / 7) - (e.skillsCount ?? 0),
    // Windowed: skills that became available inside the window vs the weeks
    // the employee was here during it.
    countInWindow: (e, since, until) => Math.max(0, weeksInWindow(e, since, until) - countDatedRecords(e.skillsDetails, 'skillAvailableDate', since, until)) },
  // Mirror bonus — +0.5 for every week skillsCount leads weeks since
  // joining. Equal counts fire neither signal.
  { label: 'Skills count > weeks since joining', teams: 'Trainer', pts: 0.5, live: true,
    hasData: (e) => e.skillsCount != null,
    fires: (e) => { const wks = Math.floor((e.tenure ?? 0) / 7); return wks > 0 && (e.skillsCount ?? 0) > wks; },
    count: (e) => (e.skillsCount ?? 0) - Math.floor((e.tenure ?? 0) / 7),
    countInWindow: (e, since, until) => { const wks = weeksInWindow(e, since, until); return wks > 0 ? Math.max(0, countDatedRecords(e.skillsDetails, 'skillAvailableDate', since, until) - wks) : 0; } },
  // Sourced from the standalone Polls Dashboard API (lib/pollsApi.js), matched
  // by email. Null means that email has no record on the polls dashboard at
  // all — distinct from a confirmed 0 participation count. Excluded from
  // Sales per HR request — Sales tracks engagement via SCs/tech calls instead.
  { label: 'Polls participated', teams: 'Trainer · PT Team', pts: 0.1, live: true,
    hasData: (e) => e.pollsParticipated != null,
    fires: (e) => e.pollsParticipated > 0,
    count: (e) => e.pollsParticipated,
    countInWindow: (e, since, until) => countDatedRecords(e.pollsDetails, 'submittedAt', since, until) },
  { label: 'Marking course inhouse', teams: 'Trainer', pts: 0.5, live: true,
    hasData: (e) => e.inHouseSkillsCount != null,
    fires: (e) => e.inHouseSkillsCount > 0,
    count: (e) => e.inHouseSkillsCount,
    countInWindow: (e, since, until) => countDatedRecords(e.inHouseSkillsDetails, 'markDate', since, until) },
  // Sourced from the standalone Polls Dashboard's KGT (ownership-transfer
  // request) endpoint, matched by emp_code. Null means the polls dashboard
  // has no record for this emp_code at all — distinct from a confirmed 0.
  { label: 'Applied for KGT', teams: 'All', pts: 1, live: true,
    hasData: (e) => e.kgtCount != null,
    fires: (e) => e.kgtCount > 0,
    count: (e) => e.kgtCount,
    countInWindow: (e, since, until) => countDatedRecords(e.kgtDetails, 'submitted_at', since, until) },
  // Sourced from Koenig's "Get Non-RMS Tasks By EmpID" feed (lib/koenigIdeasApi.js)
  // — each task on file for this NJ counts as one improvement idea raised.
  { label: 'Ideas for improvement', teams: 'All', pts: 1, live: true,
    hasData: (e) => e.ideasCount != null,
    fires: (e) => e.ideasCount > 0,
    count: (e) => e.ideasCount,
    countInWindow: (e, since, until) => countDatedRecords(e.ideasDetails, 'createdDateTime', since, until) },
  // Face-to-face events (lib/f2fAttendees.js), matched by email. The sheets
  // list only people who signed in, so there is no "invited but absent" to
  // penalise — attending earns the points, not attending costs nothing. Each
  // event counts once; a presenter earns both signals for that event.
  { label: 'Attending F2F (if invited)', teams: 'All', pts: 1, live: true,
    hasData: (e) => !!e.email,
    fires: (e) => f2fRecords(e).length > 0,
    count: (e) => f2fRecords(e).length,
    countInWindow: (e, since, until) => countDatedRecords(f2fRecords(e), 'date', since, until) },
  { label: 'Delivering PPTs (F2F presenter)', teams: 'All', pts: 0.5, live: true,
    hasData: (e) => !!e.email,
    fires: (e) => f2fPresented(e).length > 0,
    count: (e) => f2fPresented(e).length,
    countInWindow: (e, since, until) => countDatedRecords(f2fPresented(e), 'date', since, until) },
  // negative, live
  // Boolean absence-of-any state, not a count — either they have zero
  // assignments for every week since joining (including future weeks) or
  // they don't.
  { label: 'Zero assignments since joining, including future', teams: 'Trainer', pts: -1, live: true,
    hasData: (e) => e.assignmentsCount != null,
    fires: (e) => (e.tenure ?? 0) >= 14 && !e.assignmentsCount,
    // Windowed: fires (1) when no assignment overlaps [since, until] - an
    // assignment counts if it starts on/before the window's end and ends
    // on/after its start (future-dated ones included, per the signal's name).
    countInWindow: (e, since, until) => ((e.tenure ?? 0) >= 14 && !assignmentsOverlapping(e.assignmentsDetails, since, until) ? 1 : 0) },
  { label: 'Failure in exam', teams: 'Trainer', pts: -5, live: true,
    hasData: (e) => e.examFail != null,
    fires: (e) => e.examFail > 0,
    count: (e) => e.examFail,
    countInWindow: (e, since, until) => countDatedRecordsBy(e.examDetails, ['resultUpdatedOn', 'scheduledOn', 'createdOn'], since, until, (x) => x.result === 'Fail') },
  { label: 'Passed exam', teams: 'Trainer', pts: 1, live: true,
    hasData: (e) => e.examPass != null,
    fires: (e) => e.examPass > 0,
    count: (e) => e.examPass,
    countInWindow: (e, since, until) => countDatedRecordsBy(e.examDetails, ['resultUpdatedOn', 'scheduledOn', 'createdOn'], since, until, (x) => x.result === 'Pass') },
  { label: 'Negative feedback on delivery', teams: 'Trainer', pts: -5, live: true,
    hasData: (e) => e.negFeedback != null,
    fires: (e) => e.negFeedback > 0,
    count: (e) => e.negFeedback,
    countInWindow: (e, since, until) => countDatedRecords(e.negFeedbackDetails, 'feedbackDate', since, until) },
  { label: 'Negative enquiry audit', teams: 'Sales', pts: -5, live: true,
    hasData: (e) => e.negAudits != null,
    fires: (e) => e.negAudits > 0,
    count: (e) => e.negAudits,
    countInWindow: (e, since, until) => countDatedRecords(e.auditRemarks, 'createdOn', since, until) },
  // -0.5 per week short of the 1-call/week pace (same "weeks since joining"
  // math, and same per-week penalty scale, as Trainer's "Skills count <
  // weeks since joining" signal above) — scales with the shortfall.
  { label: 'Tech calls < 1 per week', teams: 'Sales', pts: -0.5, live: true,
    hasData: (e) => e.techCallsCount != null,
    fires: (e) => { const wks = Math.floor((e.tenure ?? 0) / 7); return wks > 0 && (e.techCallsCount ?? 0) < wks; },
    count: (e) => Math.floor((e.tenure ?? 0) / 7) - (e.techCallsCount ?? 0),
    countInWindow: (e, since, until) => Math.max(0, weeksInWindow(e, since, until) - countDatedRecords(e.techCallsDetails, 'startDate', since, untilOrNow(until))) },
  // -5 per week short of the 1-client-meeting/week pace — a separate metric
  // from Tech calls above (externalMeetingsCount, sourced from Graph API
  // Calls' client_emails, not Koenig's tech-call feed), and a heavier
  // per-week penalty since a client meeting is a higher bar than a call.
  // Weeks are counted only from EXTERNAL_MEETINGS_TRACKED_FROM (first Graph
  // meeting on record): before that there is no meeting data, so those weeks
  // must not be scored as "no external meeting".
  { label: 'External meetings < 1 per week', teams: 'Sales', pts: -5, live: true,
    hasData: (e) => e.externalMeetingsCount != null,
    fires: (e) => { const wks = weeksInWindow(e, EXTERNAL_MEETINGS_TRACKED_FROM, null); return wks > 0 && (e.externalMeetingsCount ?? 0) < wks; },
    count: (e) => Math.max(0, weeksInWindow(e, EXTERNAL_MEETINGS_TRACKED_FROM, null) - (e.externalMeetingsCount ?? 0)),
    // Per-meeting start dates (externalMeetingDates, attached from the Graph meetings list by lib/queries.js's attachExternalMeetingDates) —
    // same meetings the Graph API Calls screen lists, counted by date inside the window.
    countInWindow: (e, since, until) => {
      const from = !since || since < EXTERNAL_MEETINGS_TRACKED_FROM ? EXTERNAL_MEETINGS_TRACKED_FROM : since;
      return Math.max(0, weeksInWindow(e, from, until) - countDatedRecords(e.externalMeetingDates || [], 'd', from, untilOrNow(until)));
    } },
  // negative, not yet tracked
  // Cumulative across every week this NJ has been tracked, not just the
  // current one — 2 missed weeks scores 2 × -2, same convention as other
  // count-backed signals (see missedWeeksCount above).
  { label: 'Weekly progress email not received', teams: 'All', pts: -2, live: true,
    hasData: (e) => (e.weeks || []).length > 0,
    fires: (e) => missedWeeksCount(e) > 0,
    count: missedWeeksCount,
    countInWindow: missedWeeksInWindow },
  // Flat -5 if the most recent applicable feedback is 'below' — not a count,
  // since only the latest entry counts at all (see lastFeedbackIsBelow).
  { label: 'Manager feedback below average (last feedback)', teams: 'All', pts: -5, live: true,
    hasData: (e) => e.mgrFeedbackCount != null,
    fires: (e) => lastFeedbackIsBelow(e),
    countInWindow: (e, since, until) => (feedbackRating(latestFeedbackInWindow(e, since, until)) === 'below average' ? 1 : 0),
    // Shown next to the signal so HR sees the actual rating, not just fired/clear.
    detail: (e, since, until) => {
      const latest = latestFeedbackInWindow(e, since, until);
      if (!latest) return since || until ? 'No feedback in window' : 'No rated feedback';
      return `${FEEDBACK_RATING_UI[feedbackRating(latest)].label} · ${latest.date || 'undated'}`;
    } },
  // Variable weight, not a fixed per-unit pts — computeTotal (not
  // fires/count) drives this one; see weeklyResponseRatingPoints. `pts`
  // here is only a representative reference value for the legend/report.
  { label: 'Weekly response quality (AI rating)', teams: 'All', pts: -2, live: true,
    weightLabel: '+2 to −2', weightNote: '5★ +2 · 4★ +1 · 3★ 0 · 2★ −1 · 1★ −2 (per response)',
    hasData: (e) => (e.weeks || []).some((w) => w.aiRating != null),
    computeTotal: weeklyResponseRatingPoints },
  // Low-activity days — see lowActivityShare above. RMS and email are scored on
  // the share of working days flagged; meetings are shown only (0 points) because
  // nearly half of all days have no meeting, so it can't tell people apart yet.
  { label: 'Low RMS activity (under 5 clicks a day)', teams: 'All', pts: -2, live: true,
    weightLabel: '0 to −2', weightNote: 'Share of working days with under 5 RMS clicks: 40% −0.5 · 60% −1 · 80% −2',
    legendWeight: '0 to −2', legendBasis: 'share of working days with under 5 RMS clicks: 40% −0.5 · 60% −1 · 80% −2',
    hasData: (e) => Array.isArray(e.lowRmsDays),
    computeTotal: (e, since, until) => lowActivityPoints(e, since, until).rms,
    detail: (e, since, until) => lowActivityDetail(lowActivityPoints(e, since, until).r) },
  { label: 'No emails sent (low email activity)', teams: 'All', pts: -2, live: true,
    weightLabel: '0 to −2', weightNote: 'Share of working days with no email sent: 50% −0.5 · 70% −1 · 90% −2 (RMS + email capped at −3)',
    legendWeight: '0 to −2', legendBasis: 'share of working days with no email sent: 50% −0.5 · 70% −1 · 90% −2 (RMS + email capped at −3)',
    hasData: (e) => Array.isArray(e.lowEmailDays),
    computeTotal: (e, since, until) => lowActivityPoints(e, since, until).email,
    detail: (e, since, until) => lowActivityDetail(lowActivityPoints(e, since, until).m) },
  { label: 'Leave taken (approved working days)', teams: 'Trainer', pts: -3, live: true,
    weightLabel: '0 to −3', weightNote: 'Approved leave working days per 30 days: 3–4 −0.5 · 5–7 −1 · 8–10 −2 · 11+ −3. Maternity/paternity and medical leave over 7 days are not counted. Longer windows scale the days.',
    legendWeight: '0 to −3', legendBasis: 'approved leave working days per 30 days: 3–4 −0.5 · 5–7 −1 · 8–10 −2 · 11+ −3 (maternity and long medical leave not counted)',
    hasData: (e) => Array.isArray(e.lowActivityMeta?.leaveCounted),
    computeTotal: (e, since, until) => leaveTakenPoints(e, since, until).pts,
    detail: (e, since, until) => { const x = leaveTakenPoints(e, since, until); return `${x.days} leave day${x.days === 1 ? '' : 's'} in the last ${x.windowDays} days`; } },
  { label: 'Days with no meeting attended', teams: 'All', pts: 0, live: true,
    weightLabel: 'shown only', weightNote: 'Working days with no Teams meeting (tracked from 20 Sep 2026). No points for now.',
    legendWeight: '0', legendBasis: 'shown only, no points (tracked from 20 Sep 2026)',
    hasData: (e) => Array.isArray(e.lowMeetingDays),
    fires: (e) => (e.lowMeetingDays || []).length > 0,
    count: (e) => (e.lowMeetingDays || []).length,
    countInWindow: (e, since, until) => lowActivityShare(e, e.lowMeetingDays, 'meeting', since, until)?.flagged || 0,
    detail: (e, since, until) => lowActivityDetail(lowActivityShare(e, e.lowMeetingDays, 'meeting', since, until)) },
  { label: 'Audio / video not OK in meetings', teams: 'All', pts: -1, live: false, hasData: () => false, fires: () => false },
  { label: 'Weekly email shows less progress', teams: 'All', pts: -2, live: false, hasData: () => false, fires: () => false },
  { label: 'Not on time for meetings', teams: 'All', pts: -2, live: false, hasData: () => false, fires: () => false },
];

function fmtPts(n) {
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  return sign + (Math.abs(n) % 1 === 0 ? Math.abs(n).toFixed(0) : Math.abs(n).toFixed(1));
}
function weightClass(n) {
  const a = Math.abs(n);
  return a <= 0.5 ? 'minor' : a === 1 ? 'average' : 'major';
}
export function appliesToTeam(teams, team) {
  // FM / Recruitment follow PT Team's applicable set.
  if (team === 'FM Team' || team === 'Recruitment Team') team = 'PT Team';
  return teams === 'All' || teams.split(' · ').includes(team);
}

// computeTotal signals (Weekly response quality) window themselves via
// since/until, same as a real countInWindow, so they count as "windowed"
// too — otherwise they'd wrongly show "not dated" under any window filter.
export const POS_SIGNALS = SIGNAL_DEFS.filter((d) => d.pts > 0).map((d) => ({ label: d.label, teams: d.teams, w: d.weightLabel || fmtPts(d.pts), note: d.weightNote, live: d.live, windowed: !!(d.countInWindow || d.computeTotal) }));
export const NEG_SIGNALS = SIGNAL_DEFS.filter((d) => d.pts < 0).map((d) => ({ label: d.label, teams: d.teams, w: d.weightLabel || fmtPts(d.pts), note: d.weightNote, live: d.live, windowed: !!(d.countInWindow || d.computeTotal) }));

// Every parameter that applies to this employee's team, whichever way it
// landed — this is the "each and every parameter" view, not just the ones
// that fired. status is one of:
//   'fired'         — condition true for the active window — counts toward the score
//   'clear'         — has data for the active window, condition false — a confirmed non-event
//   'no-data'       — live signal, but this employee has no synced value for it at all
//   'not-tracked'   — no data source exists for this signal at all
//   'not-windowed'  — a date window is active but this signal has no per-event
//                     dates to filter by (see the note above SIGNAL_DEFS) —
//                     excluded from the windowed score rather than silently
//                     kept at its all-time value
//
// `opts.since`, when passed, scopes fired/count to d.countInWindow(e, since)
// instead of d.fires(e)/d.count(e) — see SIGNAL_DEFS for which signals
// support this. Omitting it (the default) is the original all-time
// behavior, unchanged — every existing caller that doesn't pass opts (e.g.
// lib/queries.js's getEmployees) computes exactly as before.
export function computeSignalReport(e, { since, until } = {}) {
  return SIGNAL_DEFS
    .filter((d) => appliesToTeam(d.teams, e.team))
    .map((d) => {
      // Variable-weight signal (e.g. Weekly response quality) — computeTotal
      // returns the actual total directly, not a per-unit weight to
      // multiply by a count, and it windows itself (since/until passed
      // straight through), so there's no separate 'not-windowed' state.
      if (d.computeTotal) {
        if (!d.hasData(e)) return { label: d.label, pts: d.pts, ptsStr: fmtPts(d.pts), weight: weightClass(d.pts), status: 'no-data', count: null };
        const total = d.computeTotal(e, since, until);
        const status = total !== 0 ? 'fired' : 'clear';
        return { label: d.label, pts: total, ptsStr: fmtPts(total), weight: weightClass(total || d.pts), status, count: null, detail: d.detail ? d.detail(e, since, until) : null };
      }
      let status, count = null;
      if (!d.live) {
        status = 'not-tracked';
      } else if (!d.hasData(e)) {
        status = 'no-data';
      } else if (since && !d.countInWindow) {
        status = 'not-windowed';
      } else if (since) {
        count = d.countInWindow(e, since, until);
        status = count > 0 ? 'fired' : 'clear';
      } else {
        status = d.fires(e) ? 'fired' : 'clear';
      }
      // Occurrence count multiplies the per-unit pts (3 negative audits score
      // 3 × -2, not a flat -2) — weight classification stays keyed to the
      // per-unit severity in d.pts, not the multiplied total.
      if (status === 'fired' && count == null && d.count) count = d.count(e);
      if (status !== 'fired') count = null;
      const pts = count ? Math.round(d.pts * count * 100) / 100 : d.pts;
      return { label: d.label, pts, ptsStr: fmtPts(pts), weight: weightClass(d.pts), status, count, detail: d.detail && d.hasData(e) ? d.detail(e, since, until) : null };
    });
}
// Only fired signals feed the actual score.
export function computeWorrySignals(e, opts) {
  return computeSignalReport(e, opts).filter((s) => s.status === 'fired');
}
export function computeWorryScore(signals) {
  return Math.round(signals.reduce((sum, s) => sum + s.pts, 0) * 10) / 10;
}
export function trendNoteFor(signals, windowPhrase = 'this week') {
  if (!signals.length) return 'No live signals recorded yet — score reflects only tracked data sources.';
  const pos = signals.filter((s) => s.pts > 0).length;
  const neg = signals.filter((s) => s.pts < 0).length;
  const parts = [];
  if (pos) parts.push(`${pos} positive`);
  if (neg) parts.push(`${neg} negative`);
  return `${parts.join(', ')} signal${signals.length > 1 ? 's' : ''} ${windowPhrase}.`;
}

// Worry Index date-window presets for the dashboard's filter. 'All time'
// (days: null) is the original/default scoring behavior — every signal
// counted since joining. days converts to a `since` Date for
// computeSignalReport; signals without a countInWindow show as
// 'not-windowed' rather than falling back to their all-time count.
export const WORRY_WINDOWS = [
  { key: 'all', label: 'All time', days: null, trendPhrase: 'in total' },
  { key: 'weekly', label: 'Weekly', days: 7, trendPhrase: 'this week' },
  { key: 'monthly', label: 'Monthly', days: 30, trendPhrase: 'this month' },
  { key: '3month', label: '3 Months', days: 91, trendPhrase: 'in the last 3 months' },
  { key: '6month', label: '6 Months', days: 182, trendPhrase: 'in the last 6 months' },
];
export function windowSince(days) {
  return days ? new Date(Date.now() - days * 86400000) : null;
}
export const LOOP = [
  { when: 'MON 09:00', title: 'Progress email goes out', text: 'Every active NJ gets two role-specific questions. Cron-fired, no HR action.' },
  { when: 'MON–EOD', title: 'NJ responds', text: 'Response saved to the DB and forwarded to the HR inbox. No response by EOD applies an auto shoddy.' },
  { when: 'ON SUBMIT', title: 'Acknowledgement sent', text: 'NJ receives confirmation, manager is CC-ed so nothing happens in the dark.' },
  { when: 'WEEK END', title: "Manager rates the week", text: 'Feedback link asks for a rating plus any incomplete commitments.' },
  { when: 'CONTINUOUS', title: 'Worry Index recalculates', text: 'AI classifies response and feedback quality; credit points update the band and trend.' },
];
// hint1/hint2 are placeholder text shown greyed-out inside the empty answer
// box on the public response form — not real content, just a per-team nudge
// on what a good answer looks like.
export const NJ_QUESTIONS = [
  { team: 'Sales', color: '#A5A7FA',
    q1: 'What were your achievements of last week?', hint1: 'Briefly share your key achievements, wins, or progress from last week.',
    q2: 'How do you plan to increase your pipeline this week?', hint2: 'Share the key activities you will focus on to drive your pipeline and performance.',
    q3: 'Are you maintaining an experiment sheet? If yes, please attach it.', hint3: 'Choose Yes or No. If Yes, attach the sheet so it goes out with your response.' },
  { team: 'Trainer', color: '#D8B4FE',
    q1: 'What course did you upgrade to last week?', hint1: 'Briefly share the course or skill you upgraded to and how it went.',
    q2: 'Which course will you upgrade this week? Any other action to improve your utilization?', hint2: 'Share which course or skill you plan to upgrade this week, and any other action you will take to improve your utilization.',
    q3: 'Are you maintaining an experiment sheet? If yes, please attach it.', hint3: 'Choose Yes or No. If Yes, attach the sheet so it goes out with your response.' },
  { team: 'PT Team', color: '#5EEAD4',
    q1: 'What did you accomplish last week? Any action taken to improve your common index?', hint1: 'Briefly share your key accomplishments, wins, or progress, and any action you took to improve your common index.',
    q2: 'Which work will you spend time on this week?', hint2: 'Share the key activities you will focus on this week.',
    q3: 'Are you maintaining an experiment sheet? If yes, please attach it.', hint3: 'Choose Yes or No. If Yes, attach the sheet so it goes out with your response.' },
  { team: 'FM Team', color: '#FCD34D',
    q1: 'What did you accomplish last week?', hint1: 'Briefly share your key accomplishments, wins, or progress.',
    q2: 'Which work will you spend time on this week?', hint2: 'Share the key activities you will focus on this week.' },
  { team: 'Recruitment Team', color: '#F9A8D4',
    q1: 'What did you accomplish last week?', hint1: 'Briefly share your key accomplishments, wins, or progress.',
    q2: 'Which work will you spend time on this week?', hint2: 'Share the key activities you will focus on this week.' },
];
// Managers get their own check-in questions instead of their team's NJ set:
// ASMs (Assistant Sales Managers), DMs (the Assistant Technical Managers on the
// Trainer team) and PT Team managers. Matched on the Koenig designation.
const MANAGER_HINTS = {
  hint1: 'Briefly share your key achievements, initiatives, or challenges from last week.',
  hint2: 'Share the priorities you will focus on next week.',
};
export const MANAGER_QUESTIONS = {
  asm: { ...MANAGER_HINTS,
    q1: 'What were your key achievements, initiatives, or challenges of last week?',
    q2: 'What are your key priorities for next week?',
    q3: 'Are you maintaining any experiment sheet? If Yes, kindly attach.' },
  dm: { ...MANAGER_HINTS,
    q1: 'What were your key achievements, initiatives, or challenges of last week?',
    q2: 'What are your key priorities for next week?',
    q3: 'Are you maintaining any experiment sheet? If Yes, kindly attach.' },
  ptm: { ...MANAGER_HINTS,
    hint1: 'Share your key achievements and challenges from last week, and the actions you took to improve processes, efficiency, or outcomes.',
    q1: 'What were your key achievements and challenges of last week, and what actions did you take to improve processes, efficiency, or overall outcomes?',
    q2: 'What are your key priorities for next week?',
    q3: 'Are you maintaining any experiment sheet? If yes, kindly attach.' },
};
export function managerRoleFor(emp) {
  const d = String(emp?.designation || '').trim().toLowerCase();
  if (emp?.team === 'Sales' && d === 'assistant sales manager') return 'asm';
  if (emp?.team === 'Trainer' && d === 'assistant technical manager') return 'dm';
  if (emp?.team === 'PT Team' && d.includes('manager')) return 'ptm';
  return null;
}
// The question set an employee is sent: their manager-role set, else their team's.
export function questionsForEmployee(emp, questionsByTeam) {
  const role = managerRoleFor(emp);
  return (role && MANAGER_QUESTIONS[role]) || questionsByTeam.get(emp.team) || null;
}
export const STACK = [
  { k: 'Framework', v: 'Next.js 16.2.2 · App Router' },
  { k: 'Database', v: 'Turso (LibSQL)' },
  { k: 'Email', v: 'MS Graph API · client credentials' },
  { k: 'Hosting', v: 'Vercel · serverless + cron' },
  { k: 'Sources', v: 'RMS · PMS' },
  { k: 'Access', v: 'Internal · HR team only' },
];
export const TABLES = [
  { name: 'employees', note: 'Master record, status, DOJ, manager', color: '#A5A7FA' },
  { name: 'manager_feedback', note: 'd30 / d60 / d90 + AI quality', color: '#A5A7FA' },
  { name: 'pip_status', note: 'PA or PIP, issued and due date', color: '#F87171' },
  { name: 'hr_incidents', note: 'Positive and negative incidents', color: '#F59E0B' },
  { name: 'weekly_responses', note: 'New · questions, answers, AI rating', color: '#5EEAD4' },
  { name: 'trainer_assignments', note: 'Delivery and client feedback', color: '#D8B4FE' },
  { name: 'trainer_skills', note: 'Courses marked, duplicates flagged', color: '#D8B4FE' },
  { name: 'common_index_scores / _summary', note: 'New · weekly points, band, trend', color: '#5EEAD4' },
];
export const ENDPOINTS = [
  { m: 'GET', p: '/api/overview', color: '#5EEAD4' },
  { m: 'GET', p: '/api/employees?category=', color: '#5EEAD4' },
  { m: 'POST', p: '/api/sync', color: '#F59E0B' },
  { m: 'POST', p: '/api/feedback-alert', color: '#F59E0B' },
  { m: 'POST', p: '/api/weekly-report', color: '#F59E0B' },
  { m: 'POST', p: '/api/weekly-response', color: '#F59E0B' },
  { m: 'GET', p: '/api/common-index/summary', color: '#5EEAD4' },
  { m: 'GET', p: '/api/cron/weekly-report', color: '#5EEAD4' },
];

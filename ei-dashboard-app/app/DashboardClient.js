'use client';
import { useState, useEffect, Fragment } from 'react';
import { useRouter } from 'next/navigation';
import {
  STATUS, decorate, band, isNewJoiner, NAV, TITLES, PATHS, METRIC_HEADS,
  WORRY_BANDS, POS_SIGNALS, NEG_SIGNALS, NJ_QUESTIONS, appliesToTeam, feedbackRating, FEEDBACK_RATING_UI,
  computeSignalReport, computeWorryScore, trendNoteFor, WORRY_WINDOWS, windowSince, lowActivityDays, f2fSummary,
} from '../lib/data';
import { csmSeasonalImpact, consolidate } from '../lib/csmSeasonal';
import { computeEventImpact, latestRealAppraisal, blankReason, latestPipEvent, displayDateToIso, rnrAwardDate, ANALYSIS_METRICS, EXTRA_INDEX_METRICS, INDEX_FIELDS, appraisalWindow, metricSeries, linearTrend, appraisalPosition } from '../lib/analysis';
import { JOB_LABELS } from '../lib/jobLabels';
import { F2F_EVENTS } from '../lib/f2fAttendees';
import { RNR_WINNERS } from '../lib/rnrWinners';
import { PAST_ML } from '../lib/pastMl';
import { maternityNow, addMaternityLeaves } from '../lib/maternity';
import { TRAINER_SALARY_TIERS, SALES_REGIONS, TARGET_QUARTERS, quarterMonthKeys, formatTenure } from '../lib/paAlgo';
import { quarterTargetFor } from '../lib/quarterTarget';
import { computePaPipProgress } from '../lib/paPipProgress';
import { draftToHtml } from '../lib/emailDraft';
import { buildPerformanceSummary, MIN_DAYS_IN_QUARTER, isRecalled, BELOW_PCT, REMINDER_DAY, HR_ADDRESS, formatInr, summarySubject, reminderSubject, summaryEmailHtml } from '../lib/performanceSummary';
import { getManagerEmail } from '../lib/managerDirectory';
import { VIDEO_MIN_MEETINGS_TO_SHOW } from '../lib/videoRules';
import { isTrainingMeetingSubject } from '../lib/meetingFilters';

// ATM external meetings are short client calls: scheduled slot of at most 1.5 hours (+5 min grace).
const EXTERNAL_MAX_MINUTES = 95;
// ATM meeting with an outside attendee that is a short client call (not classroom/training, <= 1.5 h slot).
const atmIsExternal = (m) => (m.clientEmails || []).length > 0 && !isTrainingMeetingSubject(m.subject) && (new Date(m.scheduledEnd) - new Date(m.scheduledStart)) / 60000 <= EXTERNAL_MAX_MINUTES;
const card = { border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 16 };

// Newest-first ordering for every dated list on the dashboard. The feeds carry dates in several shapes
// (ISO '2026-11-05T16:21:12', '15 Nov 2026', '03-Aug-2026', '19-Jun-2026 16:12 PM'), so one parser reads them all.
// Entries with no readable date go last; ties keep their original order. Returns a new array.
const MON_IDX = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
function dateMs(v) {
  if (v == null || v === '') return NaN;
  if (v instanceof Date) return v.getTime();
  const str = String(v).trim();
  const m = /^(\d{1,2})[\s-]([A-Za-z]{3})[A-Za-z]*[\s-](\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(str);
  if (m) return Date.UTC(+m[3], MON_IDX[m[2].toLowerCase()], +m[1], +(m[4] || 0), +(m[5] || 0));
  const t = Date.parse(str);
  return Number.isFinite(t) ? t : NaN;
}
// 'Q3 2026' -> sortable number (year, then quarter)
const quarterRank = (label) => { const m = /Q(\d)\s+(\d{4})/.exec(String(label)); return m ? Number(m[2]) * 10 + Number(m[1]) : 0; };
const newestFirst = (list, ...keys) => {
  const key = (x) => { for (const k of keys) { const t = dateMs(typeof k === 'function' ? k(x) : x?.[k]); if (Number.isFinite(t)) return t; } return -Infinity; };
  return (list || []).map((x, i) => [x, i, key(x)]).sort((a, b) => (b[2] - a[2]) || (a[1] - b[1])).map((r) => r[0]);
};

// "Without X" quick filters — every department table + Worry Index screen
// can multi-select these on top of the existing status/search filters. Not
// applied to fields that mean something different at zero (e.g. neg. audits
// or shoddy — zero there is good news, not a coverage gap worth searching
// for), only to the "did this NJ engage with X at all" signals.
const COMMON_MISSING_FILTERS = [
  // F2F (face-to-face) events — with one of these on, the rows also show the person's F2F score.
  { key: 'f2fAttended', label: 'Attended F2F', test: (e) => f2fSummary(e).attended > 0 },
  { key: 'f2fPresented', label: 'Delivered F2F PPT', test: (e) => f2fSummary(e).presented > 0 },
  { key: 'mgrFeedback', label: 'Without Mgr Feedback', test: (e) => !(e.mgrFeedbackCount > 0) },
  { key: 'polls', label: 'Without Polls', test: (e) => !(e.pollsParticipated > 0) },
  { key: 'kgt', label: 'Without KGT', test: (e) => !(e.kgtCount > 0) },
  { key: 'ideas', label: 'Without Ideas for Improvement', test: (e) => !(e.ideasCount > 0) },
  { key: 'withShoddy', label: 'With Shoddy Log', test: (e) => (e.shoddyNegCount > 0 || e.shoddyPosCount > 0) },
];
const DEPT_MISSING_FILTERS = {
  Sales: [
    { key: 'techCalls', label: 'Without Tech Calls', test: (e) => !(e.techCallsCount > 0) },
    { key: 'externalMeetings', label: 'Without External Meetings', test: (e) => !(e.externalMeetingsCount > 0) },
    { key: 'scRaised', label: 'Without SCs Raised', test: (e) => !(e.scRaised > 0) },
    // scDetails carries a dated record per SC (see syncSc) — unlike scRaised
    // above (any SC ever, within the 2-year sync lookback), this flags reps
    // who've gone quiet lately even if they have older SCs on file.
    { key: 'noScRecent', label: 'No SC within 30 days', test: (e) => !(e.scDetails || []).some((s) => Date.now() - new Date(s.createdOn).getTime() <= 30 * 86400000) },
    // techCallsCount has no per-call dates (see koenigTechCallApi.js — Koenig
    // only returns one all-time summary row per rep), so "in 1 year" can't be
    // a rolling window like the SC filter above. Gated on tenure >= 365 so it
    // only fires once a full year has actually elapsed — otherwise it'd be
    // identical to "Without Tech Calls" for every NJ under a year old.
    { key: 'zeroTechCallsYear', label: 'Zero Tech Calls in 1 Year', test: (e) => (e.tenure ?? 0) >= 365 && !(e.techCallsCount > 0) },
    { key: 'withNegAudits', label: 'With Neg. Audits', test: (e) => e.negAudits > 0 },
  ],
  Trainer: [
    { key: 'exams', label: 'Without Exams', test: (e) => !(e.examPass > 0) },
    { key: 'assignments', label: 'Without Assignments', test: (e) => !(e.assignmentsCount > 0) },
    { key: 'skills', label: 'Without Skills', test: (e) => !(e.skillsCount > 0) },
    { key: 'inHouseSkills', label: 'Without In-House Skills', test: (e) => !(e.inHouseSkillsCount > 0) },
    { key: 'techCallsConverted', label: 'Without Tech Calls Converted', test: (e) => !(e.techCallsConverted > 0) },
    { key: 'tbt', label: 'Without TBTs', test: (e) => !(e.tbtCount > 0) },
    { key: 'withNegFeedback', label: 'With Neg. Feedback', test: (e) => e.negFeedback > 0 },
  ],
  'PT Team': [],
  'FM Team': [],
  'Recruitment Team': [],
};
function missingFiltersFor(dept) {
  return [...(dept ? DEPT_MISSING_FILTERS[dept] || [] : []), ...COMMON_MISSING_FILTERS];
}

// Shared Close/Alert actions — used by the Dept table's row chips and by
// EmployeeModal, so both stay in sync with the same fetch/confirm/refresh
// behavior instead of duplicating it.
function useEmployeeActions() {
  const router = useRouter();
  const [pending, setPending] = useState(null); // `${action}:${id}` while a request is in flight

  const closeEmployee = async (emp, { onDone } = {}) => {
    if (pending) return;
    if (!window.confirm(`Mark ${emp.name} as closed (Not to be Monitored)?`)) return;
    setPending(`close:${emp.id}`);
    try {
      const res = await fetch(`/api/employees/${emp.id}/close`, { method: 'POST' });
      const json = await res.json();
      if (!json.ok) { window.alert(`Failed: ${json.error}`); return; }
      router.refresh();
      onDone?.();
    } catch (err) {
      window.alert(`Failed: ${err.message}`);
    } finally {
      setPending(null);
    }
  };

  // Clicking "Alert" opens a preview (below) where HR picks a PA or PIP, a
  // deadline, and which tracked parameters to cite, then "Save" is what
  // confirmSendAlert actually calls — it sends the email and flips the
  // employee's status to match (PA Issued / PIP Issued).
  const [alertTarget, setAlertTarget] = useState(null);
  const [alertOnDone, setAlertOnDone] = useState(null);

  const openAlertPreview = (emp, { onDone } = {}) => {
    if (!emp.email) { window.alert('No email on file for this employee.'); return; }
    setAlertTarget(emp);
    setAlertOnDone(() => onDone || null);
  };

  const confirmSendAlert = async ({ signals, metric, pipType, deadline, draft, testMode }) => {
    const emp = alertTarget;
    if (!emp || pending) return;
    setPending(`alert:${emp.id}`);
    try {
      const res = await fetch(`/api/employees/${emp.id}/alert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: emp.name, email: emp.email, managerEmail: emp.managerEmail, score: emp.scoreStr, bandLabel: emp.bandLabel, signals, metric, pipType, deadline, draft, testMode }),
      });
      const json = await res.json();
      window.alert(json.ok
        ? (testMode ? `Test email sent to ${TEST_RECIPIENTS_LABEL}${json.threaded ? ' as a reply in the earlier test thread' : ''} — ${emp.name}'s status was not changed.` : `${pipType} saved and alert email sent${json.threaded ? ' as a reply in the previous PA/PIP email thread' : ''}. ${json.rms?.ok === false ? `\n\n⚠ RMS was NOT updated (${json.rms.error}).\nThe email went out and the record is saved here, but it is not in RMS yet. It is flagged "Not in RMS" on the PA/PIP tracking screen — use Retry there.` : '\n\nAlso posted to RMS.'}`)
        : `Failed: ${json.error}`);
      if (json.ok) {
        setAlertTarget(null);
        alertOnDone?.();
        router.refresh();
      }
    } catch (err) {
      window.alert(`Failed: ${err.message}`);
    } finally {
      setPending(null);
    }
  };

  const alertModal = alertTarget && (
    <AlertPreviewModal
      emp={alertTarget}
      pending={pending === `alert:${alertTarget.id}`}
      onClose={() => setAlertTarget(null)}
      onSend={confirmSendAlert}
    />
  );

  return { pending, closeEmployee, openAlertPreview, alertModal };
}

const PIP_TYPES = {
  PA: { code: 'PA', label: 'Performance Alert (PA)' },
  PIP: { code: 'PIP', label: 'Performance Improvement Plan (PIP)' },
};
// Fixed test-mode recipient — see AlertPreviewModal's testMode. Must match
// TEST_RECIPIENTS in app/api/employees/[id]/alert/route.js.
const TEST_RECIPIENTS = ['samridhi.chugh@koenig-solutions.com', 'Rashi.oberoi@koenig-solutions.com'];
const TEST_RECIPIENTS_LABEL = TEST_RECIPIENTS.join(' and ');

// Plain-text starting draft for the editable body (AlertPreviewModal) — the
// ENTIRE email, greeting through sign-off, not just the concerns section.
// Regenerated from the checklist/deadline whenever either changes, until
// the user starts editing by hand. Deliberately plain text, not HTML: HR
// edits this directly in a textarea, so no markup to fight with; the route
// converts it to HTML (escape + newline -> <br/>) only at send time.
// Turns one checked parameter into a full sentence for the email, so the
// employee reads what actually happened ("No SCs were raised in the last 30
// days") rather than a label with a bare Yes/No or number next to it.
// `s` is a signalReport row (or one of the extra rows built in
// AlertPreviewModal); `emp` supplies the raw figures where the row only
// carries a shortfall.
// Negative feedback on delivery from the last month only (calendar month back from today), not the all-time total.
const NEG_MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function negFeedbackLastMonth(emp) {
  const since = new Date(); since.setHours(0, 0, 0, 0); since.setMonth(since.getMonth() - 1);
  return (emp?.negFeedbackDetails || []).filter((f) => {
    const m = /^(\d{1,2})-([A-Za-z]{3})-(\d{4})/.exec(String(f.feedbackDate || ''));
    const d = m ? new Date(Number(m[3]), NEG_MONTHS.indexOf(m[2].toLowerCase()), Number(m[1])) : new Date(f.feedbackDate);
    return !Number.isNaN(d.getTime()) && d >= since;
  });
}
function signalSentence(s, emp) {
  const pl = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const n = s.count;
  const fired = s.status === 'fired';
  switch (s.label) {
    case 'SCs raised in last 30 days': {
      const c = s.scRecent;
      return c === 0 ? 'No student cards (SCs) were raised in the last 30 days.' : `Only ${pl(c, 'student card (SC) was', 'student cards (SCs) were')} raised in the last 30 days.`;
    }
    case 'Zero assignments since joining, including future':
      return fired ? 'You have no assignments on record since joining, including any scheduled for the coming weeks.' : 'You have assignments on record, including upcoming ones.';
    case 'Manager feedback below average (last feedback)': {
      // detail is "<rating> · <date>" (see SIGNAL_DEFS)
      const [rating, date] = String(s.detail || '').split(' · ');
      const when = date && date !== 'undated' ? ` dated ${date}` : '';
      if (fired) return `Your last manager feedback${when} was rated below average.`;
      return rating ? `Your last manager feedback${when} was rated: ${rating}.` : 'No rated manager feedback is on record.';
    }
    case 'Negative enquiry audit':
      return fired ? `${pl(n, 'negative enquiry audit has', 'negative enquiry audits have')} been recorded against you.` : 'No negative enquiry audits have been recorded.';
    case 'Negative feedback on delivery':
      {
        // Only the last month's negative feedback, each with its assignment ID.
        const recent = negFeedbackLastMonth(emp);
        const ids = [...new Set(recent.map((f) => f.assignmentId).filter(Boolean).map(String))];
        const idText = ids.length ? ` (assignment ID${ids.length === 1 ? '' : 's'} ${ids.join(', ')})` : '';
        return recent.length ? `${pl(recent.length, 'negative feedback was', 'negative feedbacks were')} received on your training delivery in the last month${idText}.` : 'No negative feedback has been received on your delivery in the last month.';
      }
    case 'Failure in exam':
      return fired ? `You have ${pl(n, 'exam failure', 'exam failures')} on record.` : 'You have no exam failures on record.';
    case 'Passed exam':
      return fired ? `You have passed ${pl(n, 'exam', 'exams')}.` : 'You have not passed any exam yet.';
    case 'Tech calls < 1 per week': {
      const wks = Math.floor((emp?.tenure ?? 0) / 7);
      const done = emp?.techCallsCount ?? 0;
      return fired ? `Only ${pl(done, 'tech call was', 'tech calls were')} made in ${pl(wks, 'week', 'weeks')} since joining, against the expected pace of at least 1 per week.` : `Tech calls are on the expected pace of 1 per week (${done} made).`;
    }
    case 'External meetings < 1 per week':
      return fired ? `External client meetings are behind the expected pace of 1 per week, short by ${pl(n, 'week', 'weeks')}.` : 'External client meetings are on the expected pace of 1 per week.';
    case 'Skills count < weeks since joining': {
      const wks = Math.floor((emp?.tenure ?? 0) / 7);
      const done = emp?.skillsCount ?? 0;
      return fired ? `Only ${pl(done, 'skill is', 'skills are')} on record against ${pl(wks, 'week', 'weeks')} since joining; the expected pace is 1 skill per week.` : `Your skills count is on the expected pace of 1 per week (${done}).`;
    }
    case 'Weekly progress email not received':
      return fired ? `Your weekly progress email was not received for ${pl(n, 'week', 'weeks')}.` : 'Your weekly progress emails have been received on time.';
    case 'Weekly response quality (AI rating)':
      return fired ? (s.pts < 0 ? 'The quality of your weekly progress responses has been rated low.' : 'Your weekly progress responses have been rated well.') : 'Your weekly responses have been rated average.';
    case 'Low RMS activity (under 5 clicks a day)':
      return fired ? `Your RMS activity has been low${s.detail ? ` (${s.detail})` : ''}: several working days had under 5 clicks.` : 'Your RMS activity has been adequate.';
    case 'No emails sent (low email activity)':
      return fired ? `Your email activity has been low${s.detail ? ` (${s.detail})` : ''}: several working days had no email sent.` : 'Your email activity has been adequate.';
    default:
      break;
  }
  if (s.isTarget) return `${s.label}: ${s.text}.`;
  if (fired && n != null) return `${s.label}: ${n}.`;
  if (fired) return `${s.label}.`;
  return `${s.label}: none on record.`;
}

function autoDraftText(name, chosenSignals, chosenMetric, deadlineStr) {
  const lines = [`Hi ${name},`, '', 'This is to formally bring to your attention certain performance related concerns that require immediate attention.', '', 'The following concerns have been noted:'];
  if (chosenSignals.length) {
    for (const s of chosenSignals) lines.push(`- ${s.sentence || `${s.label}: ${s.value}`}`);
  } else {
    lines.push('None selected.');
  }
  if (chosenMetric) {
    // m.value (metric1-6) already comes pre-formatted for display — "₹12.3L"
    // for Sales NR, "72%" for Trainer utilization — so it's used as-is here,
    // not re-prefixed with ₹ (that would double it up into "₹₹12.3L").
    lines.push('', `${chosenMetric.label}:`);
    for (const m of chosenMetric.months) {
      lines.push(`${m.head}: ${m.value ?? '—'}`);
    }
  }
  lines.push(
    '',
    'You are expected to demonstrate immediate and sustained improvement in the above areas.',
    `The required improvement is expected to be demonstrated by ${deadlineStr || '[Deadline Date]'}.`,
    '',
    'Your performance will be reviewed during this period, and further action may be taken based on the outcome of the review.',
    '',
    'Regards,',
    'Team HR',
  );
  return lines.join('\n');
}
// Employee name is appended at render time (pipSubject below) — must match
// pipSubject in app/api/employees/[id]/alert/route.js.
const PIP_SUBJECT_LABEL = { PA: 'Performance Alert', PIP: 'Performance Improvement Plan' };
function pipSubject(pipType, name) {
  return `${PIP_SUBJECT_LABEL[pipType]} - ${name}`;
}

function AlertPreviewModal({ emp, pending, onClose, onSend }) {
  // Every actually-tracked parameter for this employee's team, not just the
  // ones that fired — a Sales rep with zero SCs raised should still see "SCs
  // raised" in the list (status 'clear'). Signals with no synced data at all
  // ('no-data'/'not-tracked') are left out entirely rather than shown as a
  // greyed-out row — there's nothing real to report on those yet.
  const all = emp.signalReport.filter((s) => s.status === 'fired' || s.status === 'clear');
  // Real occurrence counts, not index/points deltas — HR wants "3 negative
  // audits" in the email, not "-15". Boolean-only signals (no count fn, e.g.
  // "Zero assignments since joining") fall back to Yes/No since there's no
  // number to show.
  const displayVal = (s) => (s.isMetric ? 'Table' : s.isTarget ? s.text : s.label === 'Negative feedback on delivery' ? String(negFeedbackLastMonth(emp).length) : s.status === 'fired' ? (s.count != null ? String(s.count) : 'Yes') : '0');
  // Reflects the employee's actual monthly figures rather than a scored
  // pass/fail signal — treated as just another checkbox row (pre-checked) so
  // HR can drop it from the email like any other parameter, but rendered as
  // its own table in the email rather than folded into the bullet list.
  // Sales sees NR (currency), Trainer sees Utilization; PT/other teams get
  // nothing here since neither metric applies to them.
  const monthHeads = METRIC_HEADS[emp.team];
  // employees.doj is a display string like "19 May 25" / "07 Sept 26".
  const joinMatch = /^\d{1,2}\s+([A-Za-z]{3})[A-Za-z]*\s+(\d{2,4})$/.exec(String(emp.doj || '').trim());
  const joinMon = joinMatch ? ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(joinMatch[1].toLowerCase()) : -1;
  const joinMonthIdx = joinMon >= 0 ? (Number(joinMatch[2]) < 100 ? 2000 + Number(joinMatch[2]) : Number(joinMatch[2])) * 12 + joinMon : null;
  const metric = (emp.team === 'Sales' || emp.team === 'Trainer') && monthHeads
    ? { label: emp.team === 'Sales' ? 'Month-wise NR' : 'Month-wise Utilization',
        isCurrency: emp.team === 'Sales',
        // M1..M6 are the trailing 6 calendar months ending with the current
        // one (see lastSixMonths in lib/syncRunners.js) — label with the real
        // month ("Apr 26") instead of "M1 NR" for the email.
        // Months before the person joined are left out, and so is the joining
        // month itself — the first month of tenure is excluded, same as the
        // before/after analysis. A 4-month employee gets a 3-month table, not 6
        // columns with blanks.
        months: monthHeads.map((h, i) => {
          const d = new Date(new Date().getFullYear(), new Date().getMonth() - (monthHeads.length - 1 - i), 1);
          const head = `${d.toLocaleString('en-US', { month: 'short' })} ${String(d.getFullYear()).slice(2)}`;
          return { head, value: emp.v?.[i] ?? '—', idx: d.getFullYear() * 12 + d.getMonth() };
        }).filter((m) => joinMonthIdx == null || m.idx > joinMonthIdx),
        isMetric: true }
    : null;
  // CSM targets: achievement of the current and the previous calendar quarter,
  // worked out exactly as on the PA Algo screen (quarterTargetFor). Offered as
  // opt-in rows, like the month-wise table. A quarter with no target on file is
  // left out.
  const targetItems = emp.team === 'Sales' ? (() => {
    const now = new Date();
    const qNum = Math.floor(now.getMonth() / 3) + 1;
    const cur = { name: `Q${qNum}`, year: now.getFullYear() };
    const prev = qNum === 1 ? { name: 'Q4', year: cur.year - 1 } : { name: `Q${qNum - 1}`, year: cur.year };
    return [[cur, 'current quarter'], [prev, 'previous quarter']].map(([q, which]) => {
      const t = quarterTargetFor(emp, 'nr', q);
      if (!t || t.unavailable || !t.targetLabel) return null;
      return { label: `Target achievement — ${which} (${q.name} ${q.year})`, text: `${t.nrLabel} of ${t.targetLabel} target (${t.pct})`, isTarget: true };
    }).filter(Boolean);
  })() : [];
  // No month left after the exclusions (joined this month) — no table to offer.
  const metricShown = metric?.months.length ? metric : null;
  // Sales: SCs (student cards) raised in the last 30 days, from the dated
  // scDetails records. Informational row, same as the target rows; pre-ticked
  // only when it is zero, i.e. the "low SCs" case HR is alerting about.
  const scItems = emp.team === 'Sales' ? (() => {
    const n = (emp.scDetails || []).filter((s) => Date.now() - new Date(s.createdOn).getTime() <= 30 * 86400000).length;
    return [{ label: 'SCs raised in last 30 days', text: String(n), isTarget: true, scRecent: n }];
  })() : [];
  const items = [...all, ...scItems, ...targetItems, ...(metricShown ? [metricShown] : [])];
  // Negative signals that actually fired are why this NJ is being alerted in
  // the first place — pre-checked, same as the month-wise metric.
  // Everything else is available to add for context, but off by default.
  const [selected, setSelected] = useState(() => {
    // Only fired negative signals start ticked; the month-wise table and the
    // CSM target rows are included only when HR ticks them.
    return new Set([
      ...all.filter((x) => x.status === 'fired' && x.pts < 0 && !(x.label === 'Negative feedback on delivery' && !negFeedbackLastMonth(emp).length)).map((x) => x.label),
      ...scItems.filter((x) => x.scRecent === 0).map((x) => x.label),
    ]);
  });
  const toggle = (label) => setSelected((prev) => {
    const next = new Set(prev);
    next.has(label) ? next.delete(label) : next.add(label);
    return next;
  });
  const chosenItems = items.filter((s) => selected.has(s.label));
  const chosenSignals = chosenItems.filter((s) => !s.isMetric).map((s) => ({ label: s.label, value: displayVal(s), sentence: signalSentence(s, emp) }));
  const chosenMetric = chosenItems.find((s) => s.isMetric) || null;

  // Issuing a PA or PIP is what actually triggers this alert — HR picks one,
  // then a deadline, before Save is enabled. Selecting either also flips the
  // employee's dashboard status to match (see confirmSendAlert in
  // useEmployeeActions). The PIP API call that will push this to RMS isn't
  // available yet — Save only sends the email + updates status for now.
  const [pipType, setPipType] = useState(null);
  const [deadline, setDeadline] = useState('');
  const deadlineStr = deadline ? new Date(deadline + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '';
  const canSave = !!pipType && !!deadline;
  // The actual email body — HR edits this directly rather than a separate
  // note tacked onto a read-only preview. Auto-populated from the checked
  // parameters above (autoDraftText) and kept in sync with checklist
  // changes UNTIL the user types in it by hand (draftEdited) — after that,
  // their edits are authoritative and checklist changes no longer overwrite
  // them; "reset to auto-generated" opts back into auto-sync.
  const autoDraft = autoDraftText(emp.name, chosenSignals, chosenMetric, deadlineStr);
  const [draft, setDraft] = useState(autoDraft);
  const [draftEdited, setDraftEdited] = useState(false);
  useEffect(() => {
    if (!draftEdited) setDraft(autoDraft);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoDraft, draftEdited]);
  const ccLine = ['HR@koenig-solutions.com', emp.managerEmail].filter(Boolean).join(', ');
  // Lets HR safely verify the actual send (subject/body/formatting, real
  // Graph delivery) before ever issuing for real — redirects the whole
  // email to TEST_RECIPIENTS only (no HR/manager CC) and the route skips
  // updating employees.status entirely, so no real record is touched.
  const [testMode, setTestMode] = useState(false);

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 70 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — alert preview</div>
            <div style={{ fontSize: 12, color: testMode ? '#F59E0B' : '#6E7488', marginTop: 3 }}>
              {testMode
                ? `TEST MODE — from HR@koenig-solutions.com to ${TEST_RECIPIENTS_LABEL} only. No HR/manager CC, no status change, nothing sent to ${emp.name}.`
                : <>Worry Index {emp.scoreStr} · {emp.bandLabel} · from HR@koenig-solutions.com · to {emp.email}, Cc {ccLine}{!emp.managerEmail && ' (no manager email resolved — see lib/managerDirectory.js)'}</>}
            </div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 10 }}>Select parameters to include</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {items.map((s) => (
                <label key={s.label} style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 10, padding: '9px 12px' }}>
                  <input type="checkbox" checked={selected.has(s.label)} onChange={() => toggle(s.label)} style={{ width: 15, height: 15, flex: 'none' }} />
                  <span style={{ flex: 1, fontSize: 13, color: '#C7CBDA' }}>{s.label}</span>
                  <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: s.isMetric || s.isTarget ? '#8A90A8' : s.status === 'fired' ? (s.pts < 0 ? '#F87171' : '#5EEAD4') : '#8A90A8' }}>{displayVal(s)}</span>
                </label>
              ))}
              {!items.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No tracked parameters for this team yet.</div>}
            </div>
          </div>
          <div>
            <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 10 }}>Issue as</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {Object.values(PIP_TYPES).map((t) => (
                <div key={t.code} onClick={() => setPipType(t.code)} style={{ flex: 1, cursor: 'pointer', textAlign: 'center', border: `1px solid ${pipType === t.code ? 'rgba(244,63,94,0.5)' : 'rgba(255,255,255,0.1)'}`, background: pipType === t.code ? 'rgba(244,63,94,0.14)' : 'rgba(255,255,255,0.02)', color: pipType === t.code ? '#F87171' : '#9BA1B8', borderRadius: 10, padding: '10px 12px', fontSize: 12.5, fontWeight: pipType === t.code ? 600 : 400 }}>
                  {t.label}
                </div>
              ))}
            </div>
          </div>
          {pipType && (
            <div>
              <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 10 }}>Deadline date</div>
              <input
                type="date"
                value={deadline}
                onChange={(ev) => setDeadline(ev.target.value)}
                style={{ width: '100%', border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none', colorScheme: 'dark' }}
              />
            </div>
          )}
          <div>
            <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Email draft (editable)</span>
              {draftEdited && (
                <span onClick={() => setDraftEdited(false)} style={{ textTransform: 'none', letterSpacing: 0, color: '#A5A7FA', cursor: 'pointer', fontWeight: 400 }}>
                  Reset to auto-generated
                </span>
              )}
            </div>
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 12, padding: 18, background: 'rgba(255,255,255,0.02)' }}>
              <p style={{ margin: '0 0 12px', fontSize: 11.5, color: '#5C6178' }}>Subject: {pipType ? pipSubject(pipType, emp.name) : '[choose PA or PIP above]'}</p>
              <textarea
                value={draft}
                onChange={(ev) => { setDraft(ev.target.value); setDraftEdited(true); }}
                rows={14}
                style={{ width: '100%', border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(0,0,0,0.15)', borderRadius: 8, padding: '12px 14px', fontSize: 13, color: '#C7CBDA', outline: 'none', resize: 'vertical', fontFamily: 'inherit', lineHeight: 1.6 }}
              />
              <div style={{ fontSize: 11, color: '#5C6178', marginTop: 8 }}>
                Blank line = new paragraph · a line starting with "- " = bullet list · a "Label:" line followed by "Key: value" lines = a table (like Month-wise NR/Utilization below)
              </div>
            </div>
          </div>
          <div>
            <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 10 }}>How this will actually look</div>
            <div
              style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 12, padding: 20, background: '#ffffff', color: '#1a1a1a', fontSize: 14, lineHeight: 1.6, fontFamily: 'system-ui,Segoe UI,Roboto,sans-serif' }}
              dangerouslySetInnerHTML={{ __html: draftToHtml(draft) }}
            />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 10, cursor: 'pointer', border: `1px solid ${testMode ? 'rgba(245,158,11,0.45)' : 'rgba(255,255,255,0.09)'}`, background: testMode ? 'rgba(245,158,11,0.1)' : 'rgba(255,255,255,0.02)', borderRadius: 10, padding: '9px 12px' }}>
            <input type="checkbox" checked={testMode} onChange={(ev) => setTestMode(ev.target.checked)} style={{ width: 15, height: 15, flex: 'none' }} />
            <span style={{ fontSize: 12.5, color: testMode ? '#F59E0B' : '#9BA1B8' }}>Test mode — send only to {TEST_RECIPIENTS_LABEL}, don't touch this employee's status</span>
          </label>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <span onClick={onClose} className="hoverbtn" style={{ border: '1px solid rgba(255,255,255,0.12)', color: '#C7CBDA', borderRadius: 8, padding: '8px 16px', fontSize: 13, cursor: 'pointer' }}>Cancel</span>
            <span
              onClick={() => canSave && !pending && onSend({ signals: chosenSignals, metric: chosenMetric ? { label: chosenMetric.label, months: chosenMetric.months, isCurrency: chosenMetric.isCurrency } : null, pipType, deadline, draft, testMode })}
              className="hoverbtn"
              style={{ border: `1px solid ${testMode ? 'rgba(245,158,11,0.5)' : 'rgba(244,63,94,0.45)'}`, color: testMode ? '#F59E0B' : '#F87171', borderRadius: 8, padding: '8px 16px', fontSize: 13, cursor: (pending || !canSave) ? 'default' : 'pointer', opacity: (pending || !canSave) ? 0.5 : 1 }}
            >
              {pending ? 'Sending…' : testMode ? `Send test to ${TEST_RECIPIENTS_LABEL}` : 'Save'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function IncludeInactiveToggle({ value, onChange, label = 'Include inactives' }) {
  return (
    <div onClick={() => onChange(!value)} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, border: `1px solid ${value ? 'rgba(99,102,241,0.45)' : 'rgba(255,255,255,0.1)'}`, background: value ? 'rgba(99,102,241,0.14)' : 'rgba(255,255,255,0.03)', color: value ? '#FFFFFF' : '#9BA1B8', borderRadius: 10, padding: '10px 14px', fontSize: 13, flex: 'none' }}>
      <span style={{ width: 14, height: 14, borderRadius: 4, border: `1px solid ${value ? '#A5A7FA' : 'rgba(255,255,255,0.25)'}`, background: value ? '#6366F1' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#fff' }}>{value ? '✓' : ''}</span>
      {label}
    </div>
  );
}

// New Joiners (tenure < NJ_TENURE_DAYS) vs every tracked employee in this
// dept, including PA/PIP cases that have aged past the NJ window — those
// two populations were only ever visually distinguishable by scanning
// "day X of 180" per row. Defaults to New Joiners only, since that's this
// dashboard's original/primary scope; toggling off broadens to everyone.
function NrModeToggle({ value, onChange }) {
  const opt = (key, label) => (
    <span onClick={() => onChange(key)} style={{ cursor: 'pointer', padding: '10px 12px', fontSize: 12.5, whiteSpace: 'nowrap', background: value === key ? 'rgba(99,102,241,0.22)' : 'transparent', color: value === key ? '#FFFFFF' : '#9BA1B8' }}>{label}</span>
  );
  return (
    <div title="True NR = net of salary and marketing cost (old NR API). NR = before salary and marketing cost." style={{ display: 'flex', alignItems: 'center', border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, overflow: 'hidden' }}>
      {opt('nr', 'NR (before salary & mktg cost)')}
      {opt('true', 'True NR')}
    </div>
  );
}

// Koenig index scores (CSM / Trainer / ASM). The APIs only return the current
// score, so the monthly history behind these is saved from Nov 2026.
const INDEX_LABELS = { csmIndex: 'CSM Index', trainerIndex: 'Trainer Index', asmIndex: 'ASM Index', dmIndex: 'DM Index', commonIndex: 'Common Index' };
// Which indexes apply to an employee: their team's own index, plus ASM / DM / Common wherever data exists.
const indexKeysFor = (emp) => [
  ...(emp?.team === 'Sales' ? ['csmIndex'] : []),
  ...(emp?.team === 'Trainer' ? ['trainerIndex'] : []),
  ...(emp?.asmIndexDetails?.length ? ['asmIndex'] : []),
  ...(emp?.dmIndexDetails?.length ? ['dmIndex'] : []),
  ...(emp?.commonIndexDetails?.length ? ['commonIndex'] : []),
];
const indexRows = (emp, key) => [...(emp?.[INDEX_FIELDS[key]] || [])].reverse();
const scoreColor = (n) => (n < 0 ? '#F87171' : '#5EEAD4');

function IndexCard({ emp, indexKey }) {
  const rows = indexRows(emp, indexKey);
  const latest = rows[0];
  const label = INDEX_LABELS[indexKey];
  return (
    <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 18, background: 'rgba(255,255,255,0.02)', marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: latest ? 12 : 6 }}>
        <div className="disp" style={{ fontSize: 14, fontWeight: 600 }}>{label}</div>
        <span className="mono" style={{ fontSize: 20, fontWeight: 600, color: !latest ? '#6E7488' : scoreColor(latest.score) }}>{latest ? latest.score.toLocaleString('en-IN') : '—'}</span>
      </div>
      {latest ? (
        <>
          <div style={{ fontSize: 11.5, color: '#6E7488', marginBottom: 8 }}>Latest score, saved in {latest.month}. One entry is kept per month, so the history builds up from Nov 2026.</div>
          {rows.map((r) => (
            <div key={r.month} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
              <span className="mono" style={{ color: '#8A90A8' }}>{r.month}</span>
              <span className="mono" style={{ color: '#C7CBDA' }}>{r.score.toLocaleString('en-IN')}</span>
            </div>
          ))}
        </>
      ) : (
        <div style={{ fontSize: 12.5, color: '#6E7488' }}>Not in Koenig's {label} feed yet.</div>
      )}
    </div>
  );
}

function NrComparison({ emp }) {
  const nrByMonth = new Map((emp.nrMonthlyDetails || []).map((m) => [m.month, m.nr]));
  const trueByMonth = new Map((emp.trueNrDetails || []).map((m) => [m.month, m.trueNr]));
  const rows = [0, 1, 2, 3, 4, 5].map((ago) => {
    const month = nrMonthKey(ago);
    const nr = nrByMonth.has(month) ? nrByMonth.get(month) : null;
    const tn = trueByMonth.has(month) ? trueByMonth.get(month) : null;
    return { month, nr, tn, cost: nr != null && tn != null ? nr - tn : null };
  });
  const inr = (n) => (n == null ? '—' : (n < 0 ? '−₹' : '₹') + Math.abs(n).toLocaleString('en-IN'));
  const cols = '1fr 1.4fr 1fr 1fr';
  return (
    <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 18, background: 'rgba(255,255,255,0.02)', marginBottom: 16 }}>
      <div className="disp" style={{ fontSize: 14, fontWeight: 600, marginBottom: 4 }}>Month-wise NR</div>
      <div style={{ fontSize: 11.5, color: '#6E7488', marginBottom: 12 }}>True NR is net of salary and marketing cost. The PA Algo's ROI rules (3-6 months, and the last 3 months after 6 months) use it.</div>
      <div className="mono" style={{ display: 'grid', gridTemplateColumns: cols, gap: 8, fontSize: 10, letterSpacing: '.08em', color: '#5C6178', textTransform: 'uppercase', paddingBottom: 6 }}>
        <span>Month</span><span style={{ textAlign: 'right' }}>NR (before salary &amp; mktg cost)</span><span style={{ textAlign: 'right' }}>True NR</span><span style={{ textAlign: 'right' }}>Cost deducted</span>
      </div>
      {rows.map((r) => (
        <div key={r.month} style={{ display: 'grid', gridTemplateColumns: cols, gap: 8, padding: '7px 0', borderTop: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
          <span className="mono" style={{ color: '#8A90A8' }}>{r.month}</span>
          <span style={{ textAlign: 'right', color: '#C7CBDA' }}>{inr(r.nr)}</span>
          <span style={{ textAlign: 'right', color: r.tn == null ? '#6E7488' : r.tn < 0 ? '#F87171' : '#5EEAD4' }}>{inr(r.tn)}</span>
          <span style={{ textAlign: 'right', color: '#8A90A8' }}>{inr(r.cost)}</span>
        </div>
      ))}
    </div>
  );
}

function NjOnlyToggle({ value, onChange }) {
  return (
    <div onClick={() => onChange(!value)} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, border: `1px solid ${value ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: value ? 'rgba(20,184,166,0.14)' : 'rgba(255,255,255,0.03)', color: value ? '#FFFFFF' : '#9BA1B8', borderRadius: 10, padding: '10px 14px', fontSize: 13, flex: 'none' }}>
      <span style={{ width: 14, height: 14, borderRadius: 4, border: `1px solid ${value ? '#5EEAD4' : 'rgba(255,255,255,0.25)'}`, background: value ? '#14B8A6' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#fff' }}>{value ? '✓' : ''}</span>
      {value ? 'New Joiners only' : 'All employees'}
    </div>
  );
}

// Under a name when an F2F filter is on: how many F2F events and the points they carry.
function F2fBadge({ e, active }) {
  if (!active?.includes('f2fAttended') && !active?.includes('f2fPresented')) return null;
  const f = f2fSummary(e);
  return <span className="mono" style={{ fontSize: 10.5, color: '#5EEAD4' }}>F2F attended {f.attended} · presented {f.presented} · score {f.pts > 0 ? '+' : ''}{f.pts}</span>;
}

function MissingFilterChips({ defs, active, onToggle }) {
  if (!defs.length) return null;
  return (
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      {defs.map((d) => {
        const on = active.includes(d.key);
        return (
          <div key={d.key} onClick={() => onToggle(d.key)} style={{ cursor: 'pointer', border: `1px solid ${on ? 'rgba(244,63,94,0.45)' : 'rgba(255,255,255,0.1)'}`, background: on ? 'rgba(244,63,94,0.14)' : 'rgba(255,255,255,0.03)', color: on ? '#F87171' : '#9BA1B8', borderRadius: 999, padding: '7px 13px', fontSize: 12.5 }}>
            {d.label}{on ? ' ×' : ''}
          </div>
        );
      })}
    </div>
  );
}

export default function DashboardClient({ maternityLeaves, employees, responses, mgrResponses, week, newJoiners, deptCounts, failedJobs, graphMeetings, feedRuns, csmSeasonality, perfSummary, newPaAlgo }) {
  addMaternityLeaves(maternityLeaves); // leaves recorded after the static snapshot (idempotent)
  const [screen, setScreen] = useState('overview');
  const [papipTab, setPapipTab] = useState('cases');
  const [dept, setDept] = useState('Sales');
  const [filter, setFilter] = useState(null);
  const [modal, setModal] = useState(null);

  const go = (s, d, f) => { setScreen(s); if (d) setDept(d); setFilter(f ?? null); };

  return (
    <div style={{ minHeight: '100vh', display: 'flex' }}>
      <Sidebar screen={screen} dept={dept} go={go} newPaAlgoCount={new Set([...((newPaAlgo || {}).c1 || []), ...((newPaAlgo || {}).c2 || []), ...((newPaAlgo || {}).c3 || []), ...((newPaAlgo || {}).c4 || []), ...((newPaAlgo || {}).sales || [])].filter((r) => r.status === 'fired' && !maternityNow(r.id)).map((r) => r.id)).size} njCount={newJoiners.length} deptCounts={deptCounts} graphCallsCount={graphMeetings.length} analysisCount={employees.filter((e) => e.active && (e.team === 'Sales' || e.team === 'Trainer') && latestRealAppraisal(e)).length} paAlgoCount={employees.filter((e) => e.trainerPaAlgo?.status === 'fired' || e.salesPaAlgo?.status === 'fired').length} paPipCount={employees.filter((e) => e.active && hasOngoingPaPip(e)).length} />
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }}>
        <Topbar screen={screen} dept={dept} />
        <JobFailureBanner failedJobs={failedJobs} />
        <div style={{ padding: '26px 28px 60px', flex: 1 }}>
          {screen === 'overview' && <Overview employees={employees} newJoiners={newJoiners} deptCounts={deptCounts} go={go} setModal={setModal} />}
          {screen === 'dept' && <Dept key={dept} employees={employees} dept={dept} filter={filter} setFilter={setFilter} setModal={setModal} />}
          {screen === 'papip' && <PaPip employees={employees} filter={filter} setFilter={setFilter} setModal={setModal} tab={papipTab} setTab={setPapipTab} perfSummary={perfSummary} />}
          {screen === 'newpaalgo' && <NewPaAlgo data={newPaAlgo || { c1: [], c2: [], c3: [], c4: [], sales: [] }} employees={employees} setModal={setModal} />}
          {screen === 'paalgo' && <PaAlgo employees={employees} filter={filter} setFilter={setFilter} setModal={setModal} />}
          {screen === 'worryindex' && <WorryIndex employees={employees} filter={filter} setFilter={setFilter} setModal={setModal} />}
          {screen === 'analysis' && <AnalysisPanel employees={employees} setModal={setModal} csmSeasonality={csmSeasonality} />}
          {screen === 'graphcalls' && <GraphCalls meetings={graphMeetings} employees={employees} filter={filter} setFilter={setFilter} />}
          {screen === 'reports' && <Reports employees={employees} responses={responses} mgrResponses={mgrResponses || []} week={week} filter={filter} setFilter={setFilter} />}
        </div>
      </div>
      {modal && <EmployeeModal emp={modal} onClose={() => setModal(null)} />}
      <SyncStatus feedRuns={feedRuns} />
    </div>
  );
}

// The home page ships only date stubs for the big per-employee lists (see
// slimEmployeesForClient in lib/queries.js); popups that list the actual rows
// load them here first. Cached per employee for the life of the page.
const detailsCache = new Map();
function DetailsGate({ emp, children }) {
  const [full, setFull] = useState(() => detailsCache.get(emp.id) || null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (detailsCache.has(emp.id)) { setFull(detailsCache.get(emp.id)); return; }
    let cancelled = false;
    fetch(`/api/employees/${encodeURIComponent(emp.id)}/details`)
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((d) => { detailsCache.set(emp.id, d); if (!cancelled) setFull(d); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [emp.id]);
  if (!full) {
    return (
      <div style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60, color: '#9BA1B8', fontSize: 13 }}>
        {failed ? 'Could not load details — close and try again.' : 'Loading details…'}
      </div>
    );
  }
  return children({ ...emp, ...full });
}

/* ---------- Analysis: what changed after the last appraisal ---------- */

// Plain-English reading of a metric's before/after numbers.
function describeTrend(metric, trend, avg, fmtVal) {
  if (!trend) return { arrow: '', text: 'not enough months to draw a trend', color: '#6E7488', flat: true };
  const per = metric.kind === 'money' ? fmtVal('money', Math.abs(trend.slope)) : metric.kind === 'percent' ? `${Math.abs(trend.slope).toFixed(1)} points` : Math.abs(trend.slope).toFixed(1);
  const flat = Math.abs(trend.slope) < Math.max(Math.abs(avg) * 0.05, metric.kind === 'count' ? 0.05 : 0.02);
  if (flat) return { arrow: '▬', text: 'steady (no real movement)', color: '#8A90A8', flat: true };
  const up = trend.slope > 0;
  const good = metric.good === 'up' ? up : !up;
  return { arrow: up ? '▲' : '▼', text: `${up ? 'rising' : 'falling'} about ${per} every month`, color: good ? '#5EEAD4' : '#F87171', flat: false };
}

// One metric over time with the appraisal marked. Purple line = monthly value
// (hover any dot for its month and number); shaded blocks = the months being
// compared; dashed lines = the straight-line trend through each block, each
// labelled with what it is doing per month.
// The numbers behind one appraisal comparison, as a plain month-by-month
// table: only the months that were compared (before and after the appraisal),
// then the average before, the average after and the change.
function AppraisalDataTable({ series, metric, win, change, fmtVal }) {
  const inRange = (r) => series.filter((s) => s.idx >= r[0] && s.idx <= r[1]);
  const rows = [...inRange(win.before).map((s) => ({ ...s, period: 'Before' })), ...inRange(win.after).map((s) => ({ ...s, period: 'After' }))];
  const arrow = change ? (change.delta > 0 ? '▲' : change.delta < 0 ? '▼' : '=') : '';
  const better = change && change.delta !== 0 && (metric.good === 'up' ? change.delta > 0 : change.delta < 0);
  const color = !change || change.delta === 0 ? '#8A90A8' : better ? '#5EEAD4' : '#F87171';
  const cell = { padding: '8px 14px', fontSize: 12.5 };
  return (
    <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 12, overflow: 'hidden' }}>
      <div style={{ padding: '10px 14px', background: 'rgba(255,255,255,0.03)', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12 }}>
        <span style={{ fontWeight: 600, fontSize: 13 }}>{metric.label}</span>
        {change && <span className="mono" style={{ fontSize: 12, color }}>{fmtVal(metric.kind, change.before)} → {fmtVal(metric.kind, change.after)} · {arrow} {change.pct != null ? `${Math.abs(Math.round(change.pct))}%` : (change.delta === 0 ? 'no change' : 'from 0')}</span>}
      </div>
      {rows.length === 0
        ? <div style={{ ...cell, color: '#6E7488' }}>Not enough monthly history for {metric.label}.</div>
        : (
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
            {['Month', 'Period', 'Value'].map((h) => <div key={h} className="mono" style={{ ...cell, fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)', textAlign: h === 'Value' ? 'right' : 'left' }}>{h}</div>)}
            {rows.map((s) => (
              <Fragment key={s.idx}>
                <div style={{ ...cell, color: '#C7CBDA' }}>{s.label}</div>
                <div style={{ ...cell, color: s.period === 'Before' ? '#F59E0B' : '#5EEAD4' }}>{s.period}</div>
                <div className="mono" style={{ ...cell, textAlign: 'right', color: '#E4E6F0' }}>{fmtVal(metric.kind, s.value)}</div>
              </Fragment>
            ))}
          </div>
        )}
    </div>
  );
}

function AppraisalChart({ series, metric, appraisalDate, win, change, fmtVal }) {
  const [hover, setHover] = useState(null);
  const W = 640, H = 262, PL = 58, PR = 16, PT = 54, PB = 30;
  if (series.length < 2) return <div style={{ fontSize: 12, color: '#6E7488' }}>Not enough monthly history to chart {metric.label}.</div>;
  const minI = series[0].idx, maxI = series[series.length - 1].idx;
  const vals = series.map((s) => s.value);
  const lo = Math.min(...vals, 0), hi = Math.max(...vals, lo + 1e-9);
  const span = hi - lo || 1;
  const x = (i) => PL + ((i - minI) / Math.max(1, maxI - minI)) * (W - PL - PR);
  const yLo = lo - span * 0.18, yHi = hi + span * 0.18; // breathing room so labels never touch the frame
  const y = (v) => PT + (1 - (v - yLo) / (yHi - yLo)) * (H - PT - PB);
  const apPos = Math.min(Math.max(appraisalPosition(appraisalDate), minI), maxI);
  const apX = x(apPos);
  const inRange = (r) => series.filter((s) => s.idx >= r[0] && s.idx <= r[1]);
  const block = (r) => ({ x1: x(Math.max(r[0] - 0.5, minI)), x2: x(Math.min(r[1] + 0.5, maxI)) });
  const bBlock = block(win.before), aBlock = block(win.after);
  // Narrow blocks (1-2 months) can't fit both headings side by side — stack them instead.
  const narrow = (aBlock.x2 - bBlock.x1) < 230;
  const fit = (r) => { const pts = inRange(r).map((s) => ({ x: s.idx, y: s.value })); return { pts, t: linearTrend(pts) }; };
  const fb = fit(win.before), fa = fit(win.after);
  const bAvg = change ? change.before : 0, aAvg = change ? change.after : 0;
  const tb = describeTrend(metric, fb.t, bAvg, fmtVal), ta = describeTrend(metric, fa.t, aAvg, fmtVal);
  const line = (f, t, color) => {
    if (!f.t || !f.pts.length) return null;
    const a = f.pts[0].x, b = f.pts[f.pts.length - 1].x;
    return <line x1={x(a)} y1={y(f.t.slope * a + f.t.intercept)} x2={x(b)} y2={y(f.t.slope * b + f.t.intercept)} stroke={color} strokeWidth="2.5" strokeDasharray="6 4" />;
  };
  const verdictColor = !change || change.delta === 0 ? '#8A90A8' : ((metric.good === 'up' ? change.delta > 0 : change.delta < 0) ? '#5EEAD4' : '#F87171');
  const verdict = !change ? 'Not enough history' : change.delta === 0 ? 'No change' : ((metric.good === 'up' ? change.delta > 0 : change.delta < 0) ? 'Gain' : 'Dip');
  const zone = (s) => (s.idx >= win.before[0] && s.idx <= win.before[1]) ? 'in the compared months BEFORE the appraisal' : (s.idx >= win.after[0] && s.idx <= win.after[1]) ? 'in the compared months AFTER the appraisal' : s.idx < apPos ? 'before the appraisal (not compared)' : 'after the appraisal (not compared)';
  const ticks = [0, 1, 2, 3].map((i) => lo + (span * i) / 3);
  const labelEvery = Math.ceil(series.length / 8);
  const onMove = (ev) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const vx = ((ev.clientX - r.left) / r.width) * W;
    let best = series[0];
    for (const s of series) if (Math.abs(x(s.idx) - vx) < Math.abs(x(best.idx) - vx)) best = s;
    setHover(best);
  };
  const compared = new Set([...inRange(win.before), ...inRange(win.after)].map((s) => s.idx));
  return (
    <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: '14px 16px', background: 'rgba(255,255,255,0.02)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <span className="disp" style={{ fontSize: 14.5, fontWeight: 600, color: '#E4E6F0' }}>{metric.label}</span>
        <span style={{ fontSize: 11.5, fontWeight: 600, color: verdictColor, border: `1px solid ${verdictColor}66`, borderRadius: 999, padding: '3px 11px' }}>{verdict}</span>
      </div>
      {change && (
        <div style={{ fontSize: 12.5, color: '#A8AEC4', lineHeight: 1.6, marginTop: 8 }}>
          It averaged <b style={{ color: '#F59E0B' }}>{fmtVal(metric.kind, change.before)}</b> in the {win.before[1] - win.before[0] + 1} month{win.before[1] === win.before[0] ? '' : 's'} before the appraisal and <b style={{ color: '#5EEAD4' }}>{fmtVal(metric.kind, change.after)}</b> in the {win.after[1] - win.after[0] + 1} after
          {change.pct != null ? <> — <b style={{ color: verdictColor }}>{change.delta > 0 ? 'up' : 'down'} {Math.abs(Math.round(change.pct))}%</b></> : null}.
        </div>
      )}
      <div style={{ position: 'relative', marginTop: 10 }}>
        <svg width="100%" viewBox={`0 0 ${W} ${H}`} onMouseMove={onMove} onMouseLeave={() => setHover(null)} style={{ display: 'block', borderRadius: 10, background: 'rgba(0,0,0,0.18)' }}>
          {ticks.map((tv, i) => (
            <g key={i}>
              <line x1={PL} x2={W - PR} y1={y(tv)} y2={y(tv)} stroke={tv === 0 ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.06)'} strokeWidth="1" />
              <text x={PL - 6} y={y(tv) + 3} fontSize="9.5" fill="#6E7488" textAnchor="end">{fmtVal(metric.kind, tv)}</text>
            </g>
          ))}
          <rect x={bBlock.x1} y={PT} width={Math.max(0, bBlock.x2 - bBlock.x1)} height={H - PT - PB} fill="rgba(245,158,11,0.12)" />
          <rect x={aBlock.x1} y={PT} width={Math.max(0, aBlock.x2 - aBlock.x1)} height={H - PT - PB} fill="rgba(20,184,166,0.12)" />
          <text x={Math.min(bBlock.x2 - 2, W - PR)} y={PT - 8} fontSize="10" fontWeight="600" fill="#F59E0B" textAnchor="end">BEFORE{change ? ` · avg ${fmtVal(metric.kind, bAvg)}` : ''}</text>
          <text x={narrow ? W - PR : aBlock.x1 + 2} y={narrow ? PT - 21 : PT - 8} fontSize="10" fontWeight="600" fill="#5EEAD4" textAnchor={narrow ? 'end' : 'start'}>AFTER{change ? ` · avg ${fmtVal(metric.kind, aAvg)}` : ''}</text>
          <polyline fill="none" stroke="#A5A7FA" strokeWidth="2" points={series.map((s) => `${x(s.idx)},${y(s.value)}`).join(' ')} />
          {change && (
            <g>
              <line x1={bBlock.x1} x2={bBlock.x2} y1={y(bAvg)} y2={y(bAvg)} stroke="#F59E0B" strokeWidth="1.2" strokeDasharray="2 3" />
              <line x1={aBlock.x1} x2={aBlock.x2} y1={y(aAvg)} y2={y(aAvg)} stroke="#5EEAD4" strokeWidth="1.2" strokeDasharray="2 3" />
            </g>
          )}
          {line(fb, tb, '#F59E0B')}
          {line(fa, ta, '#5EEAD4')}
          <line x1={apX} x2={apX} y1={PT - 4} y2={H - PB} stroke="#F472B6" strokeWidth="1.6" strokeDasharray="3 3" />
          <text x={apX > W - 80 ? W - PR : apX} y={narrow ? PT - 34 : PT - 24} fontSize="10" fill="#F472B6" textAnchor={apX > W - 80 ? 'end' : 'middle'}>▾ appraisal</text>
          {series.map((s) => (
            <g key={s.idx}>
              <circle cx={x(s.idx)} cy={y(s.value)} r={hover && hover.idx === s.idx ? 5 : compared.has(s.idx) ? 3.6 : 2.4} fill={hover && hover.idx === s.idx ? '#fff' : '#A5A7FA'} />
              {compared.has(s.idx) && <text x={x(s.idx)} y={y(s.value) + (s.idx % 2 === 0 ? -9 : 17)} fontSize="9.5" fill="#E4E6F0" textAnchor="middle" stroke="#0B0E19" strokeWidth="3" paintOrder="stroke">{fmtVal(metric.kind, s.value)}</text>}
            </g>
          ))}
          {series.map((s, i) => ((i % labelEvery === 0 && series.length - 1 - i >= Math.ceil(labelEvery / 2)) || i === series.length - 1) && <text key={'l' + s.idx} x={x(s.idx)} y={H - 8} fontSize="9.5" fill="#6E7488" textAnchor="middle">{s.label}</text>)}
        </svg>
        {hover && (
          <div style={{ position: 'absolute', top: 6, right: 8, background: '#0B0E19', border: '1px solid rgba(255,255,255,0.18)', borderRadius: 8, padding: '7px 10px', fontSize: 11.5, color: '#C7CBDA', maxWidth: 240, pointerEvents: 'none' }}>
            <div style={{ fontWeight: 600 }}>{hover.label}: {fmtVal(metric.kind, hover.value)}</div>
            <div style={{ color: '#8A90A8', fontSize: 10.5, marginTop: 2 }}>{zone(hover)}</div>
          </div>
        )}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10, fontSize: 12, lineHeight: 1.5 }}>
        <div style={{ borderLeft: '3px solid #F59E0B', paddingLeft: 10 }}>
          <div style={{ color: '#F59E0B', fontSize: 10.5, letterSpacing: '.06em' }}>TREND BEFORE</div>
          <div style={{ color: tb.color }}>{tb.arrow} {tb.text}</div>
        </div>
        <div style={{ borderLeft: '3px solid #5EEAD4', paddingLeft: 10 }}>
          <div style={{ color: '#5EEAD4', fontSize: 10.5, letterSpacing: '.06em' }}>TREND AFTER</div>
          <div style={{ color: ta.color }}>{ta.arrow} {ta.text}</div>
        </div>
      </div>
    </div>
  );
}

// Shown in the before/after modal until enough saved months exist on both sides
// of the event: the current index score plus the history saved so far.
function IndexBuilding({ emp, indexKey }) {
  const rows = indexRows(emp, indexKey);
  const now = rows[0];
  const label = INDEX_LABELS[indexKey];
  return (
    <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 18, background: 'rgba(255,255,255,0.02)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <div className="disp" style={{ fontSize: 14, fontWeight: 600 }}>{label}</div>
        <span className="mono" style={{ fontSize: 20, fontWeight: 600, color: !now ? '#6E7488' : scoreColor(now.score) }}>{now ? now.score.toLocaleString('en-IN') : '—'}</span>
      </div>
      {now ? (
        <>
          <div style={{ fontSize: 12, color: '#8A90A8', lineHeight: 1.5, marginBottom: 8 }}>Current score (as of {now.month}). Koenig only gives the score as it stands today, so the monthly history is being built from Nov 2026. A before vs after comparison appears here once there are enough saved months on both sides of the date.</div>
          {rows.map((r) => (
            <div key={r.month} style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
              <span className="mono" style={{ color: '#8A90A8' }}>{r.month}</span>
              <span className="mono" style={{ color: '#C7CBDA' }}>{r.score.toLocaleString('en-IN')}</span>
            </div>
          ))}
        </>
      ) : (
        <div style={{ fontSize: 12.5, color: '#6E7488' }}>Not in Koenig's {label} feed yet.</div>
      )}
    </div>
  );
}

function AnalysisModal({ emp, months, ev, mode, csm, onClose, onOpenEmployee }) {
  const word = IMPACT_MODES[mode].word;
  const impact = computeEventImpact(emp, ev.date, months);
  const win = appraisalWindow(impact.eventDate, months);
  const metrics = [...(csm ? CSM_METRICS : ANALYSIS_METRICS[emp.team]), ...EXTRA_INDEX_METRICS.filter((x) => emp[INDEX_FIELDS[x.key]]?.length)];
  const seasonal = csm ? csmSeasonalImpact(emp, ev.date, months, csm) : null;
  const fmtVal = (kind, v) => kind === 'money' ? fmtLakhs(v) : kind === 'percent' ? `${Math.round(v)}%` : kind === 'rate' ? (Math.round(v * 10) / 10).toString() : (Math.round(v * 10) / 10).toString();
  const [y, m, d] = impact.eventDate.split('-');
  const dayLabel = `${d} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`;
  const results = metrics.map((mt) => impact.metrics[mt.key]).filter(Boolean);
  const better = results.filter((c, i) => c.delta !== 0 && (metrics.find((mt) => impact.metrics[mt.key] === c).good === 'up' ? c.delta > 0 : c.delta < 0)).length;
  const worse = results.filter((c) => c.delta !== 0).length - better;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 800, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — what changed after the {word}</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{IMPACT_MODES[mode].dated} {dayLabel}{ev.label ? ` (${ev.label})` : ''} · comparing {impact.k} month{impact.k === 1 ? '' : 's'} before with {impact.k} after</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '16px 24px 24px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.6, border: '1px solid rgba(255,255,255,0.09)', borderRadius: 12, padding: '12px 16px', background: 'rgba(99,102,241,0.07)' }}>
            {results.length === 0 ? `There is not enough history before or after the ${word} to compare.` : <>In short: <b style={{ color: '#5EEAD4' }}>{better} measure{better === 1 ? '' : 's'} gained</b>, <b style={{ color: '#F87171' }}>{worse} dipped</b>{results.length - better - worse > 0 ? `, ${results.length - better - worse} unchanged` : ''} after the {word}.</>}
          </div>
          {csm && (
            <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.6, border: '1px solid rgba(255,255,255,0.09)', borderRadius: 12, padding: '12px 16px', background: 'rgba(255,255,255,0.03)' }}>
              {seasonal?.expected != null
                ? <>Season alone: last year, NR in the same {impact.k} months moved <b>{Math.round((seasonal.seasonalFactor - 1) * 100) >= 0 ? '+' : ''}{Math.round((seasonal.seasonalFactor - 1) * 100)}%</b> against the {impact.k} months before, so {fmtLakhs(seasonal.before)} would become <b>{fmtLakhs(seasonal.expected)}</b>. Actual {fmtLakhs(seasonal.after)} → net <b style={{ color: seasonal.adjDelta >= 0 ? '#5EEAD4' : '#F87171' }}>{seasonal.adjDelta >= 0 ? '+' : '-'}{fmtLakhs(Math.abs(seasonal.adjDelta))}</b> a month after taking the season out.</>
                : 'No last-year data to adjust for the season.'}
            </div>
          )}
          {metrics.map((mt) => (INDEX_FIELDS[mt.key] && !impact.metrics[mt.key]
            ? <IndexBuilding key={mt.key} emp={emp} indexKey={mt.key} />
            : <AppraisalDataTable key={mt.key} series={metricSeries(emp, mt.key)} metric={mt} win={win} change={impact.metrics[mt.key]} fmtVal={fmtVal} />
          ))}
          <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.5 }}>
            {mode === 'rnr'
              ? 'Before = the months of the quarter the award covers; after = the months from the award onwards. Only completed months are used.'
              : `The ${word} month itself is left out, and only completed months are used.`}
          </div>
          <div onClick={onOpenEmployee} style={{ cursor: 'pointer', color: '#A5A7FA', fontSize: 12.5, textDecoration: 'underline', textUnderlineOffset: 3, width: 'fit-content' }}>Open full employee record</div>
        </div>
      </div>
    </div>
  );
}

// Sales: NR, True NR and SCs raised. Trainer: utilization and negative
// feedback. For each employee, the same number of full months before and after
// their latest appraisal are compared (see lib/analysis.js). The same view,
// with a different dated event, also covers RnR awards and PA / PIP issues.
const IMPACT_MODES = {
  appraisal: { word: 'appraisal', dated: 'Appraised', col: 'Appraisal', who: 'appraised' },
  rnr: { word: 'RnR award', dated: 'Awarded', col: 'RnR award', who: 'awarded' },
  pa: { word: 'PA', dated: 'PA issued', col: 'PA issued', who: 'put on PA' },
  pip: { word: 'PIP', dated: 'PIP issued', col: 'PIP issued', who: 'put on PIP' },
};

// Matches an RnR winner row to a dashboard employee: by employee code where the
// sheet has one (Q3), otherwise by an unambiguous exact name.
function rnrLinker(employees) {
  const byId = new Map(employees.map((e) => [e.id, e]));
  const byName = new Map();
  employees.forEach((e) => { const k = e.name.toLowerCase().trim(); byName.set(k, byName.has(k) ? null : e); });
  return (w) => (w.empCode && byId.get(`EMP${w.empCode}`)) || byName.get(w.name.toLowerCase()) || null;
}

// Sales (CSMs are the Sales team) is compared on NR only — plain before vs after, no seasonal adjustment (lib/csmSeasonal.js is no longer used by the views).
// People who have been on maternity leave are left out of the appraisal comparison (lib/pastMl.js).
const ML_IDS = new Set(PAST_ML.cases.map((c) => c.id));
// Who each window lists: the 3-month view has everyone whose event is at least
// 3 full months old, the 6-month view at least 6 — but never an event a year or
// more old.
// PA / PIP views: exactly `months` completed months after the issue month — the 3-month view is the people whose
// PA/PIP was issued 3 months ago, the 6-month view those issued 6 months ago, each compared months-before vs months-after.
function inAgeBand(eventDate, months, exact = false) {
  const a = new Date(`${eventDate}T00:00:00`);
  if (Number.isNaN(a.getTime())) return false;
  const now = new Date();
  const first = a.getFullYear() * 12 + a.getMonth() + (a.getDate() <= 1 ? 0 : 1);
  const completed = now.getFullYear() * 12 + now.getMonth() - first;
  return exact ? completed === months : completed >= months && completed < 12;
}
const CSM_METRICS = [{ key: 'nr', label: 'NR / month', good: 'up', kind: 'money' }, { key: 'csmIndex', label: 'CSM Index (avg)', good: 'up', kind: 'rate' }];
const metricsFor = (team) => (team === 'Sales' ? CSM_METRICS : ANALYSIS_METRICS[team]);

function AppraisalImpactView({ employees, setModal, mode = 'appraisal', index = {} }) {
  const [team, setTeam] = useState('Sales');
  const [months, setMonths] = useState(3);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('all');
  const [detail, setDetail] = useState(null);
  const quarters = [...new Set(RNR_WINNERS.map((w) => `${w.quarter} ${w.year}`))].sort((a, b) => quarterRank(b) - quarterRank(a));
  const [quarter, setQuarter] = useState(quarters[0]);
  const metrics = [...metricsFor(team), ...EXTRA_INDEX_METRICS.filter((x) => employees.some((e) => e.team === team && e[INDEX_FIELDS[x.key]]?.length))];
  const isCsmView = team === 'Sales';
  // No seasonal adjustment anywhere now: every view (appraisal, RnR, PA, PIP) is the plain before vs after.
  const useSeason = false;
  // PA / PIP: "removed" = the case is closed, or its review-by window has passed, and nothing is running for the person now (still employed).
  const todayIso = new Date().toISOString().slice(0, 10);
  const isRemoved = (e, ev) => (mode === 'pa' || mode === 'pip') && !hasOngoingPaPip(e) && (ev.isActive === false || (!!ev.reviewByIso && ev.reviewByIso < todayIso));
  const exactCohort = false; // PA / PIP keep the original band: everyone whose event is at least `months` old, up to 12 months
  const mm = IMPACT_MODES[mode];

  // The dated event each employee is compared around: their latest appraisal,
  // their latest PA / PIP, or (RnR) the award for the chosen quarter.
  const rnrByEmp = new Map();
  if (mode === 'rnr') {
    const link = rnrLinker(employees);
    for (const w of RNR_WINNERS) {
      if (`${w.quarter} ${w.year}` !== quarter) continue;
      const emp = link(w);
      if (!emp) continue;
      if (!rnrByEmp.has(emp.id)) rnrByEmp.set(emp.id, { date: rnrAwardDate(w.quarter, w.year), label: [] });
      rnrByEmp.get(emp.id).label.push(w.category);
    }
  }
  const eventFor = (e) => {
    if (mode === 'appraisal') { const a = latestRealAppraisal(e); return a?.appraisalDate ? { date: a.appraisalDate, label: '' } : null; }
    if (mode === 'rnr') { const r = rnrByEmp.get(e.id); return r?.date ? { date: r.date, label: r.label.join(' · ') } : null; }
    return latestPipEvent(e, mode === 'pa' ? 'PA' : 'PIP');
  };
  const withEvent = employees
    .filter((e) => e.active && e.team === team && !(mode === 'appraisal' && ML_IDS.has(e.id)) && !((mode === 'pa' || mode === 'pip') && (e.resignedOn || e.lastWorkingDay)))
    .map((e) => { const ev = eventFor(e); return ev ? { e, ev, r: computeEventImpact(e, ev.date, months), s: isCsmView ? csmSeasonalImpact(e, ev.date, months, index) : null } : null; })
    .filter(Boolean);

  // Only people whose event was at least `months` full months ago, so the
  // 3-month view excludes anyone it happened to in the last 3 months (the
  // window would otherwise shrink to fewer months for them). Cards below count
  // this list.
  const rows = withEvent.filter(({ r, ev }) => !r.tooRecent && r.k === months && inAgeBand(ev.date, months, exactCohort));
  const q = search.trim().toLowerCase();
  const shown0 = rows.filter(({ e }) => !q || e.name.toLowerCase().includes(q));
  // Sort by the first metric's change (NR for Sales, utilization for Trainer).
  const lead = metrics[0].key;
  // CSMs / trainers first, then the assistant managers (ASMs / ATMs); within each, by size of change.
  const mgrRank = (e) => (/assistant (sales|technical) manager/i.test(e.designation || '') ? 1 : 0);
  shown0.sort((a, b) => {
    // PA / PIP views: most recently issued first, then older ones.
    // People on maternity leave go to the bottom.
    if (mode === 'pa' || mode === 'pip') return (Number(!!maternityNow(a.e.id)) - Number(!!maternityNow(b.e.id))) || b.ev.date.localeCompare(a.ev.date) || a.e.name.localeCompare(b.e.name);
    if (mgrRank(a.e) !== mgrRank(b.e)) return mgrRank(a.e) - mgrRank(b.e);
    const av = useSeason ? a.s?.adjPct : a.r.metrics[lead]?.pct, bv = useSeason ? b.s?.adjPct : b.r.metrics[lead]?.pct;
    if (av == null && bv == null) return a.e.name.localeCompare(b.e.name);
    if (av == null) return 1;
    if (bv == null) return -1;
    return sort === 'gain' ? bv - av : av - bv;
  });

  const fmtVal = (kind, v) => kind === 'money' ? fmtLakhs(v) : kind === 'percent' ? `${Math.round(v)}%` : kind === 'rate' ? (Math.round(v * 10) / 10).toString() : Math.round(v).toString();
  const summary = metrics.map((m) => {
    const list = rows.map(({ r }) => r.metrics[m.key]).filter(Boolean);
    return { m, total: list.length, up: list.filter((c) => c.delta > 0).length, down: list.filter((c) => c.delta < 0).length };
  });
  const tooRecent = withEvent.filter(({ r }) => r.tooRecent || r.k < months).length;
  const fmtDay = (d) => { const [y, m, day] = d.split('-'); return `${day} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`; };
  const chip = (active, label, onClick) => (
    <div key={label} onClick={onClick} style={{ cursor: 'pointer', border: `1px solid ${active ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.1)'}`, background: active ? 'rgba(99,102,241,0.14)' : 'transparent', color: active ? '#A5A7FA' : '#8A90A8', borderRadius: 10, padding: '9px 14px', fontSize: 13 }}>{label}</div>
  );
  const cols = useSeason ? 'minmax(0,1.5fr) minmax(0,.9fr) repeat(4,minmax(0,1fr)) minmax(0,1.1fr)' : `minmax(0,1.5fr) minmax(0,.9fr) repeat(${metrics.length},minmax(0,.8fr) minmax(0,.8fr) minmax(0,1fr))`;
  const overall = (r, s) => {
    if (useSeason) {
      if (!s || s.adjDelta == null) return { label: 'No season data', color: '#5C6178' };
      return s.adjDelta > 0 ? { label: 'Gain', color: '#5EEAD4' } : s.adjDelta < 0 ? { label: 'Dip', color: '#F87171' } : { label: 'No change', color: '#8A90A8' };
    }
    let better = 0, worse = 0;
    for (const m of metrics) { const c = r.metrics[m.key]; if (!c || c.delta === 0) continue; if (m.good === 'up' ? c.delta > 0 : c.delta < 0) better++; else worse++; }
    if (!better && !worse) return { label: 'No change', color: '#8A90A8' };
    if (better && !worse) return { label: 'Gain', color: '#5EEAD4' };
    if (worse && !better) return { label: 'Dip', color: '#F87171' };
    return { label: 'Mixed', color: '#F59E0B' };
  };

  const shown = sort === 'all' ? shown0 : sort === 'removed' ? shown0.filter(({ e, ev, r, s }) => isRemoved(e, ev) && overall(r, s).label === 'Gain') : shown0.filter(({ r, s }) => overall(r, s).label === (sort === 'dip' ? 'Dip' : 'Gain'));
  const removedCount = shown0.filter(({ e, ev, r, s }) => isRemoved(e, ev) && overall(r, s).label === 'Gain').length;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(99,102,241,0.06)', borderRadius: 14, padding: '14px 18px', fontSize: 12.5, color: '#A8AEC4', lineHeight: 1.6 }}>
        Monthly average <span style={{ color: '#C7CBDA' }}>before → after</span> {mode === 'appraisal' ? "each person's latest appraisal" : mode === 'rnr' ? `the ${quarter} RnR award` : `each person's latest ${mm.word}`}, over the same number of full months. Green is a gain, red a dip (for negative feedback, more is a dip). Click a row to see the month-by-month numbers.
      </div>

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        {['Sales', 'Trainer'].map((t) => chip(team === t, t === 'Trainer' ? 'Trainers' : t, () => setTeam(t)))}
        <span style={{ width: 10 }} />
        <span style={{ fontSize: 12, color: '#8A90A8' }}>Compare</span>
        {[3, 6].map((n) => chip(months === n, `${n} months`, () => setMonths(n)))}
        <span style={{ fontSize: 12, color: '#6E7488' }}>before vs after — people {mm.who} {exactCohort ? `${months} months ago (${months} months before vs ${months} months after)` : `${months} to 12 months ago`}</span>
        {mode === 'rnr' && <><span style={{ width: 10 }} />{quarters.map((qt) => chip(quarter === qt, qt, () => setQuarter(qt)))}</>}
      </div>

      {isCsmView && !useSeason && (() => {
        const list = rows.map(({ r }) => r.metrics.nr).filter(Boolean);
        const L = (n) => `${n < 0 ? '-' : ''}₹${(Math.abs(n) / 100000).toFixed(1)}L`;
        const sg = (n) => `${n > 0 ? '+' : ''}${L(n)}`;
        const before = list.reduce((a, c) => a + c.before, 0), after = list.reduce((a, c) => a + c.after, 0);
        const delta = after - before, pctv = before > 0 ? (after / before - 1) * 100 : null;
        const color = delta > 0 ? '#5EEAD4' : delta < 0 ? '#F87171' : '#8A90A8';
        if (!list.length) return <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: '14px 18px', fontSize: 12.5, color: '#6E7488' }}>No one here has {months} full months of NR before and after the {mm.word}.</div>;
        const tile = (label, value, c, sub) => (
          <div style={{ flex: 1, minWidth: 140, border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.03)', borderRadius: 14, padding: '14px 16px' }}>
            <div style={{ fontSize: 11.5, color: '#8A90A8' }}>{label}</div>
            <div className="disp" style={{ fontSize: 21, fontWeight: 600, color: c || '#E4E6F0', marginTop: 6 }}>{value}</div>
            {sub && <div style={{ fontSize: 11, color: '#6E7488', marginTop: 3 }}>{sub}</div>}
          </div>
        );
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {tile('Sales counted', list.length, null, `${list.filter((c) => c.delta > 0).length} gained · ${list.filter((c) => c.delta < 0).length} dipped`)}
              {tile('NR / month before → after', `${L(before)} → ${L(after)}`, null, 'whole group')}
              {tile('Net change', `${sg(delta)}${pctv != null ? ` (${pctv > 0 ? '+' : ''}${Math.round(pctv)}%)` : ''}`, color, delta >= 0 ? 'net increase' : 'net dip')}
            </div>
            <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.5 }}>Plain before vs after on NR, whole-group NR per month — no seasonal adjustment for {mm.word}. Click a row for the month-by-month numbers.</div>
          </div>
        );
      })()}

      {useSeason && (() => {
        const cons = consolidate(rows.map(({ e, s }) => s && { e, ...s }).filter(Boolean));
        const L = (n) => `${n < 0 ? '-' : ''}₹${(Math.abs(n) / 100000).toFixed(1)}L`;
        const sg = (n) => `${n > 0 ? '+' : ''}${L(n)}`;
        const col = (n) => (n > 0 ? '#5EEAD4' : n < 0 ? '#F87171' : '#8A90A8');
        if (!cons.counted) return <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: '14px 18px', fontSize: 12.5, color: '#6E7488' }}>No one here has {months} full months before and after the {mm.word} and last-year data to adjust for the season.</div>;
        const tile = (label, value, color, sub) => (
          <div style={{ flex: 1, minWidth: 140, border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.03)', borderRadius: 14, padding: '14px 16px' }}>
            <div style={{ fontSize: 11.5, color: '#8A90A8' }}>{label}</div>
            <div className="disp" style={{ fontSize: 21, fontWeight: 600, color: color || '#E4E6F0', marginTop: 6 }}>{value}</div>
            {sub && <div style={{ fontSize: 11, color: '#6E7488', marginTop: 3 }}>{sub}</div>}
          </div>
        );
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
              {tile('Sales counted', cons.counted, null, cons.noSeasonal ? `${cons.noSeasonal} more lack last-year data` : `${cons.up} above season · ${cons.down} below`)}
              {tile('NR / month before → after', `${L(cons.before)} → ${L(cons.after)}`, null, `raw ${sg(cons.rawDelta)}${cons.rawPct != null ? ` (${cons.rawPct > 0 ? '+' : ''}${Math.round(cons.rawPct)}%)` : ''}`)}
              {tile('Season alone', sg(cons.seasonalDelta), '#8A90A8', "last year's same months")}
              {tile('Net after season', `${sg(cons.adjDelta)}${cons.adjPct != null ? ` (${cons.adjPct > 0 ? '+' : ''}${Math.round(cons.adjPct)}%)` : ''}`, col(cons.adjDelta), cons.adjDelta >= 0 ? 'net increase' : 'net dip')}
            </div>
            <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.5 }}>Sales, NR only, whole-group NR per month. Net = actual after − what the before-average becomes if it moved as last year's same months did (pattern taken from True NR of long-serving CSMs, the core of the Sales team, since the NR feed starts May 2025). Click a row for the month-by-month numbers.</div>
          </div>
        );
      })()}

      {!isCsmView && <div style={{ display: 'grid', gridTemplateColumns: `repeat(${metrics.length},1fr)`, gap: 10 }}>
        {summary.map(({ m, total, up, down }) => (
          <div key={m.key} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.03)', borderRadius: 14, padding: '14px 16px' }}>
            <div style={{ fontSize: 11.5, color: '#8A90A8' }}>{m.label}</div>
            <div style={{ display: 'flex', gap: 14, alignItems: 'baseline', marginTop: 6 }}>
              <span className="disp" style={{ fontSize: 22, fontWeight: 600, color: m.good === 'up' ? '#5EEAD4' : '#F87171' }}>▲ {up}</span>
              <span className="disp" style={{ fontSize: 22, fontWeight: 600, color: m.good === 'up' ? '#F87171' : '#5EEAD4' }}>▼ {down}</span>
              <span style={{ fontSize: 11.5, color: '#6E7488' }}>of {total} with data</span>
            </div>
          </div>
        ))}
      </div>}

      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder="Search by employee name…" style={{ flex: 1, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
        {chip(sort === 'all', 'All', () => setSort('all'))}
        {chip(sort === 'dip', 'Dip only', () => setSort('dip'))}
        {chip(sort === 'gain', 'Gain only', () => setSort('gain'))}
        {(mode === 'pa' || mode === 'pip') && chip(sort === 'removed', `Improved (${removedCount})`, () => setSort('removed'))}
      </div>

      <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, background: 'rgba(255,255,255,0.02)', overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <span>Employee</span><span>{mm.col}</span>
          {useSeason
            ? <><span style={{ textAlign: 'right' }}>Before</span><span style={{ textAlign: 'right' }}>After</span><span style={{ textAlign: 'right' }}>Season expects</span><span style={{ textAlign: 'right' }}>Net</span><span style={{ textAlign: 'right' }}>Dip / gain %</span></>
            : metrics.map((m) => { const isIdx = !!INDEX_FIELDS[m.key]; const nm = isIdx ? m.label.replace(/ \(avg\)$/, '') : m.label.split(' ')[0]; return <Fragment key={m.key}><span style={{ textAlign: 'right' }}>{nm} before</span><span style={{ textAlign: 'right' }}>{isIdx ? `${nm} after` : 'after'}</span><span style={{ textAlign: 'right' }}>Dip / gain %</span></Fragment>; })}
        </div>
        {shown.map(({ e, ev, r, s }) => { const removed = isRemoved(e, ev), improved = removed && overall(r, s).label === 'Gain'; return (
          <div key={e.id} className="hoverrow" onClick={() => setDetail({ e, ev })} style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, padding: '12px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', fontSize: 13, ...(improved ? { background: 'rgba(94,234,212,0.10)', borderLeft: '3px solid #5EEAD4' } : {}) }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>{e.name}</span>
              {improved && <span style={{ fontSize: 10.5, color: '#5EEAD4', fontWeight: 600 }}>✓ Improved</span>}
              <span style={{ fontSize: 11, color: '#6E7488' }}>{e.id}</span>
              <ResignedBadge e={e} />
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span className="mono" style={{ fontSize: 12, color: '#C7CBDA' }}>{fmtDay(r.eventDate)}</span>
              <span style={{ fontSize: 10.5, color: '#6E7488' }}>{r.k} mo vs {r.k} mo</span>
              {mode === 'rnr' && ev.label && <span style={{ fontSize: 10.5, color: '#8A90A8', lineHeight: 1.3 }}>{ev.label}</span>}
            </div>
            {useSeason ? (() => {
              const c = r.metrics.nr;
              if (!c) return <span style={{ gridColumn: '3 / -1', textAlign: 'right', color: '#8A90A8', fontSize: 11.5, lineHeight: 1.4 }}>{blankReason(e, r.eventDate, months, 'NR')}</span>;
              const sg = (n) => `${n > 0 ? '+' : ''}${fmtLakhs(n)}`;
              const o = overall(r, s);
              return <>
                <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: '#C7CBDA' }}>{fmtLakhs(c.before)}</span>
                <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: '#C7CBDA' }}>{fmtLakhs(c.after)}</span>
                <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: '#8A90A8' }}>{s?.expected != null ? fmtLakhs(s.expected) : '—'}</span>
                <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: o.color }}>{s?.adjDelta != null ? sg(s.adjDelta) : '—'}</span>
                <span className="mono" style={{ textAlign: 'right', fontSize: 12, fontWeight: 600, color: o.color }}>{s?.adjDelta == null ? 'no last-year data' : o.label === 'No change' ? 'No change' : `${o.label === 'Gain' ? '▲' : '▼'} ${o.label} ${s.adjPct != null ? Math.abs(Math.round(s.adjPct)) + '%' : ''}`}</span>
              </>;
            })() : metrics.map((m) => {
              const c = r.metrics[m.key];
              if (!c && r.afterOnly?.[m.key] != null) {
                return <Fragment key={m.key}>
                  <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: '#6E7488' }} title={blankReason(e, r.eventDate, months, m.key === 'neg' ? 'feedback' : m.label.split(' ')[0])}>—</span>
                  <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: '#C7CBDA' }}>{fmtVal(m.kind, r.afterOnly[m.key])}</span>
                  <span style={{ textAlign: 'right', fontSize: 10.5, color: '#6E7488', lineHeight: 1.3 }}>no before data</span>
                </Fragment>;
              }
              if (!c && INDEX_FIELDS[m.key]) {
                const now = [...(e[INDEX_FIELDS[m.key]] || [])].pop();
                return <span key={m.key} style={{ gridColumn: 'span 3', textAlign: 'right', fontSize: 11.5, lineHeight: 1.35 }}>
                  {now ? <><span style={{ color: '#6E7488' }}>Now </span><span className="mono" style={{ fontSize: 12, fontWeight: 600, color: scoreColor(now.score) }}>{now.score.toLocaleString('en-IN')}</span></> : <span style={{ color: '#5C6178' }}>—</span>}
                </span>;
              }
              if (!c) return <span key={m.key} style={{ gridColumn: 'span 3', textAlign: 'right', color: '#8A90A8', fontSize: 11, lineHeight: 1.35 }}>{blankReason(e, r.eventDate, months, m.key === 'neg' ? 'feedback' : m.label.split(' ')[0])}</span>;
              const better = m.good === 'up' ? c.delta > 0 : c.delta < 0;
              const worse = m.good === 'up' ? c.delta < 0 : c.delta > 0;
              const color = better ? '#5EEAD4' : worse ? '#F87171' : '#8A90A8';
              return (
                <Fragment key={m.key}>
                  <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: '#C7CBDA' }}>{fmtVal(m.kind, c.before)}</span>
                  <span className="mono" style={{ textAlign: 'right', fontSize: 12, color: '#C7CBDA' }}>{fmtVal(m.kind, c.after)}</span>
                  <span className="mono" style={{ textAlign: 'right', fontSize: 12, fontWeight: 600, color }}>{c.delta === 0 ? 'No change' : `${c.delta > 0 ? '▲' : '▼'} ${better ? 'Gain' : 'Dip'}${c.pct != null ? ` ${Math.abs(Math.round(c.pct))}%` : ''}`}</span>
                </Fragment>
              );
            })}
          </div>
        ); })}
        {!shown.length && <div style={{ padding: 18, fontSize: 12.5, color: '#6E7488' }}>No one in this view has a completed month after their {mm.word} yet.</div>}
      </div>
      {detail && <AnalysisModal emp={detail.e} ev={detail.ev} mode={mode} months={months} csm={useSeason ? index : null} onClose={() => setDetail(null)} onOpenEmployee={() => { setModal(detail.e); setDetail(null); }} />}
      {tooRecent > 0 && <div style={{ fontSize: 11.5, color: '#6E7488' }}>{tooRecent} {team === 'Trainer' ? 'trainers' : 'Sales employees'} not shown — {mm.who} less than {months} months ago.</div>}
    </div>
  );
}

// Analysis screen: a tab row switches between the appraisal-impact view and
// the event/recognition lists, so the latter are one click away rather than
// further down a long page.
const ANALYSIS_VIEWS = [['appraisal', 'Appraisal impact'], ['rnr', 'RnR Winners'], ['rnrImpact', 'RnR before / after'], ['paImpact', 'PA before / after'], ['pipImpact', 'PIP before / after'], ['pastMl', 'Past ML']];
function AnalysisPanel({ employees, setModal, csmSeasonality }) {
  const [view, setView] = useState('appraisal');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {ANALYSIS_VIEWS.map(([key, label]) => (
          <div key={key} onClick={() => setView(key)} style={{ cursor: 'pointer', border: `1px solid ${view === key ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.1)'}`, background: view === key ? 'rgba(99,102,241,0.14)' : 'transparent', color: view === key ? '#A5A7FA' : '#8A90A8', borderRadius: 10, padding: '9px 16px', fontSize: 13, fontWeight: view === key ? 600 : 400 }}>{label}</div>
        ))}
      </div>
      {view === 'appraisal' && <AppraisalImpactView employees={employees} setModal={setModal} index={csmSeasonality || {}} />}
      {view === 'rnr' && <RnrWinnersSection employees={employees} setModal={setModal} />}
      {view === 'rnrImpact' && <AppraisalImpactView employees={employees} setModal={setModal} mode="rnr" index={csmSeasonality || {}} />}
      {view === 'paImpact' && <AppraisalImpactView employees={employees} setModal={setModal} mode="pa" index={csmSeasonality || {}} />}
      {view === 'pipImpact' && <AppraisalImpactView employees={employees} setModal={setModal} mode="pip" index={csmSeasonality || {}} />}
      {view === 'pastMl' && <PastMlSection employees={employees} setModal={setModal} />}
    </div>
  );
}

// Past maternity-leave (ML) cases: who, when they were on ML, and the six
// months before it, month by month. A static snapshot (lib/pastMl.js, built by
// scripts/gen-past-ml.mjs) — review only, never fed into the Worry Index, PA
// or PIP.
const ML_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const mlMonth = (ym) => { const [y, m] = ym.split('-'); return `${ML_MONTHS[Number(m) - 1]} ${y}`; };
const mlDay = (d) => { const [y, m, dd] = d.split('-'); return `${Number(dd)} ${ML_MONTHS[Number(m) - 1]} ${y}`; };
function fmtMl(kind, v) {
  if (v == null) return '—';
  if (kind === 'money') return Math.abs(v) >= 100000 ? `${v < 0 ? '-' : ''}₹${(Math.abs(v) / 100000).toFixed(1)}L` : `₹${Math.round(v / 1000)}k`;
  if (kind === 'pct') return `${v}%`;
  if (kind === 'hours') return `${v}h`;
  return String(v);
}
function PastMlSection({ employees, setModal }) {
  const [team, setTeam] = useState('Trainer');
  const [search, setSearch] = useState('');
  const byId = new Map(employees.map((e) => [e.id, e]));
  const q = search.trim().toLowerCase();
  const cases = PAST_ML.cases.filter((c) => c.team === team && (!q || c.name.toLowerCase().includes(q)));
  const chip = (active, label, onClick) => (
    <div key={label} onClick={onClick} style={{ cursor: 'pointer', border: `1px solid ${active ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.1)'}`, background: active ? 'rgba(99,102,241,0.14)' : 'transparent', color: active ? '#A5A7FA' : '#8A90A8', borderRadius: 999, padding: '6px 14px', fontSize: 12.5 }}>{label}</div>
  );
  const th = { fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase' };
  const cols = 'minmax(0,1.7fr) repeat(6,minmax(0,1fr))';
  const approvalColor = (a) => (a === 'Approved' ? '#5EEAD4' : a === 'In process' ? '#F59E0B' : '#F87171');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div className="disp" style={{ fontSize: 20, fontWeight: 600 }}>Past ML</div>
        <span style={{ width: 6 }} />
        {['Trainer', 'Sales'].map((t) => chip(team === t, `${t} (${PAST_ML.cases.filter((c) => c.team === t).length})`, () => setTeam(t)))}
      </div>
      <div style={{ fontSize: 12.5, color: '#8A90A8', lineHeight: 1.6 }}>
        Everyone who has gone on maternity leave, whether or not it was approved, and the six months before it started — month by month. {team === 'Trainer' ? 'Utilisation %, assignments started, Teams meetings, tech calls taken and converted.' : 'True NR, SCs raised and Teams meetings month by month, then the target for each of the last 4 full quarters: target, True NR for the quarter, and achieved % (True NR only).'} Meetings are the Teams meetings on the calendar (cancelled and declined left out) — scheduled, not proof of attendance. “—” means no data for that month. Review only — not used in the Worry Index, PA or PIP. Snapshot {PAST_ML.generated}.
      </div>
      <input value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder={`Search ${team.toLowerCase()} by name…`} style={{ border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '9px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
      {cases.map((c) => {
        const emp = byId.get(c.id);
        return (
          <div key={c.id} style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, background: 'rgba(255,255,255,0.02)', overflow: 'hidden' }}>
            <div style={{ padding: '13px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
              <span onClick={emp ? () => setModal(emp) : undefined} style={{ fontSize: 14.5, fontWeight: 600, cursor: emp ? 'pointer' : 'default', textDecoration: emp ? 'underline' : 'none', textUnderlineOffset: 3 }}>{c.name}</span>
              <span style={{ fontSize: 12.5, color: '#A8AEC4' }}>On ML: <b style={{ color: '#E4E6F0' }}>{mlDay(c.mlFrom)} → {mlDay(c.mlTo)}</b> · <span style={{ color: approvalColor(c.approval) }}>{c.approval === 'Rejected' ? 'Not approved' : c.approval}</span></span>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: cols, gap: 8, padding: '9px 18px', borderBottom: '1px solid rgba(255,255,255,0.06)', ...th }}>
              <span>6 months before ML</span>{c.months.map((m) => <span key={m} style={{ textAlign: 'right' }}>{mlMonth(m)}</span>)}
            </div>
            {c.rows.map((r) => (
              <div key={r.key} style={{ display: 'grid', gridTemplateColumns: cols, gap: 8, padding: '9px 18px', borderBottom: '1px solid rgba(255,255,255,0.04)', fontSize: 12.5, alignItems: 'center' }}>
                <span style={{ color: '#A8AEC4' }}>{r.label}</span>
                {r.values.map((v, i) => <span key={i} className="mono" style={{ textAlign: 'right', color: v == null ? '#5C6178' : v < 0 ? '#F87171' : '#E4E6F0' }}>{fmtMl(r.kind, v)}</span>)}
              </div>
            ))}
            {c.quarters && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.7fr) repeat(4,minmax(0,1.5fr))', gap: 8, padding: '9px 18px', borderTop: '1px solid rgba(255,255,255,0.08)', borderBottom: '1px solid rgba(255,255,255,0.06)', ...th }}>
                  <span>Target by quarter (last 4 full quarters)</span>{c.quarters.map((q) => <span key={q.label} style={{ textAlign: 'right' }}>{q.label}</span>)}
                </div>
                {[['Target', 'target', 'money'], ['True NR', 'trueNr', 'money'], ['Achieved (True NR ÷ target)', 'ach', 'pct']].map(([label, key, kind]) => (
                  <div key={key} style={{ display: 'grid', gridTemplateColumns: 'minmax(0,1.7fr) repeat(4,minmax(0,1.5fr))', gap: 8, padding: '9px 18px', borderBottom: '1px solid rgba(255,255,255,0.04)', fontSize: 12.5, alignItems: 'center' }}>
                    <span style={{ color: '#A8AEC4' }}>{label}</span>
                    {c.quarters.map((q) => <span key={q.label} className="mono" style={{ textAlign: 'right', color: q[key] == null ? '#5C6178' : key === 'ach' ? (q[key] >= 100 ? '#5EEAD4' : '#E4E6F0') : q[key] < 0 ? '#F87171' : '#E4E6F0' }}>{fmtMl(kind, q[key])}</span>)}
                  </div>
                ))}
              </>
            )}
          </div>
        );
      })}
      {!cases.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No one matches.</div>}
    </div>
  );
}

// Shown next to a name when Koenig has a resignation date: the person stays on the
// dashboard, with all their data, until their last working day arrives.
// "Maternity" tag under a name while the person's leave is on (lib/maternity.js).
function MaternityBadge({ e }) {
  const l = e ? maternityNow(e.id) : null;
  if (!l) return null;
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmt = (d) => { const [y, m, dd] = String(d).split('-'); return `${Number(dd)} ${M[Number(m) - 1]} ${y}`; };
  return (
    <span title={`Maternity leave ${fmt(l.from)} to ${fmt(l.to)}${l.approval === 'In process' ? ' (approval in process)' : ''}`} style={{ alignSelf: 'flex-start', fontSize: 9.5, letterSpacing: '.04em', padding: '2px 8px', borderRadius: 999, background: 'rgba(244,114,182,0.14)', color: '#F472B6', border: '1px solid rgba(244,114,182,0.35)', textTransform: 'uppercase' }}>
      Maternity
    </span>
  );
}

// Shown on a dashboard-issued PA/PIP whose post to RMS failed: the record exists only here until it is
// re-posted. Retry re-sends it (the server only re-sends a row still marked failed, so no duplicates).
function RmsBadge({ e }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  if (e.rmsStatus !== 'failed') return null;
  const retry = async (ev) => {
    ev.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/employees/${e.id}/rms-retry`, { method: 'POST' });
      const json = await res.json();
      window.alert(json.ok ? `Posted to RMS for ${e.name}.` : `RMS still not updated: ${json.error}`);
      if (json.ok) router.refresh();
    } catch (err) {
      window.alert(`Retry failed: ${err.message}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span title={e.rmsError || ''} style={{ display: 'inline-flex', gap: 6, alignItems: 'center', fontSize: 10.5, color: '#F87171', background: 'rgba(244,63,94,0.1)', border: '1px solid rgba(244,63,94,0.3)', borderRadius: 6, padding: '3px 7px', width: 'fit-content' }}>
      ⚠ Not in RMS
      <button onClick={retry} disabled={busy} style={{ cursor: busy ? 'default' : 'pointer', background: 'rgba(255,255,255,0.08)', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', borderRadius: 4, padding: '1px 6px', fontSize: 10.5 }}>{busy ? 'Posting…' : 'Retry'}</button>
    </span>
  );
}

function ResignedBadge({ e }) {
  const mat = <MaternityBadge e={e} />;
  if (!e || !e.resignedOn) return mat;
  const M = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const fmt = (d) => {
    const [y, m, dd] = String(d).slice(0, 10).split('-');
    return `${Number(dd)} ${M[Number(m) - 1]}${y === String(new Date().getFullYear()) ? '' : ' ' + y}`;
  };
  const tip = `Resigned on ${fmt(e.resignedOn)}${e.lastWorkingDay ? `, last working day ${fmt(e.lastWorkingDay)}` : ' (no last working day recorded yet)'}`;
  return (
    <>
    {mat}
    <span title={tip} style={{ alignSelf: 'flex-start', fontSize: 9.5, letterSpacing: '.04em', padding: '2px 8px', borderRadius: 999, background: 'rgba(245,158,11,0.14)', color: '#F59E0B', border: '1px solid rgba(245,158,11,0.4)', whiteSpace: 'nowrap' }}>
      Resigned{e.lastWorkingDay ? ` · LWD ${fmt(e.lastWorkingDay)}` : ''}
    </span>
    </>
  );
}

// On-demand list of the exact working days behind one low-activity signal. The
// default view only shows "X of Y working days"; this opens when someone asks.
// Only dates are kept (no click counts, menus or email details).
const LOW_ACTIVITY_SIGNALS = {
  'Low RMS activity (under 5 clicks a day)': { which: 'rms', title: 'Days with under 5 RMS clicks', note: 'Counted over every RMS menu. Weekends and approved-leave days are not included.' },
  'No emails sent (low email activity)': { which: 'email', title: 'Days with no email sent', note: 'Based on Outlook Sent Items — mail received does not count. Weekends and approved-leave days are not included. Email history is collected from late September, so earlier days are not covered.' },
  'Days with no meeting attended': { which: 'meeting', title: 'Days with no Teams meeting attended', note: 'Based on stored Teams call records, which only start on 20 Sep 2026. Weekends and approved-leave days are not included.' },
};
function LowActivityDaysModal({ emp, signalLabel, since, until, windowLabel, onClose }) {
  const def = LOW_ACTIVITY_SIGNALS[signalLabel];
  const r = lowActivityDays(emp, def.which, since, until);
  const byMonth = new Map();
  for (const d of r?.days || []) { const k = d.slice(0, 7); if (!byMonth.has(k)) byMonth.set(k, []); byMonth.get(k).push(d); }
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 70 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{def.title}</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.name} · {windowLabel}{r && r.total ? ` · ${r.flagged} of ${r.total} working days` : ''}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '16px 24px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          {byMonth.size === 0 && <div style={{ fontSize: 13, color: '#8A90A8' }}>No low days in this window.</div>}
          {[...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([k, list0]) => {
            const list = [...list0].sort().reverse();
            const [y, m] = k.split('-');
            return (
              <div key={k}>
                <div className="mono" style={{ fontSize: 10, letterSpacing: '.1em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 7 }}>{MONTHS[Number(m) - 1]} {y} · {list.length} day{list.length === 1 ? '' : 's'}</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  {list.map((d) => (
                    <span key={d} className="mono" style={{ fontSize: 11.5, color: '#E4E6F0', border: '1px solid rgba(255,255,255,0.12)', background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: '4px 9px' }}>
                      {WD[new Date(`${d}T00:00:00Z`).getUTCDay()]} {Number(d.slice(8))}
                    </span>
                  ))}
                </div>
              </div>
            );
          })}
          <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.5 }}>{def.note} Only the dates are kept — not click counts, menus or email details.</div>
        </div>
      </div>
    </div>
  );
}

// Rewards & Recognition winners by quarter. Winners are linked to dashboard
// employees by employee code where the sheet has one (Q3), otherwise by exact
// name, so the list can show their team and Worry band.
function RnrWinnersSection({ employees, setModal }) {
  const quarters = [...new Set(RNR_WINNERS.map((w) => `${w.quarter} ${w.year}`))].sort((a, b) => quarterRank(b) - quarterRank(a));
  const [quarter, setQuarter] = useState(quarters[0]);
  const [search, setSearch] = useState('');
  const link = rnrLinker(employees);
  const chip = (active, label, onClick) => (
    <div key={label} onClick={onClick} style={{ cursor: 'pointer', border: `1px solid ${active ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.1)'}`, background: active ? 'rgba(99,102,241,0.14)' : 'transparent', color: active ? '#A5A7FA' : '#8A90A8', borderRadius: 10, padding: '7px 12px', fontSize: 12.5 }}>{label}</div>
  );
  const list = RNR_WINNERS.filter((w) => `${w.quarter} ${w.year}` === quarter).map((w) => ({ ...w, emp: link(w) }));
  const q = search.trim().toLowerCase();
  const shown = list.filter((w) => !q || w.name.toLowerCase().includes(q) || w.category.toLowerCase().includes(q));
  const counts = new Map();
  list.forEach((w) => counts.set(w.name, (counts.get(w.name) || 0) + 1));
  const repeat = [...counts.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  const cats = new Set(list.map((w) => w.category));
  const stats = [
    ['Awards', cats.size, '#5EEAD4'],
    ['Winners', counts.size, '#A5A7FA'],
    ['Multiple awards', repeat.length, '#F59E0B'],
    ['In dashboard', list.filter((w) => w.emp).length, '#C7CBDA'],
  ];
  const cols = 'minmax(0,2fr) minmax(0,1.3fr) minmax(0,1.2fr) minmax(0,1fr)';
  // Group rows under their award so a category with several winners reads as one block.
  const groups = [];
  shown.forEach((w) => { const g = groups.find((x) => x.category === w.category); if (g) g.rows.push(w); else groups.push({ category: w.category, rows: [w] }); });

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div className="disp" style={{ fontSize: 20, fontWeight: 600 }}>RnR Winners</div>
        <span style={{ width: 6 }} />
        {quarters.map((qt) => chip(quarter === qt, qt, () => setQuarter(qt)))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${stats.length},1fr)`, gap: 10 }}>
        {stats.map(([label, n, color]) => (
          <div key={label} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.03)', borderRadius: 14, padding: '12px 14px' }}>
            <div className="disp" style={{ fontSize: 22, fontWeight: 600, color }}>{n}</div>
            <div style={{ fontSize: 11.5, color: '#8A90A8', marginTop: 2 }}>{label}</div>
          </div>
        ))}
      </div>
      {repeat.length > 0 && (
        <div style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(245,158,11,0.06)', borderRadius: 14, padding: '12px 16px', fontSize: 12.5, color: '#A8AEC4', lineHeight: 1.6 }}>
          Won more than one award in {quarter}: {repeat.map(([n, c]) => `${n} (${c})`).join(' · ')}
        </div>
      )}
      <input value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder="Search by winner or award…" style={{ border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '9px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
      <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, background: 'rgba(255,255,255,0.02)', overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <span>Award</span><span>Winner</span><span>Designation</span><span>Dashboard</span>
        </div>
        {groups.map((g) => g.rows.map((w, i) => {
          const b = w.emp && w.emp.score != null ? band(w.emp.score) : null;
          return (
            <div key={`${g.category}-${w.name}`} style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, padding: '12px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: i === 0 ? '#C7CBDA' : '#8A90A8', fontSize: 12.5, lineHeight: 1.4 }}>{g.category}</span>
              <span style={{ fontWeight: 600 }}>{w.name}</span>
              <span style={{ color: '#A8AEC4', fontSize: 12.5 }}>{w.designation || '—'}{w.location ? <span style={{ display: 'block', fontSize: 11, color: '#6E7488' }}>{w.location}</span> : null}</span>
              {w.emp
                ? <span onClick={() => setModal(w.emp)} style={{ cursor: 'pointer', fontSize: 11.5, color: b ? b.color : '#A8AEC4', textDecoration: 'underline', textUnderlineOffset: 3 }}>{w.emp.team}{b ? ` · ${b.label}` : ''}</span>
                : <span style={{ fontSize: 11.5, color: '#5C6178' }}>Not tracked</span>}
            </div>
          );
        }))}
        {!shown.length && <div style={{ padding: 18, fontSize: 12.5, color: '#6E7488' }}>No winners match.</div>}
      </div>
      <div style={{ fontSize: 11.5, color: '#6E7488' }}>“Dashboard” links to the employee record — by employee code for Q3, by exact name for Q1 and Q2.</div>
    </div>
  );
}

// F2F (face-to-face) event attendees, grouped by quarter. Attendees are
// matched to dashboard employees by email so the list can also show their
// team and current Worry band; people with no match (e.g. HR/admin, EAs not
// tracked in the dashboard) still appear from the event sheet itself.
function F2fAttendeesSection({ employees, setModal }) {
  const quarters = [...new Set(F2F_EVENTS.map((ev) => `${ev.quarter} ${ev.year}`))].sort((a, b) => quarterRank(b) - quarterRank(a));
  const [quarter, setQuarter] = useState(quarters[0]);
  const [search, setSearch] = useState('');
  const [flag, setFlag] = useState(null);
  const [open, setOpen] = useState(null);
  const byEmail = new Map(employees.filter((e) => e.email).map((e) => [e.email.toLowerCase(), e]));
  const events = newestFirst(F2F_EVENTS.filter((ev) => `${ev.quarter} ${ev.year}` === quarter), 'date');
  const fmtDay = (d) => { const [y, m, day] = d.split('-'); return `${day} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`; };
  const chip = (active, label, onClick) => (
    <div key={label} onClick={onClick} style={{ cursor: 'pointer', border: `1px solid ${active ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.1)'}`, background: active ? 'rgba(99,102,241,0.14)' : 'transparent', color: active ? '#A5A7FA' : '#8A90A8', borderRadius: 10, padding: '7px 12px', fontSize: 12.5 }}>{label}</div>
  );
  const FLAGS = [['presenter', 'Presenters', (a) => a.presenter], ['speaker', 'Speakers', (a) => a.isSpeaker], ['hr', 'HR / Admin', (a) => a.isHr], ['matched', 'In dashboard', (a) => a.emp], ['unmatched', 'Not in dashboard', (a) => !a.emp]];
  const cols = 'minmax(0,1.5fr) minmax(0,1.4fr) minmax(0,.8fr) minmax(0,1fr) minmax(0,1fr)';
  const tally = (list, fn) => { const m = new Map(); list.forEach((a) => { const k = fn(a) || '—'; m.set(k, (m.get(k) || 0) + 1); }); return [...m.entries()].sort((a, b) => b[1] - a[1]); };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <div className="disp" style={{ fontSize: 20, fontWeight: 600 }}>F2F Attendees</div>
        <span style={{ width: 6 }} />
        {quarters.map((q) => chip(quarter === q, q, () => { setQuarter(q); setOpen(null); }))}
      </div>
      {events.map((ev) => {
        const list = ev.attendees.map((a) => ({ ...a, emp: byEmail.get(a.email) || null }));
        const q = search.trim().toLowerCase();
        const flagFn = FLAGS.find((f) => f[0] === flag)?.[2];
        const shown = list.filter((a) => (!q || a.name.toLowerCase().includes(q) || a.department.toLowerCase().includes(q)) && (!flagFn || flagFn(a)));
        const stats = [
          ['Attended', list.filter((a) => a.signedIn).length, '#5EEAD4'],
          ['Presenters', list.filter((a) => a.presenter).length, '#A5A7FA'],
          ['Speakers', list.filter((a) => a.isSpeaker).length, '#A5A7FA'],
          ['Seated', list.filter((a) => a.seated).length, '#C7CBDA'],
          ['In dashboard', list.filter((a) => a.emp).length, '#F59E0B'],
        ];
        const breakdowns = [['By department', tally(list, (a) => a.department)], ['By seniority', tally(list, (a) => a.seniority)]];
        return (
          <div key={ev.id} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={{ fontSize: 13, color: '#A8AEC4' }}><b style={{ color: '#E4E6F0' }}>{ev.name}</b> · {fmtDay(ev.date)} · {list.length} on the attendee sheet</div>
            <div style={{ display: 'grid', gridTemplateColumns: `repeat(${stats.length},1fr)`, gap: 10 }}>
              {stats.map(([label, n, color]) => (
                <div key={label} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.03)', borderRadius: 14, padding: '12px 14px' }}>
                  <div className="disp" style={{ fontSize: 22, fontWeight: 600, color }}>{n}</div>
                  <div style={{ fontSize: 11.5, color: '#8A90A8', marginTop: 2 }}>{label}</div>
                </div>
              ))}
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 10 }}>
              {breakdowns.map(([title, rows]) => (
                <div key={title} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 14, padding: '12px 14px' }}>
                  <div className="mono" style={{ fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 8 }}>{title}</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 150, overflow: 'auto' }}>
                    {rows.map(([k, n]) => (
                      <div key={k} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}><span style={{ color: '#A8AEC4' }}>{k}</span><span className="mono" style={{ color: '#C7CBDA' }}>{n}</span></div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <input value={search} onChange={(ev2) => setSearch(ev2.target.value)} placeholder="Search by name or department…" style={{ flex: 1, minWidth: 220, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '9px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
              {FLAGS.map(([key, label]) => chip(flag === key, label, () => setFlag(flag === key ? null : key)))}
            </div>
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, background: 'rgba(255,255,255,0.02)', overflow: 'hidden' }}>
              <div style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
                <span>Attendee</span><span>Role</span><span>Seniority</span><span>Role at event</span><span>Dashboard</span>
              </div>
              {shown.map((a) => {
                const isOpen = open === a.email;
                const b = a.emp && a.emp.score != null ? band(a.emp.score) : null;
                return (
                  <Fragment key={a.email}>
                    <div className="hoverrow" onClick={() => setOpen(isOpen ? null : a.email)} style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, padding: '12px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', fontSize: 13 }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 600 }}>{a.name}</span>
                        <span style={{ fontSize: 11, color: '#6E7488', overflow: 'hidden', textOverflow: 'ellipsis' }}>{a.email}</span>
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ color: '#C7CBDA', fontSize: 12.5 }}>{a.title || '—'}</span>
                        <span style={{ fontSize: 11, color: '#6E7488' }}>{a.department || '—'}</span>
                      </div>
                      <span style={{ color: '#A8AEC4', fontSize: 12.5 }}>{a.seniority || '—'}</span>
                      <span style={{ fontSize: 11.5, color: '#A5A7FA' }}>{[a.presenter && 'Presenter', a.isSpeaker && 'Speaker', a.isHr && 'HR / Admin', !a.seated && 'Not seated'].filter(Boolean).join(' · ') || 'Attendee'}</span>
                      {a.emp
                        ? <span onClick={(ev2) => { ev2.stopPropagation(); setModal(a.emp); }} style={{ fontSize: 11.5, color: b ? b.color : '#A8AEC4', textDecoration: 'underline', textUnderlineOffset: 3 }}>{a.emp.team}{b ? ` · ${b.label}` : ''}</span>
                        : <span style={{ fontSize: 11.5, color: '#5C6178' }}>Not tracked</span>}
                    </div>
                    {isOpen && (
                      <div style={{ padding: '12px 18px 16px', borderBottom: '1px solid rgba(255,255,255,0.05)', background: 'rgba(255,255,255,0.015)', fontSize: 12.5, color: '#A8AEC4', lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>
                        {a.bio || 'No bio submitted.'}
                      </div>
                    )}
                  </Fragment>
                );
              })}
              {!shown.length && <div style={{ padding: 18, fontSize: 12.5, color: '#6E7488' }}>No attendees match.</div>}
            </div>
            <div style={{ fontSize: 11.5, color: '#6E7488' }}>Click a row for the attendee's bio. “Dashboard” links to their employee record when their email matches an employee here.</div>
          </div>
        );
      })}
    </div>
  );
}

/* ---------- app chrome ---------- */

// "True NR" (old Get Employee NR API: net of salary and marketing cost) sits
// next to the newer "NR (before salary and marketing cost)" feed. True NR only
// is stored for every month since joining; months before joining show "—".
const NR_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const nrMonthKey = (monthsAgo) => {
  const d = new Date(new Date().getFullYear(), new Date().getMonth() - monthsAgo, 1);
  return `${NR_MONTHS[d.getMonth()]}-${d.getFullYear()}`;
};
// Classes, ILO sessions and mock sessions are training, not external meetings — their outside attendees are learners.
const TRAINING_TITLE = [
  /^\s*(classroom|ilo|ilt)\s*:|for course:|mock id|qubits mock/i,
  // batch titles: "CCNA,19-October-2026,10062938", '"CBRCOR", 10066674, 21-sept-2026'
  /^\W*[A-Za-z0-9 .\-]{2,14}\W*,\s*(\d{6,}|\d{1,2}[-\s][A-Za-z0-9]+[-\s]\d{2,4})/,
  // course-code titles ("PL-300T00: Design and Manage ...") and TBT sessions
  /^\W*[A-Z]{1,4}-?\d{2,4}[A-Z]?\d*\s*:|_TBT_|\bTBT\b/,
  // webinars, masterclasses, online / mock sessions
  /webinar|masterclass|online session|mock session|youtube live/i,
];
const isTraining = (title) => TRAINING_TITLE.some((re) => re.test(title || ''));
const fmtLakhs = (n) => '₹' + (n / 100000).toFixed(1) + 'L';
// Trailing six calendar months (M1 oldest .. M6 current), same layout as the NR columns.
const trueNrSix = (e) => {
  const byMonth = new Map((e.trueNrDetails || []).map((m) => [m.month, m.trueNr]));
  return [5, 4, 3, 2, 1, 0].map((ago) => (byMonth.has(nrMonthKey(ago)) ? fmtLakhs(byMonth.get(nrMonthKey(ago))) : '—'));
};

// Small corner "i" — click for when each API feed last synced. Fed by the
// feed_runs table (lib/jobStatus.js), written on every sync run. A feed is
// flagged stale if its last success is over 36h old (the full sync is daily).
const FEED_STALE_HOURS = 36;
function SyncStatus({ feedRuns }) {
  const [open, setOpen] = useState(false);
  const runs = feedRuns || [];
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' IST' : 'never');
  const rows = runs.map((r) => {
    const stale = !r.last_ok_at || Date.now() - new Date(r.last_ok_at).getTime() > FEED_STALE_HOURS * 3600000;
    const state = r.status === 'error' ? 'error' : stale ? 'stale' : 'ok';
    return { ...r, state };
  });
  const bad = rows.filter((r) => r.state !== 'ok').length;
  const COLORS = { ok: '#34D399', stale: '#FBBF24', error: '#F87171' };
  return (
    <>
      <div onClick={() => setOpen((o) => !o)} title="Data sync status"
        style={{ position: 'fixed', right: 18, bottom: 18, zIndex: 50, width: 26, height: 26, borderRadius: '50%', cursor: 'pointer', background: 'rgba(20,24,38,0.9)', border: `1px solid ${bad ? COLORS.error : 'rgba(255,255,255,0.18)'}`, color: bad ? COLORS.error : '#9BA1B8', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 13, fontStyle: 'italic', fontFamily: 'serif', fontWeight: 700 }}>i</div>
      {open && (
        <div style={{ position: 'fixed', right: 18, bottom: 52, zIndex: 50, width: 380, maxHeight: '70vh', overflowY: 'auto', background: '#12151F', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 12, padding: '12px 14px', boxShadow: '0 12px 40px rgba(0,0,0,0.5)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
            <div className="mono" style={{ fontSize: 10.5, letterSpacing: '.1em', color: '#8A90A8', textTransform: 'uppercase' }}>Data sync status</div>
            <span onClick={() => setOpen(false)} style={{ cursor: 'pointer', color: '#8A90A8', fontSize: 14, lineHeight: 1 }}>×</span>
          </div>
          {rows.length === 0 && <div style={{ fontSize: 12, color: '#8A90A8' }}>No sync runs recorded yet — this fills in after the next sync.</div>}
          {rows.map((r) => (
            <div key={r.feed} style={{ padding: '6px 0', borderTop: '1px solid rgba(255,255,255,0.05)' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: COLORS[r.state], flex: 'none' }} />
                <span style={{ flex: 1, color: '#E6E8F2' }}>{r.feed}</span>
                <span style={{ color: '#8A90A8', fontSize: 11.5 }}>{fmt(r.last_ok_at)}</span>
              </div>
              {r.state === 'error' && <div style={{ fontSize: 11, color: '#F0AFAF', marginLeft: 15 }}>Last attempt {fmt(r.ran_at)} failed: {r.message || 'unknown error'}</div>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}

// Surfaces the last-known failure for weeklyreport / weeklyresponsereport /
// report15 (see lib/jobStatus.js) — one row per job, so at most 3 lines.
// Dismissing only hides it for this browser tab; it reappears on the next
// full page load until that job actually succeeds again, since the
// underlying failure is still true.
function JobFailureBanner({ failedJobs }) {
  const [dismissed, setDismissed] = useState(false);
  if (!failedJobs?.length || dismissed) return null;
  return (
    <div style={{ margin: '14px 28px 0', border: '1px solid rgba(244,63,94,0.35)', background: 'rgba(244,63,94,0.1)', borderRadius: 12, padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 6 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div className="mono" style={{ fontSize: 10.5, letterSpacing: '.1em', color: '#F87171', textTransform: 'uppercase' }}>Email trigger failed</div>
        <span onClick={() => setDismissed(true)} style={{ cursor: 'pointer', color: '#8A90A8', fontSize: 13, lineHeight: 1 }}>×</span>
      </div>
      {failedJobs.map((j) => (
        <div key={j.job} style={{ fontSize: 12.5, color: '#F0AFAF' }}>
          <b>{JOB_LABELS[j.job] || j.job}</b> — {j.message || 'Unknown error'}
          {j.ran_at && <span style={{ color: '#8A90A8' }}> · {new Date(j.ran_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} IST</span>}
        </div>
      ))}
    </div>
  );
}

function Sidebar({ screen, dept, go, njCount, deptCounts, graphCallsCount, paAlgoCount, analysisCount, paPipCount, newPaAlgoCount }) {
  return (
    <div style={{ width: 240, flex: 'none', background: 'linear-gradient(180deg,rgba(99,102,241,0.10),rgba(168,85,247,0.04))', borderRight: '1px solid rgba(255,255,255,0.07)', padding: '22px 14px', display: 'flex', flexDirection: 'column', gap: 26, position: 'sticky', top: 0, height: '100vh' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '0 8px' }}>
        <div className="disp" style={{ width: 34, height: 34, borderRadius: 9, background: 'linear-gradient(135deg,#6366F1,#A855F7)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: 14, color: '#fff' }}>EI</div>
        <div><div className="disp" style={{ fontWeight: 600, fontSize: 15, letterSpacing: '-0.01em' }}>EI Dashboard</div><div style={{ fontSize: 10.5, color: '#6E7488' }}>Extended Interview</div></div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
        <div className="mono" style={{ fontSize: 9.5, letterSpacing: '.16em', color: '#5C6178', padding: '0 10px 8px' }}>MONITOR</div>
        {NAV.map((n) => {
          const active = screen === n.screen && (!n.dept || n.dept === dept);
          const count = n.screen === 'overview' ? njCount : n.screen === 'graphcalls' ? graphCallsCount : n.screen === 'analysis' ? analysisCount : n.screen === 'paalgo' ? paAlgoCount : n.screen === 'newpaalgo' ? newPaAlgoCount : n.screen === 'papip' ? paPipCount : n.dept && deptCounts[n.dept] !== undefined ? deptCounts[n.dept] : n.count;
          return (
            <div key={n.label} onClick={() => go(n.screen, n.dept)}
              style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '9px 10px', borderRadius: 9, cursor: 'pointer', fontSize: 13.5, background: active ? 'rgba(99,102,241,0.22)' : 'transparent', color: active ? '#FFFFFF' : '#9BA1B8', fontWeight: active ? 600 : 400, borderLeft: `2px solid ${active ? '#6366F1' : 'transparent'}` }}>
              <span>{n.label}</span>
              <span className="mono" style={{ fontSize: 11, color: '#6E7488' }}>{count}</span>
            </div>
          );
        })}
      </div>
      <div style={{ marginTop: 'auto', border: '1px solid rgba(255,255,255,0.08)', borderRadius: 12, padding: 14, background: 'rgba(255,255,255,0.02)' }}>
        <div style={{ fontSize: 11.5, color: '#8A90A8', lineHeight: 1.5 }}>Next weekly send</div>
        <div className="mono" style={{ fontSize: 13, color: '#14B8A6', marginTop: 4 }}>Mon 09:00 IST</div>
      </div>
    </div>
  );
}

function Topbar({ screen, dept }) {
  const t = TITLES[screen];
  const title = screen === 'dept' ? dept : t[0];
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '20px 28px', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
      <div>
        <div className="disp" style={{ fontSize: 21, fontWeight: 600, letterSpacing: '-0.02em' }}>{title}</div>
        <div style={{ fontSize: 12.5, color: '#6E7488', marginTop: 2 }}>{t[1]}</div>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 7, border: '1px solid rgba(20,184,166,0.3)', background: 'rgba(20,184,166,0.08)', padding: '6px 12px', borderRadius: 999 }}>
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: '#14B8A6', animation: 'livepulse 1.8s infinite' }} />
          <span className="mono" style={{ fontSize: 10.5, letterSpacing: '.1em', color: '#14B8A6' }}>LIVE</span>
        </div>
        <div className="mono" style={{ fontSize: 11.5, color: '#6E7488' }}>27 Jul 2026</div>
        <div className="hoverbtn" style={{ border: '1px solid rgba(255,255,255,0.12)', borderRadius: 9, padding: '7px 14px', fontSize: 12.5, color: '#C7CBDA', cursor: 'pointer' }}>Refresh</div>
      </div>
    </div>
  );
}

/* ---------- screens ---------- */

function Overview({ employees, newJoiners, deptCounts, go, setModal }) {
  const activeEmployees = employees.filter((e) => e.active !== false);
  const counts = deptCounts;
  const pendingMailCount = activeEmployees.filter((e) => e.weeklyReportState === 'Pending').length;
  const chips = [
    { label: 'Sales', count: counts.Sales, bg: 'rgba(99,102,241,0.14)', border: 'rgba(99,102,241,0.35)', color: '#A5A7FA', dept: 'Sales' },
    { label: 'Trainer', count: counts.Trainer, bg: 'rgba(168,85,247,0.14)', border: 'rgba(168,85,247,0.35)', color: '#D8B4FE', dept: 'Trainer' },
    { label: 'PT', count: counts['PT Team'], bg: 'rgba(20,184,166,0.14)', border: 'rgba(20,184,166,0.35)', color: '#5EEAD4', dept: 'PT Team' },
    { label: 'FM', count: counts['FM Team'], bg: 'rgba(245,158,11,0.14)', border: 'rgba(245,158,11,0.35)', color: '#FCD34D', dept: 'FM Team' },
    { label: 'Recruitment', count: counts['Recruitment Team'], bg: 'rgba(244,114,182,0.14)', border: 'rgba(244,114,182,0.35)', color: '#F9A8D4', dept: 'Recruitment Team' },
  ];
  // Overview is a New Joiner dashboard — every widget on it stays scoped to
  // isNewJoiner (tenure < 182 days), not the wider isScoredEmployee/PA-PIP
  // population. A long-tenured PA/PIP veteran's "weeks since joining" signal
  // math (SCs raised, tech calls < 1/week — see lib/data.js) explodes into
  // scores in the thousands over years of tenure, which used to flood the
  // Critical count, the review queue and the open-cases tile with veterans
  // rather than actual new joiners. Those veterans are still fully visible
  // on the PA/PIP Detection screen — this restriction is Overview-only.
  const njActiveEmployees = activeEmployees.filter((e) => isNewJoiner(e.tenure));

  // Overview scores use the same default window as the Worry Index screen (last
  // 3 months), recomputed from the dated signals rather than the all-time score.
  const overviewWindow = WORRY_WINDOWS.find((w) => w.key === '3month');
  const overviewSince = windowSince(overviewWindow.days);
  const njWindowed = njActiveEmployees.map((e) => {
    const signalReport = computeSignalReport(e, { since: overviewSince });
    const signals = signalReport.filter((x) => x.status === 'fired');
    return { ...e, signalReport, signals, score: e.predScore ?? computeWorryScore(signals), trendNote: e.predNote ?? trendNoteFor(signals, overviewWindow.trendPhrase) };
  });
  // Worst-first — only NJs currently running a negative Worry Index score,
  // the ones that actually need review, not just the first 5 in DB order.
  const reviewQueue = njWindowed.map(decorate).filter((e) => e.score < 0).sort((a, b) => a.score - b.score);
  const paPipList = newestFirst(njActiveEmployees.filter((e) => e.status === 'PA Issued' || e.status === 'PIP Issued'), (e) => latestIssueIso(e)).map((e) => ({ name: e.name, due: e.due, type: e.status === 'PIP Issued' ? 'PIP' : 'PA', active: e.active, ...STATUS[e.status] }));
  // Real band breakdown across every currently-scored employee (was
  // hardcoded mock numbers — 7/11/13/11 — that never reflected live data).
  const scoredEmployees = njWindowed.filter((e) => e.score != null).map(decorate);
  const bandCounts = { Critical: 0, Low: 0, Medium: 0, Good: 0 };
  for (const e of scoredEmployees) bandCounts[e.bandLabel] = (bandCounts[e.bandLabel] || 0) + 1;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div style={{ display: 'grid', gridTemplateColumns: '1.25fr 1fr 1fr', gap: 16 }}>
        <div style={{ border: '1px solid rgba(99,102,241,0.28)', background: 'linear-gradient(150deg,rgba(99,102,241,0.16),rgba(99,102,241,0.03))', borderRadius: 16, padding: 20, animation: 'floatcard 6s ease-in-out infinite' }}>
          <div style={{ fontSize: 12, color: '#A8AEC4' }}>New Joiners Under Watch</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '8px 0 4px' }}><span className="disp" style={{ fontSize: 38, fontWeight: 600, letterSpacing: '-0.03em' }}>{newJoiners.length}</span><span style={{ fontSize: 11.5, color: '#6E7488' }}>joined last 6 months</span></div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            {chips.map((c) => (
              <div key={c.label} onClick={() => go('dept', c.dept)} style={{ cursor: 'pointer', border: `1px solid ${c.border}`, background: c.bg, color: c.color, borderRadius: 8, padding: '6px 11px', fontSize: 12, display: 'flex', gap: 7, alignItems: 'center' }}>
                <span>{c.label}</span><span className="mono" style={{ fontWeight: 600 }}>{c.count}</span>
              </div>
            ))}
          </div>
        </div>
        <div onClick={() => go('worryindex')} style={{ cursor: 'pointer', border: '1px solid rgba(244,63,94,0.25)', background: 'linear-gradient(150deg,rgba(244,63,94,0.13),rgba(244,63,94,0.02))', borderRadius: 16, padding: 20, animation: 'floatcard 6s ease-in-out infinite .6s' }}>
          <div style={{ fontSize: 12, color: '#A8AEC4' }}>Worry Index · Critical</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '8px 0 12px' }}><span className="disp" style={{ fontSize: 38, fontWeight: 600, letterSpacing: '-0.03em' }}>{bandCounts.Critical}</span><span style={{ fontSize: 11.5, color: '#6E7488' }}>of {scoredEmployees.length} scored NJs · last 3 months</span></div>
          <div style={{ display: 'flex', gap: 4, height: 8 }}>
            <div style={{ flex: bandCounts.Critical || 0.001, background: '#F43F5E', borderRadius: 3 }} />
            <div style={{ flex: bandCounts.Low || 0.001, background: '#F59E0B', borderRadius: 3 }} />
            <div style={{ flex: bandCounts.Medium || 0.001, background: '#6366F1', borderRadius: 3 }} />
            <div style={{ flex: bandCounts.Good || 0.001, background: '#14B8A6', borderRadius: 3 }} />
          </div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#6E7488', marginTop: 7 }}><span>Critical {bandCounts.Critical}</span><span>Low {bandCounts.Low}</span><span>Medium {bandCounts.Medium}</span><span>Good {bandCounts.Good}</span></div>
        </div>
        <div onClick={() => go('reports', null, 'Pending')} style={{ cursor: 'pointer', border: '1px solid rgba(245,158,11,0.25)', background: 'linear-gradient(150deg,rgba(245,158,11,0.13),rgba(245,158,11,0.02))', borderRadius: 16, padding: 20, animation: 'floatcard 6s ease-in-out infinite 1.2s' }}>
          <div style={{ fontSize: 12, color: '#A8AEC4' }}>Weekly progress mail pending NJs</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '8px 0 4px' }}><span className="disp" style={{ fontSize: 38, fontWeight: 600, letterSpacing: '-0.03em' }}>{pendingMailCount}</span><span style={{ fontSize: 11.5, color: '#6E7488' }}>haven't responded yet</span></div>
          <div style={{ marginTop: 12, border: '1px solid rgba(245,158,11,0.4)', color: '#F59E0B', borderRadius: 8, padding: '7px 12px', fontSize: 12, textAlign: 'center' }}>View pending NJs →</div>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1.55fr 1fr', gap: 16, alignItems: 'start' }}>
        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ padding: '16px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div><div className="disp" style={{ fontSize: 15, fontWeight: 600 }}>NJ Review Queue</div><div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 2 }}>Every NJ with a negative Worry Index score, worst first</div></div>
            <span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>click a row →</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1.6fr .8fr 1.1fr .9fr .7fr', padding: '10px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 10, letterSpacing: '.1em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
            <span>Employee</span><span>Team</span><span>Manager</span><span>Status</span><span style={{ textAlign: 'right' }}>Score</span>
          </div>
          <div style={{ maxHeight: 296, overflow: 'auto' }}>
            {reviewQueue.map((e) => (
              <div key={e.id} className="hoverrow" onClick={() => setModal(e)} style={{ display: 'grid', gridTemplateColumns: '1.6fr .8fr 1.1fr .9fr .7fr', padding: '13px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', fontSize: 13, ...e.rowStyle }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><span style={{ fontWeight: 600 }}>{e.name}</span><span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{e.id} · day {e.tenure}</span><ResignedBadge e={e} /></div>
                <span style={{ color: '#A8AEC4', fontSize: 12.5 }}>{e.team}</span>
                <span style={{ color: '#A8AEC4', fontSize: 12.5 }}>{e.manager}</span>
                <span style={e.statusLabel ? { justifySelf: 'start', fontSize: 11, padding: '4px 9px', borderRadius: 999, background: e.statusBg, color: e.statusColor, border: `1px solid ${e.statusBorder}` } : undefined}>{e.statusLabel}</span>
                <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontWeight: 600, color: e.bandColor }}>{e.scoreStr}</span>
              </div>
            ))}
            {!reviewQueue.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No NJ currently has a negative Worry Index score.</div>}
          </div>
        </div>

        <div style={{ ...card, overflow: 'hidden' }}>
          <div style={{ padding: '16px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)' }}><div className="disp" style={{ fontSize: 15, fontWeight: 600 }}>Employee Status</div><div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 2 }}>PA / PIP cases · {paPipList.length} open</div></div>
          <div style={{ maxHeight: 296, overflow: 'auto' }}>
            {paPipList.map((p) => (
              <div key={p.name} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 18px', borderBottom: '1px solid rgba(255,255,255,0.05)', opacity: p.active === false ? 0.45 : 1, filter: p.active === false ? 'grayscale(0.6)' : undefined }}>
                <div><div style={{ fontSize: 13, fontWeight: 600 }}>{p.name}</div><div style={{ fontSize: 11, color: '#6E7488', marginTop: 2 }}>due {p.due}</div></div>
                <span style={{ fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: p.bg, color: p.color, border: `1px solid ${p.border}` }}>{p.active === false ? 'Inactive' : p.type}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function Dept({ employees, dept, filter, setFilter, setModal }) {
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [njOnly, setNjOnly] = useState(true);
  const [nrMode, setNrMode] = useState('nr'); // Sales only: 'nr' | 'true'
  const [missing, setMissing] = useState([]);
  const toggleMissing = (key) => setMissing((m) => (m.includes(key) ? m.filter((k) => k !== key) : [...m, key]));
  const { openAlertPreview, alertModal } = useEmployeeActions();
  const [auditModal, setAuditModal] = useState(null);
  const [scModal, setScModal] = useState(null);
  const [examModal, setExamModal] = useState(null);
  const [negFbModal, setNegFbModal] = useState(null);
  const [assignmentsModal, setAssignmentsModal] = useState(null);
  const [skillsModal, setSkillsModal] = useState(null);
  const [inHouseSkillsModal, setInHouseSkillsModal] = useState(null);
  const [techCallsModal, setTechCallsModal] = useState(null);
  const [techCallsConvModal, setTechCallsConvModal] = useState(null);
  const [tbtModal, setTbtModal] = useState(null);
  const [shoddyModal, setShoddyModal] = useState(null);
  const [mgrFeedbackModal, setMgrFeedbackModal] = useState(null);
  const [videoModal, setVideoModal] = useState(null);
  const [pollsModal, setPollsModal] = useState(null);
  const [kgtModal, setKgtModal] = useState(null);
  const [fmInterviewsModal, setFmInterviewsModal] = useState(null);
  const [recruiterInterviewsModal, setRecruiterInterviewsModal] = useState(null);
  const [ideasModal, setIdeasModal] = useState(null);
  const deptEmpAllTenure = employees.filter((e) => e.team === dept);
  // New Joiners only (default) vs every tracked employee in this dept —
  // applied before the status cards below are computed, same as the active
  // filter, so "Total" and the table always agree on which population
  // they're counting instead of the toggle only narrowing the row list.
  const deptEmp = njOnly ? deptEmpAllTenure.filter((e) => isNewJoiner(e.tenure)) : deptEmpAllTenure;
  const pool = deptEmp.length ? deptEmp : employees;
  // Not to be Monitored / Under Watch is a status call, not a score call —
  // the weekly Worry Index score fluctuates, but an NJ stays under watch
  // until HR explicitly confirms them (status 'Confirmed', the "Mark
  // closed" action). Every other status (In Progress, PA Issued, PIP
  // Issued) counts as still under watch. Exited employees aren't monitored
  // either way, so both buckets — and Total — are active-only regardless of
  // the "Include inactives" toggle, and the two buckets always add up to
  // Total exactly.
  const activeDeptEmp = deptEmp.filter((e) => e.active !== false);
  // "Include inactives" only affects the row list below, not the status
  // cards above (those are a fixed "monitored population" concept).
  const visiblePool = includeInactive ? pool : pool.filter((e) => e.active !== false);
  const statusFiltered = filter === 'Confirmed' ? visiblePool.filter((e) => e.status === 'Confirmed')
    : filter === 'UnderWatch' ? visiblePool.filter((e) => e.status !== 'Confirmed')
    : filter === 'Alert' ? visiblePool.filter((e) => (e.predLevel ? e.predLevel === 'High concern' : band(e.score).label === 'Critical'))
    : visiblePool;
  const q = search.trim().toLowerCase();
  const searched = q ? statusFiltered.filter((e) => e.name.toLowerCase().includes(q) || String(e.id).toLowerCase().includes(q)) : statusFiltered;
  const missingDefs = missingFiltersFor(dept);
  const filtered = missing.length ? searched.filter((e) => missing.every((k) => missingDefs.find((d) => d.key === k)?.test(e))) : searched;
  const statusCards = [
    { label: 'Total', count: activeDeptEmp.length, color: '#A855F7', filterVal: null, isTotal: true },
    { label: 'Not to be Monitored', count: activeDeptEmp.filter((e) => e.status === 'Confirmed').length, color: '#14B8A6', filterVal: 'Confirmed' },
    { label: 'Under Watch', count: activeDeptEmp.filter((e) => e.status !== 'Confirmed').length, color: '#8B8CF6', filterVal: 'UnderWatch' },
    // Same Critical-band condition that puts the red "Alert" chip on a row
    // (see cells further below) — this just lets HR jump straight to that
    // subset instead of scanning for the chip.
    { label: 'Alert', count: activeDeptEmp.filter((e) => (e.predLevel ? e.predLevel === 'High concern' : band(e.score).label === 'Critical')).length, color: '#F87171', filterVal: 'Alert' },
  ].map((s) => ({ ...s, active: s.isTotal ? !filter : filter === s.filterVal }));
  // Raw sum, not run through the Worry Index scoring — shown plainly here so
  // the "Tech calls < 1 per week" signal's presence in the score doesn't
  // make the underlying count itself any harder to see at a glance.
  const salesTechCallsTotal = dept === 'Sales' ? activeDeptEmp.reduce((sum, e) => sum + (e.techCallsCount || 0), 0) : null;
  const baseHeads = METRIC_HEADS[dept] || METRIC_HEADS.Sales;
  const mh = dept === 'Sales' ? [...baseHeads, 'Neg. Audits', 'SCs Raised', 'Tech Calls', 'Shoddy Log', 'Mgr Feedback', 'Polls', 'KGT', 'Ideas', 'Video On', 'Common Index']
    : dept === 'Trainer' ? [...baseHeads, 'Exams', 'Neg. Feedback', 'Assignments', 'Skills', 'In-House Skills', 'Tech Calls', 'TBTs', 'Shoddy Log', 'Mgr Feedback', 'Polls', 'KGT', 'Ideas', 'Video On', 'Common Index']
    : [...baseHeads, 'Shoddy Log', ...(dept === 'FM Team' ? ['Interviews'] : dept === 'Recruitment Team' ? recruiterMonths().map((m) => m.label) : []), 'Mgr Feedback', 'Polls', 'KGT', 'Ideas', 'Video On', 'Common Index'];
  const rows = filtered.map((e) => {
    const d = decorate(e);
    const cells = baseHeads.map((_, i) => ({
      value: dept === 'Sales' && nrMode === 'true' ? trueNrSix(e)[i] : e.v[i],
      color: i === baseHeads.length - 1 ? (e.score < 0 ? '#F87171' : '#5EEAD4') : '#C7CBDA',
      onClick: null,
    }));
    if (dept === 'Sales') {
      cells.push({
        value: e.negAudits ?? '—',
        color: e.negAudits > 0 ? '#F87171' : e.negAudits === 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.negAudits > 0 ? () => setAuditModal(e) : null,
      });
      cells.push({
        value: e.scRaised ?? '—',
        color: e.scRaised > 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.scRaised > 0 ? () => setScModal(e) : null,
      });
      cells.push({
        value: e.techCallsCount ?? '—',
        color: e.techCallsCount > 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.techCallsCount > 0 ? () => setTechCallsModal(e) : null,
      });
      cells.push({
        value: e.active === false ? '—' : ((e.shoddyNegCount == null && e.shoddyPosCount == null) ? '—' : (e.shoddyNegCount ?? 0) + (e.shoddyPosCount ?? 0)),
        color: e.active === false ? '#6E7488' : (e.shoddyNegCount > 0 ? '#F87171' : e.shoddyPosCount > 0 ? '#5EEAD4' : '#6E7488'),
        onClick: e.active === false ? null : ((e.shoddyNegCount > 0 || e.shoddyPosCount > 0) ? () => setShoddyModal(e) : null),
      });
    }
    if (dept === 'Trainer') {
      const hasExamData = e.examPass !== null && e.examPass !== undefined;
      cells.push({
        value: hasExamData ? e.examPass : '—',
        color: hasExamData ? (e.examFail > 0 ? '#F87171' : '#5EEAD4') : '#6E7488',
        onClick: hasExamData ? () => setExamModal(e) : null,
      });
      cells.push({
        value: e.negFeedback ?? '—',
        color: e.negFeedback > 0 ? '#F87171' : e.negFeedback === 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.negFeedback > 0 ? () => setNegFbModal(e) : null,
      });
      cells.push({
        value: e.active === false ? '—' : (e.assignmentsCount ?? '—'),
        color: e.active === false ? '#6E7488' : (e.assignmentsCount > 0 ? '#5EEAD4' : '#6E7488'),
        onClick: e.active === false ? null : (e.assignmentsCount > 0 ? () => setAssignmentsModal(e) : null),
      });
      cells.push({
        value: e.skillsCount ?? '—',
        color: e.skillsCount > 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.skillsCount > 0 ? () => setSkillsModal(e) : null,
      });
      cells.push({
        value: e.inHouseSkillsCount ?? '—',
        color: e.inHouseSkillsCount > 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.inHouseSkillsCount > 0 ? () => setInHouseSkillsModal(e) : null,
      });
      cells.push({
        value: e.techCallsConverted ?? '—',
        color: e.techCallsConverted > 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.techCallsConverted !== null && e.techCallsConverted !== undefined ? () => setTechCallsConvModal(e) : null,
      });
      cells.push({
        value: e.tbtCount ?? '—',
        color: e.tbtCount > 0 ? '#5EEAD4' : '#6E7488',
        onClick: e.tbtCount > 0 ? () => setTbtModal(e) : null,
      });
      cells.push({
        value: e.active === false ? '—' : ((e.shoddyNegCount == null && e.shoddyPosCount == null) ? '—' : (e.shoddyNegCount ?? 0) + (e.shoddyPosCount ?? 0)),
        color: e.active === false ? '#6E7488' : (e.shoddyNegCount > 0 ? '#F87171' : e.shoddyPosCount > 0 ? '#5EEAD4' : '#6E7488'),
        onClick: e.active === false ? null : ((e.shoddyNegCount > 0 || e.shoddyPosCount > 0) ? () => setShoddyModal(e) : null),
      });
    }
    if (dept === 'PT Team' || dept === 'FM Team' || dept === 'Recruitment Team') {
      cells.push({
        value: e.active === false ? '—' : ((e.shoddyNegCount == null && e.shoddyPosCount == null) ? '—' : (e.shoddyNegCount ?? 0) + (e.shoddyPosCount ?? 0)),
        color: e.active === false ? '#6E7488' : (e.shoddyNegCount > 0 ? '#F87171' : e.shoddyPosCount > 0 ? '#5EEAD4' : '#6E7488'),
        onClick: e.active === false ? null : ((e.shoddyNegCount > 0 || e.shoddyPosCount > 0) ? () => setShoddyModal(e) : null),
      });
    }
    if (dept === 'FM Team') {
      cells.push({
        value: e.active === false ? '—' : (e.fmInterviewsCount ?? '—'),
        color: e.active === false ? '#6E7488' : (e.fmInterviewsCount > 0 ? '#5EEAD4' : '#6E7488'),
        onClick: e.active !== false && e.fmInterviewsCount > 0 ? () => setFmInterviewsModal(e) : null,
      });
    }
    if (dept === 'Recruitment Team') {
      for (const m of recruiterMonths()) {
        const n = e.recruiterInterviewsCount == null ? null : e.recruiterInterviewsDetails.filter((d) => d.date.startsWith(m.key)).reduce((sum, d) => sum + d.count, 0);
        cells.push({
          value: e.active === false || n == null ? '—' : n,
          color: e.active === false ? '#6E7488' : (n > 0 ? '#5EEAD4' : '#6E7488'),
          onClick: e.active !== false && n > 0 ? () => setRecruiterInterviewsModal({ emp: e, month: m }) : null,
        });
      }
    }
    cells.push({
      value: e.active === false ? '—' : (e.mgrFeedbackCount ?? '—'),
      color: e.active === false ? '#6E7488' : (e.mgrFeedbackCount > 0 ? '#5EEAD4' : '#6E7488'),
      onClick: e.active !== false && e.mgrFeedbackCount > 0 ? () => setMgrFeedbackModal(e) : null,
    });
    cells.push({
      value: e.active === false ? '—' : (e.pollsParticipated ?? '—'),
      color: e.active === false ? '#6E7488' : (e.pollsParticipated > 0 ? '#5EEAD4' : '#6E7488'),
      onClick: e.active !== false && e.pollsParticipated != null ? () => setPollsModal(e) : null,
    });
    cells.push({
      value: e.active === false ? '—' : (e.kgtCount ?? '—'),
      color: e.active === false ? '#6E7488' : (e.kgtCount > 0 ? '#5EEAD4' : '#6E7488'),
      onClick: e.active !== false && e.kgtCount > 0 ? () => setKgtModal(e) : null,
    });
    cells.push({
      value: e.active === false ? '—' : (e.ideasCount ?? '—'),
      color: e.active === false ? '#6E7488' : (e.ideasCount > 0 ? '#5EEAD4' : '#6E7488'),
      onClick: e.active !== false && e.ideasCount > 0 ? () => setIdeasModal(e) : null,
    });
    // % of qualifying Teams meetings (trailing 6 months, as stored) where the camera was on; the on / off counts are in the popup.
    // Every team counts all group Teams meetings (external meetings are tracked separately on Graph API Calls).
    const videoShown = e.videoMeetings >= VIDEO_MIN_MEETINGS_TO_SHOW;
    const videoPct = videoShown ? Math.round((e.videoOn / e.videoMeetings) * 100) : null;
    cells.push({
      value: e.active === false || !videoShown ? '—' : `${videoPct}%`,
      color: e.active === false || e.videoMeetings === 0 ? '#6E7488' : (videoShown ? (videoPct >= 60 ? '#5EEAD4' : videoPct >= 30 ? '#F59E0B' : '#F87171') : '#A8AEC4'),
      onClick: e.active !== false && e.videoMeetings > 0 ? () => setVideoModal(e) : null,
    });
    cells.push({
      value: e.active === false ? '—' : (e.commonIndexPoints ?? '—'),
      color: e.active === false || e.commonIndexPoints == null ? '#6E7488' : e.commonIndexPoints < 0 ? '#F87171' : e.commonIndexPoints > 0 ? '#5EEAD4' : '#C7CBDA',
      onClick: null,
    });
    return { ...d, cells };
  });
  // minmax(0,Nfr) instead of a bare Nfr — each row is its own grid container
  // (not a shared table), so a track will otherwise grow past its fr share
  // to fit a long name/value in that one row, throwing every column after
  // it out of alignment with the header and every other row.
  const gridCols = `minmax(0,1.5fr) minmax(0,.75fr) minmax(0,1fr) minmax(0,.55fr) repeat(${mh.length},minmax(0,.7fr)) minmax(0,.9fr) minmax(0,.7fr)`;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${dept === 'Sales' ? 5 : 4},1fr)`, gap: 10 }}>
        {statusCards.map((s) => (
          <div key={s.label} onClick={() => setFilter(s.isTotal ? null : (filter === s.filterVal ? null : s.filterVal))}
            style={{ cursor: 'pointer', border: `1px solid ${s.active ? s.color : 'rgba(255,255,255,0.09)'}`, background: s.active ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.025)', borderRadius: 12, padding: '13px 14px' }}>
            <div className="disp" style={{ fontSize: 24, fontWeight: 600, color: s.color, letterSpacing: '-0.02em' }}>{s.count}</div>
            <div style={{ fontSize: 11, color: '#A8AEC4', marginTop: 3, lineHeight: 1.3 }}>{s.label}</div>
          </div>
        ))}
        {dept === 'Sales' && (
          <div style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.025)', borderRadius: 12, padding: '13px 14px' }}>
            <div className="disp" style={{ fontSize: 24, fontWeight: 600, color: '#5EEAD4', letterSpacing: '-0.02em' }}>{salesTechCallsTotal}</div>
            <div style={{ fontSize: 11, color: '#A8AEC4', marginTop: 3, lineHeight: 1.3 }}>Total Tech Calls</div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          value={search}
          onChange={(ev) => setSearch(ev.target.value)}
          placeholder="Search by name or employee ID…"
          style={{ flex: 1, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }}
        />
        {dept === 'Sales' && <NrModeToggle value={nrMode} onChange={setNrMode} />}
        <NjOnlyToggle value={njOnly} onChange={setNjOnly} />
        <IncludeInactiveToggle value={includeInactive} onChange={setIncludeInactive} />
        <div onClick={() => setFilter(null)} style={{ border: '1px solid rgba(99,102,241,0.4)', background: 'rgba(99,102,241,0.1)', color: '#A5A7FA', borderRadius: 10, padding: '10px 14px', fontSize: 13, cursor: 'pointer', flex: 'none' }}>
          {filter ? `Filter: ${filter === 'Confirmed' ? 'Not to be Monitored' : filter === 'UnderWatch' ? 'Under Watch' : filter} ×` : 'No filter applied'}
        </div>
      </div>

      <MissingFilterChips defs={missingDefs} active={missing} onToggle={toggleMissing} />

      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <span>Employee</span><span>DOJ</span><span>Manager</span><span>Day</span>
          {mh.map((h) => <span key={h} style={{ textAlign: 'right' }}>{dept === 'Sales' && nrMode === 'true' ? h.replace(' NR', ' True NR') : h}</span>)}
          <span>Status</span><span></span>
        </div>
        {rows.map((e) => (
          <div key={e.id} className="hoverrow" onClick={() => setModal(e)} style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '13px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', fontSize: 13, ...e.rowStyle }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0 }}><span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.name}</span><span className="mono" style={{ fontSize: 10.5, color: '#6E7488', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.id}</span><ResignedBadge e={e} /><F2fBadge e={e} active={missing} /></div>
            <span style={{ color: '#A8AEC4', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.doj}</span>
            <span style={{ color: '#A8AEC4', fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{e.manager}</span>
            <span className="mono" style={{ fontSize: 11, color: '#8A90A8' }}>{e.tenure}</span>
            {e.cells.map((c, i) => (
              <span
                key={i}
                onClick={c.onClick ? (ev) => { ev.stopPropagation(); c.onClick(); } : undefined}
                style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: c.color, cursor: c.onClick ? 'pointer' : undefined, textDecoration: c.onClick ? 'underline' : undefined, textUnderlineOffset: 3 }}
              >{c.value}</span>
            ))}
            {e.statusLabel && <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: e.statusBg, color: e.statusColor, border: `1px solid ${e.statusBorder}` }}>{e.statusLabel}</span>}
            <div style={{ justifySelf: 'end' }} onClick={(ev) => ev.stopPropagation()}>
              {/* Same Alert action as the Critical band already gets, also
                  surfaced for any Trainer with a negative feedback report on
                  file — that's a direct signal worth an alert on its own,
                  independent of whether it's dragged the overall band down. */}
              {!e.inactive && ((e.bandLabel === 'Critical' || e.bandLabel === 'High concern') || (dept === 'Trainer' && e.negFeedback > 0)) && (
                <span onClick={() => openAlertPreview(e)} style={{ fontSize: 10.5, color: '#F87171', border: '1px solid rgba(244,63,94,0.4)', borderRadius: 7, padding: '4px 8px', cursor: 'pointer' }}>
                  Alert
                </span>
              )}
            </div>
          </div>
        ))}
        {!rows.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No employees match this filter.</div>}
      </div>
      {alertModal}
      {auditModal && <AuditRemarksModal emp={auditModal} onClose={() => setAuditModal(null)} />}
      {scModal && <ScListModal emp={scModal} onClose={() => setScModal(null)} />}
      {techCallsModal && <TechCallsModal emp={techCallsModal} onClose={() => setTechCallsModal(null)} />}
      {techCallsConvModal && <TechCallsConvertedModal emp={techCallsConvModal} onClose={() => setTechCallsConvModal(null)} />}
      {tbtModal && <TbtModal emp={tbtModal} onClose={() => setTbtModal(null)} />}
      {shoddyModal && <ShoddyModal emp={shoddyModal} onClose={() => setShoddyModal(null)} />}
      {mgrFeedbackModal && <MgrFeedbackModal emp={mgrFeedbackModal} onClose={() => setMgrFeedbackModal(null)} />}
      {videoModal && <VideoModal emp={videoModal} onClose={() => setVideoModal(null)} />}
      {pollsModal && <PollsModal emp={pollsModal} onClose={() => setPollsModal(null)} />}
      {fmInterviewsModal && <FmInterviewsModal emp={fmInterviewsModal} onClose={() => setFmInterviewsModal(null)} />}
      {recruiterInterviewsModal && <RecruiterInterviewsModal emp={recruiterInterviewsModal.emp} month={recruiterInterviewsModal.month} onClose={() => setRecruiterInterviewsModal(null)} />}
      {kgtModal && <KgtModal emp={kgtModal} onClose={() => setKgtModal(null)} />}
      {ideasModal && <IdeasModal emp={ideasModal} onClose={() => setIdeasModal(null)} />}
      {examModal && <ExamSummaryModal emp={examModal} onClose={() => setExamModal(null)} />}
      {negFbModal && <NegFeedbackModal emp={negFbModal} onClose={() => setNegFbModal(null)} />}
      {assignmentsModal && <AssignmentsModal emp={assignmentsModal} onClose={() => setAssignmentsModal(null)} />}
      {skillsModal && <SkillsModal emp={skillsModal} onClose={() => setSkillsModal(null)} />}
      {inHouseSkillsModal && <InHouseSkillsModal emp={inHouseSkillsModal} onClose={() => setInHouseSkillsModal(null)} />}
    </div>
  );
}

function AuditRemarksModal({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — negative audits</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.negAudits} below-satisfactory enquiry {emp.negAudits === 1 ? 'audit' : 'audits'}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {emp.auditRemarks.map((a, i) => (
            <div key={i} style={{ border: '1px solid rgba(244,63,94,0.25)', background: 'rgba(244,63,94,0.05)', borderRadius: 12, padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                <span className="mono" style={{ fontSize: 11, color: '#F87171' }}>{a.createdOn}{a.enquiryId ? ` · Enquiry #${a.enquiryId}` : ''}</span>
                {a.clientEmail && <span className="mono" style={{ fontSize: 11, color: '#6E7488' }}>{a.clientEmail}</span>}
              </div>
              <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{a.remark}</div>
            </div>
          ))}
          {!emp.auditRemarks.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No remark text on file for these audits.</div>}
        </div>
      </div>
    </div>
  );
}

function ScListModal(props) {
  return <DetailsGate emp={props.emp}>{(emp) => <ScListModalBody {...props} emp={emp} />}</DetailsGate>;
}
function ScListModalBody({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — SCs raised</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.scRaised} {emp.scRaised === 1 ? 'student card' : 'student cards'} raised</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr .9fr .9fr', padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <span>SC ID</span><span>Created</span><span>Status</span><span>Quotation</span>
          </div>
          {newestFirst(emp.scDetails, 'createdOn').map((s) => (
            <div key={s.scId} style={{ display: 'grid', gridTemplateColumns: '1fr 1.2fr .9fr .9fr', padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span className="mono" style={{ color: '#C7CBDA' }}>{s.scId}</span>
              <span style={{ color: '#A8AEC4' }}>{s.createdOn ? s.createdOn.slice(0, 10) : '—'}</span>
              <span style={{ color: '#A8AEC4' }}>{s.status || '—'}</span>
              <span style={{ color: /cancel/i.test(s.quotationStatus || '') ? '#F87171' : '#5EEAD4' }}>{s.quotationStatus || '—'}</span>
            </div>
          ))}
          {!emp.scDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No SC records on file.</div>}
        </div>
      </div>
    </div>
  );
}

// Field names for a real tech-call record are unconfirmed (every live probe
// returned the API's "no matching record" placeholder rather than actual
// data), so each record renders as a generic key/value dump instead of
// named columns — whatever shape real data has will still display.
function TechCallsModal({ emp, onClose }) {
  // Dates arrive as plain YYYY-MM-DD strings — formatted from the parts so the
  // viewer's timezone can't shift the day.
  const fmt = (d) => {
    if (!d) return null;
    const [y, m, day] = d.split('-');
    return `${day} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`;
  };
  const converted = emp.techCallsDetails.filter((c) => c.conversionDate).length;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 600, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — tech calls</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.techCallsCount} tech {emp.techCallsCount === 1 ? 'call' : 'calls'} · {converted} converted</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 20px' }}>
          {newestFirst(emp.techCallsDetails, 'startDate', 'createdOn').map((c, i) => (
            <div key={c.techcallId ?? i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
              <div style={{ color: '#C7CBDA' }}>
                Call #{c.techcallId}
                <div style={{ fontSize: 10.5, color: '#6E7488', marginTop: 3 }}>
                  {[c.createdOn && `Created ${fmt(c.createdOn)}`, c.startDate && `Start ${fmt(c.startDate)}`].filter(Boolean).join(' · ') || '—'}
                </div>
              </div>
              <span style={{ flex: 'none', fontSize: 10.5, color: c.conversionDate ? '#5EEAD4' : '#8A90A8', border: `1px solid ${c.conversionDate ? '#5EEAD455' : 'rgba(255,255,255,0.14)'}`, borderRadius: 6, padding: '3px 7px' }}>
                {c.conversionDate ? `Converted ${fmt(c.conversionDate)}` : 'Not converted'}
              </span>
            </div>
          ))}
          {!emp.techCallsDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No tech call records on file.</div>}
        </div>
      </div>
    </div>
  );
}

// Per-call list (name, date, client, converted or not) from the Trainer Tech
// Calls API — the last 6 months of calls; the headline count is the converted ones.
function TechCallsConvertedModal(props) {
  return <DetailsGate emp={props.emp}>{(emp) => <TechCallsConvertedModalBody {...props} emp={emp} />}</DetailsGate>;
}
function TechCallsConvertedModalBody({ emp, onClose }) {
  const fmt = (d) => {
    if (!d) return null;
    const [y, m, day] = d.split('-');
    return `${day} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`;
  };
  const calls = [...(emp.techCallsConvertedDetails || [])].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 600, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — tech calls</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{calls.length} tech {calls.length === 1 ? 'call' : 'calls'} · {emp.techCallsConverted} converted</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 20px' }}>
          {calls.map((c, i) => (
            <div key={c.callId ?? i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
              <div style={{ color: '#C7CBDA' }}>
                {c.name || `Call #${c.callId}`}
                <div style={{ fontSize: 10.5, color: '#6E7488', marginTop: 3 }}>
                  {[fmt(c.date), c.client].filter(Boolean).join(' · ') || '—'}
                </div>
              </div>
              <span style={{ flex: 'none', fontSize: 10.5, color: c.converted ? '#5EEAD4' : '#8A90A8', border: `1px solid ${c.converted ? '#5EEAD455' : 'rgba(255,255,255,0.14)'}`, borderRadius: 6, padding: '3px 7px' }}>
                {c.converted ? 'Converted' : 'Not converted'}
              </span>
            </div>
          ))}
          {!calls.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No tech call records on file.</div>}
        </div>
      </div>
    </div>
  );
}

// Polls feed returns a per-poll list (topic, department, submitted date)
// alongside the total count.
function PollsModal({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 440, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — polls</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.pollsParticipated} {emp.pollsParticipated === 1 ? 'poll' : 'polls'} participated</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 20px' }}>
          {newestFirst(emp.pollsDetails, 'submittedAt').map((p) => (
            <div key={p.pollId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '9px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
              <span style={{ color: '#C7CBDA' }}>{p.topic}{p.department && <span style={{ display: 'block', fontSize: 10.5, color: '#6E7488', marginTop: 2 }}>{p.department}</span>}</span>
              <span style={{ flex: 'none', fontSize: 11, color: '#8A90A8' }}>{p.submittedAt ? new Date(p.submittedAt).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : '—'}</span>
            </div>
          ))}
          {!emp.pollsDetails.length && emp.pollsParticipated > 0 && (
            <div style={{ fontSize: 12, color: '#6E7488', paddingTop: 12 }}>Per-poll details will appear after the next polls sync.</div>
          )}
        </div>
      </div>
    </div>
  );
}

const FM_SOURCE_LABELS = { naukri_outreach: 'Naukri outreach', linkedin: 'LinkedIn', enquiry: 'Enquiry' };

// Interviews scheduled for an FM over the last 30 days, one row per day with
// the split by lead source. The feed gives per-day counts, not candidate
// details, so this is a daily breakdown rather than a list of interviews.
function FmInterviewsModal({ emp, onClose }) {
  const days = [...emp.fmInterviewsDetails].sort((a, b) => (a.date < b.date ? 1 : -1));
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — Interviews</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.fmInterviewsCount} interview{emp.fmInterviewsCount === 1 ? '' : 's'} in the last 30 days</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {days.map((d) => (
            <div key={d.date} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 12, padding: '12px 16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, fontSize: 12.5 }}>
              <span style={{ color: '#C7CBDA' }}>{d.date}</span>
              <span style={{ color: '#8A90A8', textAlign: 'right' }}>
                {Object.entries(d.by_source || {}).map(([s, n]) => `${FM_SOURCE_LABELS[s] || s}: ${n}`).join(' · ')}
              </span>
              <span style={{ color: '#5EEAD4', fontWeight: 600 }}>{d.count}</span>
            </div>
          ))}
          {!days.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No interviews on file.</div>}
        </div>
      </div>
    </div>
  );
}

// Trailing 6 calendar months, oldest first, matching the sync window in
// syncRecruiterInterviews: key 'YYYY-MM' matches the detail dates, label is 'Jun 26'.
function recruiterMonths() {
  const now = new Date();
  const out = [];
  for (let i = 5; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    out.push({ key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`, label: `${d.toLocaleString('en-US', { month: 'short' })} ${String(d.getFullYear()).slice(2)}` });
  }
  return out;
}

// Interviews created by a recruiter: per-day groups listing each interview's
// slot time and interviewer, since this feed (unlike FM's) returns
// individual rows rather than daily counts.
function RecruiterInterviewsModal({ emp, month, onClose }) {
  const days = emp.recruiterInterviewsDetails.filter((d) => d.date.startsWith(month.key)).sort((a, b) => (a.date < b.date ? 1 : -1));
  const total = days.reduce((sum, d) => sum + d.count, 0);
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — Interviews</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{total} interview{total === 1 ? '' : 's'} created in {month.label}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 10 }}>
          {days.map((d) => (
            <div key={d.date} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 12, padding: '12px 16px', fontSize: 12.5 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ color: '#C7CBDA' }}>{d.date}</span>
                <span style={{ color: '#5EEAD4', fontWeight: 600 }}>{d.count}</span>
              </div>
              <div style={{ color: '#8A90A8', marginTop: 6, lineHeight: 1.6 }}>
                {d.interviews.map((i, k) => (
                  <div key={k} style={{ marginTop: k ? 8 : 0 }}>
                    <div>{i.time} · {i.interviewer}</div>
                    {i.title && <div style={{ color: '#E4E6F0', fontWeight: 600 }}>{i.title}</div>}
                    {i.attendees && i.attendees.length > 0 && <div style={{ color: '#6E7488', fontSize: 11.5 }}>With: {i.attendees.join(', ')}</div>}
                  </div>
                ))}
              </div>
            </div>
          ))}
          {!days.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No interviews on file.</div>}
        </div>
      </div>
    </div>
  );
}

// KGT = ownership-transfer request. Unlike Polls, this feed does return a
// per-request breakdown (topic, department, dates), so this shows a list
// like TechCallsModal rather than just a total count.
function KgtModal({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — KGT</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.kgtCount} KGT{emp.kgtCount === 1 ? '' : 's'} applied for</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {newestFirst(emp.kgtDetails, 'submitted_at', 'release_date').map((kgt, i) => (
            <div key={i} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {[['topic', kgt.topic], ['submitted_at', kgt.submitted_at]].map(([k, v]) => (
                <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12.5 }}>
                  <span style={{ color: '#8A90A8' }}>{k}</span>
                  <span style={{ color: '#C7CBDA', textAlign: 'right' }}>{v === null || v === undefined || v === '' ? '—' : String(v)}</span>
                </div>
              ))}
            </div>
          ))}
          {!emp.kgtDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No KGT records on file.</div>}
        </div>
      </div>
    </div>
  );
}

// Non-RMS Tasks By EmpID — "Ideas for improvement" signal. Each task is a
// full record (executor, raiser, source, status, description, timestamps),
// so this shows a list like TechCallsModal rather than just a total count.
function IdeasModal({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — ideas for improvement</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.ideasCount} {emp.ideasCount === 1 ? 'task' : 'tasks'} on file</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {newestFirst(emp.ideasDetails, 'createdDateTime').map((task, i) => {
            // Koenig's own feed leaves TaskStatus blank rather than sending
            // an explicit "Pending" — anything not (yet) marked Complete
            // reads as Pending here so every task gets an unambiguous state.
            const statusLabel = task.taskStatus && task.taskStatus.trim() ? task.taskStatus.trim() : 'Pending';
            const isComplete = /complete|closed|done|resolved/i.test(statusLabel);
            const statusColor = isComplete ? '#5EEAD4' : '#F59E0B';
            return (
              <div key={task.autoTaskId ?? i} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12.5 }}>
                  <span className="mono" style={{ color: '#8A90A8' }}>{task.createdDateTime ? String(task.createdDateTime).slice(0, 10) : '—'}{task.sourceName ? ` · ${task.sourceName}` : ''}</span>
                  <span style={{ fontSize: 10.5, letterSpacing: '.04em', textTransform: 'uppercase', color: statusColor, border: `1px solid ${statusColor}55`, background: `${statusColor}1F`, borderRadius: 999, padding: '2px 9px', flex: 'none' }}>{statusLabel}</span>
                </div>
                <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{task.taskDescription || '—'}</div>
                <div style={{ fontSize: 11.5, color: '#6E7488' }}>Raised by {task.raisedByName || '—'}</div>
              </div>
            );
          })}
          {!emp.ideasDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No Non-RMS tasks on file.</div>}
        </div>
      </div>
    </div>
  );
}

// Meeting-by-meeting camera on/off for the trailing 6 months (qualifying meetings
// only: every team counts all group Teams meetings). Loaded on open from
// /api/video-meetings so the list does not bloat the home page payload.
function VideoModal({ emp, onClose }) {
  const [data, setData] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/video-meetings?employeeId=${encodeURIComponent(emp.id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => { if (!cancelled) setData(j); })
      .catch((e) => { if (!cancelled) setErr(e.message); });
    return () => { cancelled = true; };
  }, [emp.id]);
  const meetings = data?.meetings || [];
  const on = meetings.filter((m) => m.cameraOn).length;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — meetings with video on</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>
              {data ? `Camera tracked for ${meetings.length} meeting${meetings.length === 1 ? '' : 's'}: ${on} on, ${meetings.length - on} off` : 'Loading…'}
            </div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          {err && <div style={{ fontSize: 12.5, color: '#F87171', padding: '12px 0' }}>Could not load meetings ({err}).</div>}
          {meetings.map((m, i) => {
            const others = (m.attendees || []).filter((a) => a.name !== emp.name);
            const ext = others.filter((a) => a.kind === 'external');
            const internalAll = others.filter((a) => a.kind !== 'external');
            const internal = internalAll.filter((a) => a.name !== 'Unknown');
            const unnamed = internalAll.length - internal.length;
            return (
              <div key={i} style={{ padding: '12px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', flexDirection: 'column', gap: 5 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start' }}>
                  <span style={{ fontSize: 13.5, fontWeight: 600, color: '#E4E6F0', lineHeight: 1.35 }}>{m.title || '(title not available)'}</span>
                  <span style={{ flex: 'none', fontSize: 11, padding: '3px 9px', borderRadius: 999, color: m.cameraOn ? '#5EEAD4' : '#F87171', border: `1px solid ${m.cameraOn ? 'rgba(20,184,166,0.3)' : 'rgba(244,63,94,0.3)'}`, background: m.cameraOn ? 'rgba(20,184,166,0.12)' : 'rgba(244,63,94,0.1)' }}>{m.cameraOn ? 'Camera on' : 'Camera off'}</span>
                </div>
                <div className="mono" style={{ fontSize: 11, color: '#8A90A8' }}>
                  {new Date(m.startedAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} · {m.minutes} min · {isTraining(m.title) ? 'Training' : m.external ? 'External' : 'Internal'}{m.organizer ? ` · organizer ${m.organizer}` : ''}
                </div>
                {others.length > 0 && (
                  <div style={{ fontSize: 11.5, color: '#A8AEC4', lineHeight: 1.5 }}>
                    <span style={{ color: '#6E7488' }}>With: </span>
                    {internal.map((a) => a.name).join(', ')}{unnamed > 0 && <span style={{ color: '#6E7488' }}>{internal.length ? ' ' : ''}+{unnamed} not named by Microsoft</span>}
                    {ext.length > 0 && <span style={{ color: '#F59E0B' }}>{internal.length ? ' · ' : ''}{ext.length} {isTraining(m.title) ? 'learner' : 'external'}{ext.length === 1 ? '' : isTraining(m.title) ? 's' : ''} ({ext.map((a) => a.name).join(', ')})</span>}
                  </div>
                )}
              </div>
            );
          })}
          {data && !meetings.length && <div style={{ fontSize: 12.5, color: '#6E7488', padding: '12px 0' }}>No meetings with camera tracking yet.</div>}
          <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 14, lineHeight: 1.55 }}>
            From Microsoft Teams call records. Camera on = a camera video stream was sent (screen sharing does not count). Only Teams meetings of 2 minutes or more are counted. Whether the camera was on only exists in Microsoft's call records, which are kept for about 30 days, so tracking started on 20 Sep 2026 and builds up daily towards the 6-month window. All Teams meetings count, for every team. Microsoft keeps call records for about 30 days. Only a yes or no is stored, no video or audio.
          </div>
        </div>
      </div>
    </div>
  );
}

function MgrFeedbackModal({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 640, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — manager feedback</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.mgrFeedbackCount} {emp.mgrFeedbackCount === 1 ? 'entry' : 'entries'} on file</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {newestFirst(emp.mgrFeedbackDetails, 'date').map((f, i, all) => {
            // Only the LAST (newest rated) feedback carries a rating - it is the
            // one the Worry Index scores; older entries are shown as plain text.
            const rating = i === all.findIndex((x) => feedbackRating(x) != null) ? feedbackRating(f) : null;
            const ui = FEEDBACK_RATING_UI[rating];
            const ratingStyle = ui
              ? { border: `1px solid ${ui.border}`, background: ui.bg }
              : { border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)' };
            return (
            <div key={i} style={{ ...ratingStyle, borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 11 }}>
                <span className="mono" style={{ color: '#8A90A8' }}>{f.date || '—'}</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  {ui && <span className="mono" style={{ fontSize: 9.5, letterSpacing: '.06em', textTransform: 'uppercase', padding: '2px 7px', borderRadius: 999, color: ui.color, border: `1px solid ${ui.border}` }}>{ui.label}</span>}
                  <span className="mono" style={{ color: '#6E7488' }}>{f.managerName || '—'}</span>
                </div>
              </div>
              {f.strength && <div style={{ fontSize: 13, color: '#5EEAD4', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}><b style={{ color: '#A8AEC4', fontWeight: 600 }}>Strength: </b>{f.strength}</div>}
              {f.improvement && <div style={{ fontSize: 13, color: '#F59E0B', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}><b style={{ color: '#A8AEC4', fontWeight: 600 }}>Improvement: </b>{f.improvement}</div>}
              {f.other && <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}><b style={{ color: '#A8AEC4', fontWeight: 600 }}>Other: </b>{f.other}</div>}
              {!f.strength && !f.improvement && !f.other && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No text recorded for this entry.</div>}
            </div>
            );
          })}
          {!emp.mgrFeedbackDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No manager feedback on file.</div>}
        </div>
      </div>
    </div>
  );
}

function TbtModal({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — TBTs</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.tbtCount} {emp.tbtCount === 1 ? 'TBT' : 'TBTs'} requested</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr 1fr', padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <span>Topic</span><span>Requested</span><span>TBT Date</span>
          </div>
          {newestFirst(emp.tbtDetails, 'requestedOn').map((t, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr 1fr', padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: '#C7CBDA' }}>{t.topic || '—'}</span>
              <span style={{ color: '#A8AEC4' }}>{t.requestedOn || '—'}</span>
              <span style={{ color: '#5EEAD4' }}>{t.tbtDate || '—'}</span>
            </div>
          ))}
          {!emp.tbtDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No TBT records on file.</div>}
        </div>
      </div>
    </div>
  );
}

function ShoddyModal({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 640, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — Shoddy Log</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.shoddyNegCount ?? 0} negative · {emp.shoddyPosCount ?? 0} positive</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 20 }}>
          <div>
            <div className="mono" style={{ fontSize: 10.5, letterSpacing: '.09em', color: '#F87171', textTransform: 'uppercase', marginBottom: 10 }}>Negative Shoddies</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {newestFirst(emp.shoddyNegDetails, 'reportedDate').map((s, i) => (
                <div key={i} style={{ border: '1px solid rgba(244,63,94,0.25)', background: 'rgba(244,63,94,0.05)', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 11 }}>
                    <span className="mono" style={{ color: '#F87171' }}>{s.reportedDate || '—'}</span>
                    {s.incidentType && <span className="mono" style={{ color: '#F87171', background: 'rgba(244,63,94,0.12)', borderRadius: 6, padding: '2px 8px' }}>{s.incidentType}</span>}
                  </div>
                  <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{s.reason || '—'}</div>
                  <div style={{ fontSize: 11.5, color: '#8A90A8' }}>Manager: {s.repMngr || '—'}</div>
                </div>
              ))}
              {!(emp.shoddyNegDetails || []).length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No negative shoddy records on file.</div>}
            </div>
          </div>
          <div>
            <div className="mono" style={{ fontSize: 10.5, letterSpacing: '.09em', color: '#5EEAD4', textTransform: 'uppercase', marginBottom: 10 }}>Positive Incidents</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {newestFirst(emp.shoddyPosDetails, 'reportedDate').map((s, i) => (
                <div key={i} style={{ border: '1px solid rgba(94,234,212,0.25)', background: 'rgba(94,234,212,0.05)', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, fontSize: 11 }}>
                    <span className="mono" style={{ color: '#5EEAD4' }}>{s.reportedDate || '—'}</span>
                    {s.incidentType && <span className="mono" style={{ color: '#5EEAD4', background: 'rgba(94,234,212,0.12)', borderRadius: 6, padding: '2px 8px' }}>{s.incidentType}</span>}
                  </div>
                  <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{s.reason || '—'}</div>
                  <div style={{ fontSize: 11.5, color: '#8A90A8' }}>Manager: {s.repMngr || '—'}</div>
                </div>
              ))}
              {!(emp.shoddyPosDetails || []).length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No positive incidents on file.</div>}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ExamSummaryModal({ emp, onClose }) {
  const fmt = (d) => (d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }) : null);
  const resultColor = (r) => (r === 'Pass' ? '#5EEAD4' : r === 'Fail' ? '#F87171' : '#F59E0B');
  const total = emp.examTotal ?? emp.examPass + emp.examFail;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 600, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — exams</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>
              {total} total · {emp.examPass} passed · {emp.examFail} failed · {emp.examNotUpdated ?? 0} not updated
            </div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 20px' }}>
          {newestFirst(emp.examDetails, 'scheduledOn', 'createdOn').map((x, i) => (
            <div key={x.certificationId ?? i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
              <div style={{ color: '#C7CBDA' }}>
                {x.examName}
                <div style={{ fontSize: 10.5, color: '#6E7488', marginTop: 3 }}>
                  {[x.createdOn && `Added ${fmt(x.createdOn)}`, x.scheduledOn && `Scheduled ${fmt(x.scheduledOn)}`, x.resultUpdatedOn && `Result on ${fmt(x.resultUpdatedOn)}`].filter(Boolean).join(' · ') || '—'}
                </div>
              </div>
              <span style={{ flex: 'none', fontSize: 10.5, color: resultColor(x.result), border: `1px solid ${resultColor(x.result)}55`, borderRadius: 6, padding: '3px 7px' }}>{x.result || '—'}</span>
            </div>
          ))}
          {!emp.examDetails.length && (
            <div style={{ fontSize: 12, color: '#6E7488', paddingTop: 12 }}>
              {total > 0 ? 'Per-exam details will appear after the next exam sync.' : 'No exam records on file.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function NegFeedbackModal(props) {
  return <DetailsGate emp={props.emp}>{(emp) => <NegFeedbackModalBody {...props} emp={emp} />}</DetailsGate>;
}
function NegFeedbackModalBody({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 600, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — negative feedback</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.negFeedback} negative {emp.negFeedback === 1 ? 'report' : 'reports'}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {newestFirst(emp.negFeedbackDetails, 'feedbackDate').map((f, i) => (
            <div key={i} style={{ border: '1px solid rgba(244,63,94,0.25)', background: 'rgba(244,63,94,0.05)', borderRadius: 12, padding: 16 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                <span className="mono" style={{ fontSize: 11, color: '#F87171' }}>Assignment #{f.assignmentId} · {f.feedbackDate}</span>
                {f.clientName && <span className="mono" style={{ fontSize: 11, color: '#6E7488' }}>{f.clientName}</span>}
              </div>
              {f.question && <div style={{ fontSize: 11, color: '#8A90A8', marginBottom: 4 }}>{f.question}</div>}
              <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{f.answer}</div>
            </div>
          ))}
          {!emp.negFeedbackDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No detail on file for these reports.</div>}
        </div>
      </div>
    </div>
  );
}

function AssignmentsModal(props) {
  return <DetailsGate emp={props.emp}>{(emp) => <AssignmentsModalBody {...props} emp={emp} />}</DetailsGate>;
}
function AssignmentsModalBody({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 680, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — assignments</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.assignmentsCount} {emp.assignmentsCount === 1 ? 'assignment' : 'assignments'} delivered</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr .6fr .8fr', padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <span>Course</span><span>Start</span><span>End</span><span>Pax</span><span>Mode</span>
          </div>
          {newestFirst(emp.assignmentsDetails, 'startDate').map((a) => (
            <div key={a.assignmentId} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr .6fr .8fr', padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: '#C7CBDA' }}>{a.courseName}</span>
              <span style={{ color: '#A8AEC4' }}>{a.startDate || '—'}</span>
              <span style={{ color: '#A8AEC4' }}>{a.endDate || '—'}</span>
              <span className="mono" style={{ color: '#A8AEC4' }}>{a.totalPax ?? '—'}</span>
              <span style={{ color: '#5EEAD4' }}>{a.deliveryMode || '—'}</span>
            </div>
          ))}
          {!emp.assignmentsDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No assignment records on file.</div>}
        </div>
      </div>
    </div>
  );
}

function SkillsModal(props) {
  return <DetailsGate emp={props.emp}>{(emp) => <SkillsModalBody {...props} emp={emp} />}</DetailsGate>;
}
function SkillsModalBody({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — skills</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.skillsCount} {emp.skillsCount === 1 ? 'course' : 'courses'} marked</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          {newestFirst(emp.skillsDetails, 'skillAvailableDate').map((s) => (
            <div key={s.courseId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: '#C7CBDA' }}>{s.courseName}{s.skillAvailableDate && <span style={{ display: 'block', fontSize: 11, color: '#6E7488', marginTop: 2 }}>Available from {s.skillAvailableDate}</span>}</span>
              <div style={{ display: 'flex', gap: 6, flex: 'none' }}>
                {s.isDuplicate && <span style={{ fontSize: 10.5, color: '#F59E0B', border: '1px solid rgba(245,158,11,0.35)', borderRadius: 6, padding: '3px 7px' }}>Duplicate</span>}
                {s.isDiscontinued && <span style={{ fontSize: 10.5, color: '#F87171', border: '1px solid rgba(244,63,94,0.35)', borderRadius: 6, padding: '3px 7px' }}>Discontinued</span>}
              </div>
            </div>
          ))}
          {!emp.skillsDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No skill records on file.</div>}
        </div>
      </div>
    </div>
  );
}

function InHouseSkillsModal(props) {
  return <DetailsGate emp={props.emp}>{(emp) => <InHouseSkillsModalBody {...props} emp={emp} />}</DetailsGate>;
}
function InHouseSkillsModalBody({ emp, onClose }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 680, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — in-house skills</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{emp.inHouseSkillsCount} {emp.inHouseSkillsCount === 1 ? 'course' : 'courses'} marked in-house</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1.3fr .9fr', padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <span>Course</span><span>Trainer</span><span>Marked on</span>
          </div>
          {newestFirst(emp.inHouseSkillsDetails, 'markDate').map((s) => (
            <div key={s.courseId} style={{ display: 'grid', gridTemplateColumns: '2fr 1.3fr .9fr', padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: '#C7CBDA' }}>{s.courseName}</span>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                <span style={{ color: '#A8AEC4' }}>{s.trainerName || '—'}</span>
                {!s.trainerActive && <span style={{ fontSize: 10.5, color: '#F59E0B', width: 'fit-content', border: '1px solid rgba(245,158,11,0.35)', borderRadius: 6, padding: '2px 6px' }}>Trainer inactive</span>}
              </div>
              <span className="mono" style={{ color: '#A8AEC4' }}>{s.markDate || '—'}</span>
            </div>
          ))}
          {!emp.inHouseSkillsDetails.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No in-house skill records on file.</div>}
        </div>
      </div>
    </div>
  );
}

// 6 months, same window as NJ_TENURE_DAYS elsewhere — "was in PA/PIP
// recently" reads off pip_status.review_by (each incident's end/review
// date), not employees.status, since status has already moved on to In
// Progress/Confirmed once a case closes and pipHistory is the only place
// that closed case is still visible.
const SIX_MONTHS_MS = 182 * 24 * 60 * 60 * 1000;
function wasRecentPaPip(e) {
  if (e.status === 'PA Issued' || e.status === 'PIP Issued') return true;
  const cutoff = Date.now() - SIX_MONTHS_MS;
  return (e.pipHistory || []).some((p) => {
    const d = new Date(p.reviewBy);
    return !isNaN(d.getTime()) && d.getTime() >= cutoff;
  });
}

// How the person has done since their PA / PIP was issued (lib/paPipProgress.js).
const PROGRESS_STYLE = {
  improved: { icon: '▲', bg: 'rgba(20,184,166,0.12)', color: '#5EEAD4', border: 'rgba(20,184,166,0.3)' },
  declined: { icon: '▼', bg: 'rgba(244,63,94,0.12)', color: '#F87171', border: 'rgba(244,63,94,0.3)' },
  mixed: { icon: '◆', bg: 'rgba(245,158,11,0.12)', color: '#F59E0B', border: 'rgba(245,158,11,0.3)' },
  same: { icon: '=', bg: 'rgba(255,255,255,0.05)', color: '#A8AEC4', border: 'rgba(255,255,255,0.14)' },
  early: { icon: '…', bg: 'rgba(255,255,255,0.04)', color: '#8A90A8', border: 'rgba(255,255,255,0.12)' },
  nodata: { icon: '…', bg: 'rgba(255,255,255,0.04)', color: '#8A90A8', border: 'rgba(255,255,255,0.12)' },
  na: { icon: '', bg: 'transparent', color: '#5C6178', border: 'transparent' },
};
function ProgressBadge({ p, onClick }) {
  if (!p) return <span style={{ color: '#5C6178', fontSize: 12 }}>—</span>;
  const st = PROGRESS_STYLE[p.verdict] || PROGRESS_STYLE.nodata;
  if (p.verdict === 'na') return <span style={{ color: st.color, fontSize: 11.5 }}>—</span>;
  return (
    <span onClick={(ev) => { ev.stopPropagation(); onClick?.(); }} title="Click for the before vs after numbers" style={{ justifySelf: 'start', cursor: 'pointer', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}`, whiteSpace: 'nowrap' }}>
      {st.icon} {p.label}
    </span>
  );
}

function PaPipProgressModal({ emp, p, onClose }) {
  const st = PROGRESS_STYLE[p.verdict] || PROGRESS_STYLE.nodata;
  const fmt = (kind, v) => v == null ? '—' : kind === 'money' ? fmtLakhs(v) : kind === 'percent' || kind === 'pct' ? `${Math.round(v * 10) / 10}%` : (Math.round(v * 10) / 10).toString();
  const sign = (kind, d) => `${d > 0 ? '+' : d < 0 ? '−' : ''}${fmt(kind, Math.abs(d))}`;
  const cols = 'minmax(0,1.5fr) minmax(0,.8fr) minmax(0,.8fr) minmax(0,1.1fr)';
  const monthCols = `minmax(0,1.2fr) repeat(${p.monthly?.columns?.length || 1},minmax(0,1fr))`;
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(ev) => ev.stopPropagation()} style={{ width: '100%', maxWidth: 820, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — since the {p.type}</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{p.type} issued {p.issuedLabel} · {p.daysSince} day{p.daysSince === 1 ? '' : 's'} ago{p.reviewBy ? ` · due ${p.reviewBy}` : ''}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15 }}>×</div>
        </div>
        <div style={{ padding: '16px 24px 24px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.6, border: `1px solid ${st.border}`, borderRadius: 12, padding: '12px 16px', background: st.bg }}>
            <b style={{ color: st.color }}>{st.icon} {p.label}</b>
            {p.better != null && p.verdict !== 'early' && p.verdict !== 'nodata' && <> — {p.better} parameter{p.better === 1 ? '' : 's'} better, {p.worse} worse{p.rows.filter((r) => r.verdict === 'same').length ? `, ${p.rows.filter((r) => r.verdict === 'same').length} unchanged` : ''}.</>}
            {p.verdict === 'early' && <> — the first comparisons appear a week after it was issued.</>}
            {p.verdict === 'nodata' && <> — none of the parameters has enough history on both sides yet.</>}
            {p.note && <> {p.note}</>}
            {p.verdict !== 'early' && p.verdict !== 'nodata' && ['better', 'worse'].map((v) => {
              const list = (p.rows || []).filter((r) => r.verdict === v);
              if (!list.length) return null;
              return (
                <div key={v} style={{ marginTop: 8, fontSize: 12.5, lineHeight: 1.6 }}>
                  <b style={{ color: v === 'better' ? '#5EEAD4' : '#F87171' }}>{v === 'better' ? 'Improved' : 'Dipped'}:</b>{' '}
                  {list.map((r, i) => <span key={r.key}>{i ? ' · ' : ''}<b style={{ color: '#E4E6F0' }}>{r.label}</b> <span className="mono" style={{ color: '#A8AEC4' }}>{fmt(r.kind, r.before)} → {fmt(r.kind, r.after)}</span></span>)}
                </div>
              );
            })}
          </div>
          {/* Sales and Trainer see only the month-by-month grid below; the other teams keep this summary. */}
          {!['Sales', 'Trainer'].includes(emp.team) && (
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, overflow: 'hidden' }}>
              <div className="mono" style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, padding: '10px 16px', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                <span>Parameter</span><span style={{ textAlign: 'right' }}>Before</span><span style={{ textAlign: 'right' }}>After</span><span style={{ textAlign: 'right' }}>Change</span>
              </div>
              {p.rows.map((r) => {
                const c = r.verdict === 'better' ? '#5EEAD4' : r.verdict === 'worse' ? '#F87171' : '#8A90A8';
                return (
                  <div key={r.key} style={{ padding: '11px 16px', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: cols, gap: 10, alignItems: 'baseline', fontSize: 13 }}>
                      <span style={{ fontWeight: 600 }}>{r.label}</span>
                      {r.delta != null ? <>
                        <span className="mono" style={{ textAlign: 'right', fontSize: 12.5, color: '#C7CBDA' }}>{fmt(r.kind, r.before)}</span>
                        <span className="mono" style={{ textAlign: 'right', fontSize: 12.5, color: '#C7CBDA' }}>{fmt(r.kind, r.after)}</span>
                        <span className="mono" style={{ textAlign: 'right', fontSize: 12, fontWeight: 600, color: c }}>{r.delta === 0 ? 'No change' : `${r.delta > 0 ? '▲' : '▼'} ${sign(r.kind, r.delta)}${r.pct != null && r.kind !== 'pct' ? ` (${Math.abs(Math.round(r.pct))}%)` : ''}`}</span>
                      </> : <>
                        <span className="mono" style={{ gridColumn: 'span 3', textAlign: 'right', fontSize: 12.5, color: r.current != null ? '#C7CBDA' : '#5C6178' }}>{r.current != null ? `Now ${r.current.toLocaleString('en-IN')}` : '—'}</span>
                      </>}
                    </div>
                    <div style={{ fontSize: 11, color: '#6E7488', marginTop: 4, lineHeight: 1.4 }}>{r.delta != null ? r.window : r.note}</div>
                  </div>
                );
              })}
              {!p.rows.length && <div style={{ padding: 16, fontSize: 12.5, color: '#6E7488' }}>Nothing is tracked for this team.</div>}
            </div>
          )}
          {/* Month-by-month is for Sales and Trainer only; PT, FM and Recruitment keep the summary table. */}
          {['Sales', 'Trainer'].includes(emp.team) && p.monthly?.columns?.length > 0 && (
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, overflow: 'hidden' }}>
              <div style={{ padding: '12px 16px 4px' }}>
                <div className="disp" style={{ fontSize: 14, fontWeight: 600 }}>Month by month</div>
                <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 3 }}>Three months before the {p.type}, the month it was issued, and every month since. A dash means there is no data on file for that month.</div>
              </div>
              <div className="mono" style={{ display: 'grid', gridTemplateColumns: monthCols, gap: 10, padding: '10px 16px', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.08)' }}>
                <span>Month</span>{p.monthly.columns.map((c) => <span key={c.key} style={{ textAlign: 'right' }}>{c.label}</span>)}
              </div>
              {p.monthly.months.map((m) => {
                const tagStyle = { before: { t: 'Before', c: '#F59E0B' }, issued: { t: `${p.type} issued`, c: '#F87171' }, after: { t: 'After', c: '#5EEAD4' }, current: { t: 'This month so far', c: '#A5A7FA' } }[m.tag];
                return (
                  <div key={m.idx} style={{ display: 'grid', gridTemplateColumns: monthCols, gap: 10, padding: '9px 16px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', background: m.tag === 'issued' ? 'rgba(244,63,94,0.06)' : 'transparent', fontSize: 12.5 }}>
                    <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span className="mono" style={{ color: '#C7CBDA' }}>{m.label}</span>
                      <span style={{ fontSize: 10, color: tagStyle.c }}>{tagStyle.t}</span>
                    </span>
                    {p.monthly.columns.map((c) => <span key={c.key} className="mono" style={{ textAlign: 'right', color: m.values[c.key] == null ? '#5C6178' : '#C7CBDA' }}>{fmt(c.kind, m.values[c.key])}</span>)}
                  </div>
                );
              })}
            </div>
          )}
          <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.5 }}>Monthly figures (NR, True NR, utilization, indexes) compare full months either side of the issue month, so they appear once a month has completed. SCs, assignments, negative feedback and interviews compare the days since the {p.type} with the same number of days before it (the FM interviews feed only keeps 30 days and the recruiter feed 6 months, so older periods are blank). Common Index and the other index scores are saved monthly from Nov 2026, so they show only the current score until enough months build up. Target achievement compares the quarter the {p.type} was issued in with the current quarter so far. Green is a gain, red a dip (for negative feedback, more is a dip).</div>
        </div>
      </div>
    </div>
  );
}

// A PA/PIP is "running right now" only while today falls inside its own issued-on..review-by window.
// Koenig leaves a case flagged active after its review date until someone formally closes it, so the
// status alone (PA Issued / PIP Issued) also covers cases that have already lapsed. Same test the weekly
// check-in uses (hasOngoingPipWindow in lib/weeklyReportRunner.js).
function hasOngoingPaPip(e) {
  const want = e.status === 'PIP Issued' ? 'PIP' : e.status === 'PA Issued' ? 'PA' : null;
  if (!want) return false;
  const t = new Date();
  const today = `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`;
  return (e.pipHistory || []).some((p) => {
    if (p.type !== want) return false;
    const from = displayDateToIso(p.issuedOn), to = displayDateToIso(p.reviewBy);
    return !!from && !!to && from <= today && today <= to;
  });
}

// ISO date of the employee's most recently issued PA or PIP ('' when none is on file).
const latestIssueIso = (e) => (e.pipHistory || []).map((p) => displayDateToIso(p.issuedOn) || '').sort().pop() || '';

function PaPipCases({ employees, filter, setFilter, setModal }) {
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  // Off by default — unlike Worry Index/department tables, this screen's
  // whole point is comprehensive PA/PIP case tracking across every tenure,
  // so New Joiners Only stays an optional narrowing here rather than the
  // default.
  const [njOnly, setNjOnly] = useState(false);
  const [missing, setMissing] = useState([]);
  const [progressFor, setProgressFor] = useState(null); // { e, p } — the employee whose since-PA/PIP numbers are open
  // Off by default: only people whose PA/PIP is running right now, each with an improved/declined badge. On: every
  // case this section tracks (including lapsed ones and ones closed in the last 6 months), without the badge column.
  const [showAll, setShowAll] = useState(false);
  const toggleMissing = (key) => setMissing((m) => (m.includes(key) ? m.filter((k) => k !== key) : [...m, key]));
  // Real counts across every case that's either open now or was open at
  // some point in the last 6 months (was hardcoded mock numbers — 6/4/2
  // total and 6/3/2/1 per department tab — that never reflected live data,
  // same class of bug as Overview's band counts before that got wired up).
  // Scoped to includeInactive/njOnly same as `rows` below, but not to
  // search/team/missing filters — these are meant to read as the full
  // tracked caseload regardless of what's currently typed in the search box.
  const everyCase = employees.filter((e) => (includeInactive || e.active !== false) && (!njOnly || isNewJoiner(e.tenure)) && wasRecentPaPip(e));
  const ongoing = everyCase.filter(hasOngoingPaPip);
  const paCount = ongoing.filter((e) => e.status === 'PA Issued').length;
  const pipCount = ongoing.filter((e) => e.status === 'PIP Issued').length;
  const allCases = showAll ? everyCase : ongoing;
  const trackCols = showAll ? '1.4fr .7fr .8fr .8fr 1.9fr .7fr' : '1.4fr .7fr .8fr .8fr 1fr 1.7fr .7fr';
  const tabs = [['All Departments', null], ['Sales', 'Sales'], ['Trainer', 'Trainer'], ['PT Team', 'PT Team'], ['FM Team', 'FM Team'], ['Recruitment Team', 'Recruitment Team']].map(([label, val]) => ({
    label, val, active: filter === val || (!filter && !val),
    count: val ? allCases.filter((e) => e.team === val).length : allCases.length,
  }));
  const q = search.trim().toLowerCase();
  const missingDefs = missingFiltersFor(filter);
  const scoreSince = windowSince(WORRY_WINDOWS.find((w) => w.key === '3month').days);
  const rows = allCases
    .filter((e) => !filter || e.team === filter)
    .filter((e) => !q || e.name.toLowerCase().includes(q) || String(e.id).toLowerCase().includes(q))
    // The score is the Worry Index over the last 3 months — the same default window as the Worry Index
    // screen and the Overview — not the all-time score the server attaches to every employee.
    .map((e) => {
      const signalReport = computeSignalReport(e, { since: scoreSince });
      const signals = signalReport.filter((x) => x.status === 'fired');
      return { ...e, signalReport, signals, score: e.predScore ?? computeWorryScore(signals) };
    })
    .map(decorate)
    .filter((e) => !missing.length || missing.every((k) => missingDefs.find((d) => d.key === k)?.test(e)))
    // Both views list the most recently issued PA/PIP first, then older ones (ties keep the worse score on top).
    .sort((a, b) => latestIssueIso(b).localeCompare(latestIssueIso(a)) || a.score - b.score);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 16 }}>
        <div style={{ border: '1px solid rgba(245,158,11,0.28)', background: 'linear-gradient(150deg,rgba(245,158,11,0.13),rgba(245,158,11,0.02))', borderRadius: 16, padding: 20 }}><div style={{ fontSize: 12, color: '#A8AEC4' }}>Active PA</div><div className="disp" style={{ fontSize: 36, fontWeight: 600, marginTop: 6, color: '#F59E0B' }}>{paCount}</div></div>
        <div style={{ border: '1px solid rgba(244,63,94,0.28)', background: 'linear-gradient(150deg,rgba(244,63,94,0.13),rgba(244,63,94,0.02))', borderRadius: 16, padding: 20 }}><div style={{ fontSize: 12, color: '#A8AEC4' }}>Active PIP</div><div className="disp" style={{ fontSize: 36, fontWeight: 600, marginTop: 6, color: '#F43F5E' }}>{pipCount}</div></div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {tabs.map((t) => (
          <div key={t.label} onClick={() => setFilter(t.val)} style={{ cursor: 'pointer', border: `1px solid ${t.active ? 'rgba(99,102,241,0.45)' : 'rgba(255,255,255,0.1)'}`, background: t.active ? 'rgba(99,102,241,0.2)' : 'rgba(255,255,255,0.03)', color: t.active ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '8px 16px', fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span>{t.label}</span><span className="mono" style={{ fontSize: 11, opacity: 0.75 }}>{t.count}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          value={search}
          onChange={(ev) => setSearch(ev.target.value)}
          placeholder="Search by name or employee ID…"
          style={{ flex: 1, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }}
        />
        <NjOnlyToggle value={njOnly} onChange={setNjOnly} />
        <IncludeInactiveToggle value={includeInactive} onChange={setIncludeInactive} />
        <IncludeInactiveToggle value={showAll} onChange={setShowAll} label="All records" />
      </div>
      <MissingFilterChips defs={missingDefs} active={missing} onToggle={toggleMissing} />
      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: trackCols, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <span>Employee</span><span>Type</span><span>Issued</span><span>Due date</span>{!showAll && <span>Since issue</span>}<span>Worry parameters breached</span><span style={{ textAlign: 'right' }}>Score (3 mo)</span>
        </div>
        {rows.map((e) => (
          <div key={e.id} className="hoverrow" onClick={() => setModal(e)} style={{ display: 'grid', gridTemplateColumns: trackCols, padding: '14px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', fontSize: 13, ...e.rowStyle }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><span style={{ fontWeight: 600 }}>{e.name}</span><span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{e.id} · {e.team}</span><ResignedBadge e={e} /><F2fBadge e={e} active={missing} /><RmsBadge e={e} /></div>
            <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: e.statusBg, color: e.statusColor, border: `1px solid ${e.statusBorder}` }}>{e.inactive ? 'Inactive' : e.short}</span>
            <span style={{ fontSize: 12, color: '#A8AEC4' }}>{e.issued}</span>
            <span style={{ fontSize: 12, color: '#A8AEC4' }}>{e.due}</span>
            {!showAll && (() => { const p = computePaPipProgress(e); return <ProgressBadge p={p} onClick={() => setProgressFor({ e, p })} />; })()}
            <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
              {e.breaches.map((b) => <span key={b} style={{ fontSize: 10.5, color: '#F87171', background: 'rgba(244,63,94,0.1)', border: '1px solid rgba(244,63,94,0.25)', borderRadius: 6, padding: '3px 7px' }}>{b}</span>)}
            </div>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontWeight: 600, color: e.bandColor }}>{e.scoreStr}</span>
          </div>
        ))}
        {!rows.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No PA/PIP cases match this filter.</div>}
      </div>
      {progressFor && <PaPipProgressModal emp={progressFor.e} p={progressFor.p} onClose={() => setProgressFor(null)} />}
    </div>
  );
}

// ---- PA/PIP tracking: top-level tabs + the quarterly "CSMs below 30%" Performance Summary tab ----
function PaPip({ employees, filter, setFilter, setModal, tab, setTab, perfSummary }) {
  const summary = buildPerformanceSummary(employees, { today: perfSummary.today });
  const tabs = [['cases', 'Active PA / PIP'], ['perf', `CSMs below ${BELOW_PCT}% · ${summary.label}`]];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', gap: 8, borderBottom: '1px solid rgba(255,255,255,0.08)', paddingBottom: 12 }}>
        {tabs.map(([k, label]) => (
          <div key={k} onClick={() => setTab(k)} style={{ cursor: 'pointer', padding: '8px 14px', borderRadius: 10, fontSize: 13, fontWeight: 600, border: `1px solid ${tab === k ? 'rgba(99,102,241,0.5)' : 'rgba(255,255,255,0.1)'}`, background: tab === k ? 'rgba(99,102,241,0.2)' : 'transparent', color: tab === k ? '#C7C9F8' : '#A8AEC4', display: 'flex', gap: 8, alignItems: 'center' }}>
            {label}
            {k === 'perf' && <span className="mono" style={{ fontSize: 11, opacity: 0.8 }}>{summary.groups.eligible.length}</span>}
            {k === 'perf' && !perfSummary.batchSentAt && perfSummary.today >= perfSummary.dueFrom && <span style={{ width: 7, height: 7, borderRadius: 99, background: '#F59E0B' }} />}
          </div>
        ))}
      </div>
      {tab === 'cases' ? <PaPipCases employees={employees} filter={filter} setFilter={setFilter} setModal={setModal} /> : <PerfSummaryTab employees={employees} summary={summary} perfSummary={perfSummary} />}
    </div>
  );
}

function PerfSummaryTab({ employees, summary, perfSummary }) {
  const [srv, setSrv] = useState(null); // { excluded:[], sends:[], emailed:{}, emailedError, batchSentAt }
  const [loadErr, setLoadErr] = useState(null);
  const [excluded, setExcluded] = useState(new Set());
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(null); // 'send'
  const [result, setResult] = useState(null); // { ok, text }
  const [preview, setPreview] = useState(null);
  const [openSec, setOpenSec] = useState({ elig: true, emailed: false, nj: false, pa: false }); // which lists are expanded
  const flip = (k) => setOpenSec((o) => ({ ...o, [k]: !o[k] }));

  const load = async () => {
    try {
      const r = await fetch('/api/performance-summary', { cache: 'no-store' });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'failed');
      setSrv(j); setExcluded(new Set(j.excluded)); setLoadErr(null);
    } catch (err) { setLoadErr(err.message); }
  };
  useEffect(() => { load(); }, []);

  const emailedAt = (row) => {
    const s = (srv?.sends || []).find((x) => x.empId === row.id && x.status === 'sent');
    if (s) return s.sentAt;
    return row.email ? srv?.emailed?.[row.email.toLowerCase()] || null : null;
  };
  // Emailed this quarter (and not recalled) wins over every other group — those people were mailed and, for most,
  // put on PA as a result, so they are listed here rather than under "Already on PA / PIP" or "first quarter".
  const recalled = (r) => isRecalled(summary.key, r.id);
  const emailedDone = (r) => !recalled(r) && !!emailedAt(r);
  const everyone = [...summary.groups.eligible, ...summary.groups.onPaPip, ...summary.groups.newJoiner];
  const eligible = summary.groups.eligible;
  const alreadyEmailed = everyone.filter(emailedDone).sort((x, y) => x.pct - y.pct);
  const open = eligible.filter((r) => !emailedDone(r)); // a recalled email counts as not sent, so those people stay here
  const onPaPipShown = summary.groups.onPaPip.filter((r) => !emailedDone(r));
  const notEligible = summary.groups.newJoiner.filter((r) => !emailedDone(r));
  const selectable = (r) => !!r.email;
  const selected = open.filter((r) => selectable(r) && !excluded.has(r.id));
  const canSend = selected.length > 0 && !!srv && !srv.emailedError && !busy;

  const toggle = async (row) => {
    const nowExcluded = !excluded.has(row.id);
    setExcluded((s) => { const n = new Set(s); nowExcluded ? n.add(row.id) : n.delete(row.id); return n; }); // optimistic
    try {
      const r = await fetch('/api/performance-summary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'exclude', empId: row.id, excluded: nowExcluded }) });
      if (!(await r.json()).ok) throw new Error('save failed');
    } catch {
      setExcluded((s) => { const n = new Set(s); nowExcluded ? n.delete(row.id) : n.add(row.id); return n; });
      setResult({ ok: false, text: `Could not save the change for ${row.name} — try again.` });
    }
  };
  const setAll = async (on) => {
    for (const r of open.filter(selectable)) if (excluded.has(r.id) === on) await toggle(r);
  };
  const post = async (body, busyKey) => {
    setBusy(busyKey); setResult(null);
    try {
      const r = await fetch('/api/performance-summary', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      return await r.json();
    } catch (err) { return { ok: false, error: err.message }; } finally { setBusy(null); }
  };
  const send = async () => {
    setConfirming(false);
    const j = await post({ action: 'send', empIds: selected.map((r) => r.id) }, 'send');
    if (j.error && j.sent === undefined) setResult({ ok: false, text: j.error });
    else setResult({ ok: j.ok, text: `Sent ${j.sent} email${j.sent === 1 ? '' : 's'}${j.skipped?.length ? ` · ${j.skipped.length} skipped (${j.skipped.map((s) => `${s.name}: ${s.reason}`).join('; ')})` : ''}${j.failed?.length ? ` · ${j.failed.length} FAILED (${j.failed.map((f) => `${f.name}: ${f.error}`).join('; ')}) — fix and press Send again; anyone already sent is skipped.` : ''}` });
    await load();
    if (j.ok && j.sent > 0) setTimeout(() => window.location.reload(), 2500); // clears the dashboard-wide note
  };
  const cols = '34px 1.5fr 1fr .85fr .95fr .65fr 1.35fr';
  const th = { fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase' };
  const dmy = (iso) => (iso ? new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric' }) : '');
  const chip = (text, c) => <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: c.bg, color: c.fg, border: `1px solid ${c.bd}` }}>{text}</span>;
  const C = { green: { bg: 'rgba(20,184,166,0.12)', fg: '#5EEAD4', bd: 'rgba(20,184,166,0.3)' }, amber: { bg: 'rgba(245,158,11,0.12)', fg: '#F59E0B', bd: 'rgba(245,158,11,0.3)' }, red: { bg: 'rgba(244,63,94,0.12)', fg: '#F87171', bd: 'rgba(244,63,94,0.3)' }, grey: { bg: 'rgba(255,255,255,0.05)', fg: '#A8AEC4', bd: 'rgba(255,255,255,0.14)' } };
  const Box = ({ on, disabled }) => <span style={{ width: 16, height: 16, borderRadius: 4, border: `1px solid ${on ? '#818CF8' : 'rgba(255,255,255,0.3)'}`, background: on ? '#6366F1' : 'transparent', opacity: disabled ? 0.35 : 1, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: '#fff' }}>{on ? '✓' : ''}</span>;
  const renderRow = (r, kind) => {
    const isOpen = kind === 'open';
    const on = isOpen && selectable(r) && !excluded.has(r.id);
    const status = kind === 'paPip' ? chip(`Already on ${r.paType}${r.reviewBy ? ` · till ${r.reviewBy}` : ''}`, r.paType === 'PIP' ? C.red : C.amber)
      : kind === 'emailed' ? chip(`Already emailed ${dmy(emailedAt(r))}`, C.grey)
      : kind === 'nj' ? chip(recalled(r) ? 'New joiner · email recalled' : 'New joiner · first quarter', C.grey)
      : !r.email ? chip('No email on file', C.red)
      : on ? chip('Will receive email', C.green) : chip('Excluded from Alert', C.amber);
    return (
      <div key={`${kind}-${r.id}`} className="hoverrow" style={{ display: 'grid', gridTemplateColumns: cols, padding: '12px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13, opacity: isOpen ? 1 : 0.72 }}>
        <span onClick={() => isOpen && selectable(r) && toggle(r)} style={{ cursor: isOpen && selectable(r) ? 'pointer' : 'default' }}><Box on={on} disabled={!isOpen || !selectable(r)} /></span>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span style={{ fontWeight: 600 }}>{r.name}</span>
          <span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{r.id} · {r.designation || 'CSM'} · joined {r.doj}</span>
          {r.resigned && <span style={{ fontSize: 10.5, color: '#F59E0B' }}>Resigned</span>}
        </div>
        <span style={{ fontSize: 12, color: '#A8AEC4' }}>{r.manager || '—'}</span>
        <span className="mono" style={{ fontSize: 12, textAlign: 'right' }}>{formatInr(r.target)}</span>
        <span className="mono" style={{ fontSize: 12, textAlign: 'right', color: r.achieved < 0 ? '#F87171' : undefined }}>{formatInr(r.achieved)}</span>
        <span className="mono" style={{ fontSize: 12.5, textAlign: 'right', fontWeight: 600, color: '#F87171' }}>{r.pct.toFixed(1)}%</span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, paddingLeft: 14, flexWrap: 'wrap' }}>
          {status}
          {kind !== 'nj' && r.email && <span onClick={() => setPreview(r)} style={{ cursor: 'pointer', fontSize: 11, color: '#818CF8' }}>Preview</span>}
        </div>
      </div>
    );
  };
  const sectionTitle = (title, sub) => <div style={{ padding: '14px 18px 8px', background: 'rgba(255,255,255,0.025)', borderBottom: '1px solid rgba(255,255,255,0.05)' }}><div style={{ fontSize: 12.5, fontWeight: 600 }}>{title}</div><div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 2 }}>{sub}</div></div>;
  const dropSection = (key, title, sub) => <div onClick={() => flip(key)} style={{ cursor: 'pointer' }}>{sectionTitle(`${title} ${openSec[key] ? '▾' : '▸'}`, sub)}</div>;

  const sent = !!(srv?.batchSentAt || perfSummary.batchSentAt);
  const previewMgr = preview ? getManagerEmail(preview.manager, 'Sales') : null;
  const btn = { cursor: 'pointer', fontSize: 12, padding: '8px 12px', borderRadius: 9, border: '1px solid rgba(255,255,255,0.14)', color: '#A8AEC4' };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ ...card, padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 13, color: '#A8AEC4', lineHeight: 1.6 }}>
          CSMs whose <b style={{ color: '#E4E6F0' }}>{summary.label} True NR achievement is below {BELOW_PCT}%</b> of target. Left out automatically: CSMs in their first quarter, and anyone already on a running PA / PIP (listed lower down). Everyone ticked gets the <b style={{ color: '#E4E6F0' }}>{summarySubject(summary.quarter)}</b> email from HR, cc their manager and HR. Untick a CSM to mark them <i>Excluded from Alert</i>.
        </div>
        {sent && <div style={{ fontSize: 12.5, color: '#5EEAD4' }}>✓ {summary.label} summary was sent{srv?.batchSentAt ? ` on ${dmy(srv.batchSentAt)}` : ''}{srv?.sentCount ? ` (${srv.sentCount} email${srv.sentCount === 1 ? '' : 's'})` : ''}. The dashboard reminder is cleared.</div>}
        {loadErr && <div style={{ fontSize: 12.5, color: '#F87171' }}>Could not load saved state: {loadErr}</div>}
        {srv?.emailedError && <div style={{ fontSize: 12.5, color: '#F59E0B' }}>Could not check Sent Items for earlier emails ({srv.emailedError}) — Send is blocked until that works, to avoid double-emailing.</div>}
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div onClick={() => setAll(true)} style={{ cursor: 'pointer', fontSize: 12, color: '#818CF8' }}>Select all</div>
          <div onClick={() => setAll(false)} style={{ cursor: 'pointer', fontSize: 12, color: '#818CF8' }}>Select none</div>
          <div style={{ flex: 1 }} />
          {!confirming ? (
            <div onClick={() => canSend && setConfirming(true)} style={{ cursor: canSend ? 'pointer' : 'not-allowed', opacity: canSend ? 1 : 0.45, fontSize: 13, fontWeight: 700, padding: '9px 18px', borderRadius: 9, background: '#6366F1', color: '#fff' }}>{busy === 'send' ? 'Sending…' : `Send to ${selected.length} CSM${selected.length === 1 ? '' : 's'}`}</div>
          ) : (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', border: '1px solid rgba(244,63,94,0.4)', background: 'rgba(244,63,94,0.1)', borderRadius: 10, padding: '6px 10px' }}>
              <span style={{ fontSize: 12.5, color: '#F0AFAF' }}>Email {selected.length} CSM{selected.length === 1 ? '' : 's'} now? This sends real emails from HR.</span>
              <span onClick={send} style={{ cursor: 'pointer', fontSize: 12.5, fontWeight: 700, padding: '6px 12px', borderRadius: 8, background: '#F43F5E', color: '#fff' }}>Yes, send</span>
              <span onClick={() => setConfirming(false)} style={{ cursor: 'pointer', fontSize: 12.5, color: '#A8AEC4' }}>Cancel</span>
            </div>
          )}
        </div>
        {result && <div style={{ fontSize: 12.5, color: result.ok ? '#5EEAD4' : '#F87171' }}>{result.text}</div>}
      </div>

      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, padding: '11px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)', ...th }}>
          <span /><span>CSM</span><span>Manager</span><span style={{ textAlign: 'right' }}>{summary.label} target</span><span style={{ textAlign: 'right' }}>True NR achieved</span><span style={{ textAlign: 'right' }}>% achieved</span><span style={{ paddingLeft: 14 }}>Status</span>
        </div>
        {dropSection('elig', `Eligible · ${open.length}`, `${selected.length} selected`)}
        {openSec.elig && open.map((r) => renderRow(r, 'open'))}
        {openSec.elig && !open.length && <div style={{ padding: 18, fontSize: 12.5, color: '#6E7488' }}>No eligible CSMs left to email.</div>}
        {alreadyEmailed.length > 0 && <>
          {dropSection('emailed', `Already emailed this quarter · ${alreadyEmailed.length}`)}
          {openSec.emailed && alreadyEmailed.map((r) => renderRow(r, 'emailed'))}
        </>}
        {dropSection('nj', `Not eligible — first quarter · ${notEligible.length}`, `Joined this quarter, or joined last quarter with under ${MIN_DAYS_IN_QUARTER} days in it — not enough time to measure`)}
        {openSec.nj && notEligible.map((r) => renderRow(r, 'nj'))}
        {dropSection('pa', `Already on PA / PIP · ${onPaPipShown.length}`, 'Not emailed this quarter — their PA / PIP is running right now')}
        {openSec.pa && onPaPipShown.map((r) => renderRow(r, 'paPip'))}
        {openSec.pa && !onPaPipShown.length && <div style={{ padding: '12px 18px', fontSize: 12.5, color: '#6E7488' }}>None.</div>}
      </div>

      <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.7 }}>
        Reminder automation: on the {REMINDER_DAY}th of the 2nd month of every quarter (Feb · May · Aug · Nov, 10:00 IST) an email “{reminderSubject(summary.quarter)}” goes to Rashi, cc Samridhi. For {summary.label} that is {perfSummary.dueFrom}.
      </div>

      {preview && (
        <div onClick={() => setPreview(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ width: 640, maxHeight: '86vh', overflow: 'auto', background: '#14161F', border: '1px solid rgba(255,255,255,0.12)', borderRadius: 14, padding: 20 }}>
            <div style={{ fontSize: 12, color: '#A8AEC4', lineHeight: 1.8, marginBottom: 12 }}>
              <div><b>From:</b> {HR_ADDRESS}</div><div><b>To:</b> {preview.name} &lt;{preview.email}&gt;</div><div><b>Cc:</b> {[HR_ADDRESS, previewMgr].filter(Boolean).join(', ')}{!previewMgr && ' (manager not in directory)'}</div><div><b>Subject:</b> {summarySubject(summary.quarter)}</div>
            </div>
            <div style={{ background: '#fff', borderRadius: 8, padding: 16 }} dangerouslySetInnerHTML={{ __html: summaryEmailHtml(preview, summary.quarter) }} />
            <div onClick={() => setPreview(null)} style={{ cursor: 'pointer', marginTop: 12, fontSize: 12.5, color: '#818CF8', textAlign: 'right' }}>Close</div>
          </div>
        </div>
      )}
    </div>
  );
}

const PA_ALGO_TIER_LABELS = {
  [TRAINER_SALARY_TIERS.UNDER_125K]: '< 1.25L',
  [TRAINER_SALARY_TIERS.BETWEEN_125K_200K]: '1.25L - 2L',
  [TRAINER_SALARY_TIERS.OVER_200K]: 'K11',
};
const PA_ALGO_STATUS_STYLE = {
  fired: { label: 'Needs Review', bg: 'rgba(244,63,94,0.12)', color: '#F87171', border: 'rgba(244,63,94,0.3)' },
  clear: { label: 'Clear', bg: 'rgba(20,184,166,0.12)', color: '#5EEAD4', border: 'rgba(20,184,166,0.3)' },
  'no-data': { label: 'No data', bg: 'rgba(245,158,11,0.12)', color: '#F59E0B', border: 'rgba(245,158,11,0.3)' },
  'no-salary-data': { label: 'No salary data', bg: 'rgba(255,255,255,0.05)', color: '#6E7488', border: 'rgba(255,255,255,0.12)' },
  'no-country-data': { label: 'No country data', bg: 'rgba(255,255,255,0.05)', color: '#6E7488', border: 'rgba(255,255,255,0.12)' },
};
const PA_ALGO_REGION_LABELS = {
  [SALES_REGIONS.INDIA]: 'India',
  [SALES_REGIONS.OVERSEAS]: 'Overseas',
};
// Negative-feedback escalation ladder (lib/paAlgo.js's negativeFeedbackSuggestion)
// — independent of the tenure/salary-tier status above, shown alongside it.
const NEG_FEEDBACK_SUGGESTION_STYLE = {
  PA: { label: 'Suggested PA', bg: 'rgba(245,158,11,0.12)', color: '#F59E0B', border: 'rgba(245,158,11,0.3)' },
  PIP: { label: 'Suggested PIP', bg: 'rgba(244,63,94,0.12)', color: '#F87171', border: 'rgba(244,63,94,0.3)' },
  Exit: { label: 'Suggested Exit', bg: 'rgba(190,18,60,0.2)', color: '#FCA5A5', border: 'rgba(190,18,60,0.45)' },
};

function FiredOnlyToggle({ value, onChange, allLabel = 'All Trainers' }) {
  return (
    <div onClick={() => onChange(!value)} style={{ cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 8, border: `1px solid ${value ? 'rgba(244,63,94,0.45)' : 'rgba(255,255,255,0.1)'}`, background: value ? 'rgba(244,63,94,0.14)' : 'rgba(255,255,255,0.03)', color: value ? '#FFFFFF' : '#9BA1B8', borderRadius: 10, padding: '10px 14px', fontSize: 13, flex: 'none' }}>
      <span style={{ width: 14, height: 14, borderRadius: 4, border: `1px solid ${value ? '#F87171' : 'rgba(255,255,255,0.25)'}`, background: value ? '#F43F5E' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, color: '#fff' }}>{value ? '✓' : ''}</span>
      {value ? 'Needs review only' : allLabel}
    </div>
  );
}

// Proposed candidacy from delivery numbers vs salary tier (Trainer) or Net
// Revenue vs salary/an absolute bar (Sales) — see lib/paAlgo.js. Entirely
// separate from the real HR-issued PA/PIP records on the PA/PIP Detection
// screen — nothing here writes to pip_status.
const PA_ALGO_MISSING_STATUSES = ['no-data', 'no-salary-data', 'no-country-data'];
// Under 3 months of tenure has no PA Algo criteria at all, so 'no-data' there is
// nothing to evaluate yet, not a data gap — kept out of Missing data.
const isPaAlgoMissing = (algo) => PA_ALGO_MISSING_STATUSES.includes(algo.status) && !/^No PA Algo criteria/.test(algo.rule || '');
// ---------- NEW PA ALGO (Trainer conditions, added one step at a time) — separate from PaAlgo below ----------
// PA -> PIP -> ATL ladder (lib/newPaAlgoStages.js). "Needs Review" is the TOTAL of people who should be at a stage; each gets a SUGGESTED stage.
// Existing PA / PIP records (RMS feed) push the suggestion up one step, and the old label is shown struck through.
const STAGE_PILL = {
  pa: { label: 'Suggested PA', bg: 'rgba(232,121,249,0.14)', color: '#E879F9', border: 'rgba(232,121,249,0.45)' },
  pip: { label: 'Suggested PIP', bg: 'rgba(167,139,250,0.16)', color: '#A78BFA', border: 'rgba(167,139,250,0.5)' },
  atl: { label: 'Suggested ATL', bg: 'rgba(248,250,252,0.10)', color: '#F8FAFC', border: 'rgba(248,250,252,0.55)' },
};
const STEP_BACK_PILL = { label: 'Improving · suggest PIP → PA', bg: 'rgba(20,184,166,0.12)', color: '#5EEAD4', border: 'rgba(20,184,166,0.4)' };
const stagePill = (r) => (r.status === 'fired' ? STAGE_PILL[r.stage || 'pa'] : r.stepBack ? STEP_BACK_PILL : null);
function StruckRecord({ r }) {
  if (!r.record?.active) return null;
  return <s title={`Already on ${r.record.from} since ${r.record.since} (RMS) and still under review`} style={{ marginLeft: 6, fontSize: 10.5, color: '#8A90A8', textDecorationThickness: '1.5px' }}>{r.record.from}</s>;
}
function StageStrip({ rows }) {
  const fired = rows.filter((r) => r.status === 'fired');
  if (!fired.length) return null;
  const n = (k) => fired.filter((r) => (r.stage || 'pa') === k).length;
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: '#8A90A8' }}>
      <span>Needs review: <b style={{ color: '#E4E6F0' }}>{fired.length}</b> =</span>
      {['pa', 'pip', 'atl'].map((k, i) => (
        <span key={k} style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
          {i > 0 && <span>+</span>}
          <span style={{ border: `1px solid ${STAGE_PILL[k].border}`, background: STAGE_PILL[k].bg, color: STAGE_PILL[k].color, borderRadius: 999, padding: '3px 10px', fontWeight: 600 }}>{STAGE_PILL[k].label} · {n(k)}</span>
        </span>
      ))}
    </div>
  );
}
function StageLine({ r }) {
  if (r.stepBack) return <div style={{ color: '#5EEAD4', marginBottom: 6 }}>Performance is now on track while an active PIP is open — suggest stepping back from PIP to PA first, and moving back to PIP urgently if it declines again.</div>;
  if (r.status !== 'fired') return null;
  const pill = STAGE_PILL[r.stage || 'pa'];
  const nx = r.nextStep;
  return (
    <div style={{ color: '#A8AEC4', marginBottom: 6 }}>
      <b style={{ color: pill.color }}>{pill.label}</b>
      {r.record?.active ? <span> — already on <s>{r.record.from}</s> since {r.record.since} (RMS) and the data still does not meet the bar, so the next step is suggested</span> : r.record ? <span> — a {r.record.from} issued {r.record.since} was closed, and performance has dipped again, so it goes straight back to {r.record.from}</span> : null}
      {r.checks ? <span> · under review on {r.checks} weekly check{r.checks === 1 ? '' : 's'} in a row{r.flaggedSince ? ` (since ${r.flaggedSince})` : ''}</span> : <span> · first weekly check not recorded yet</span>}
      <span> · {r.pace === 'fast' ? 'salary 1.25 lakh or more: faster pace' : 'salary under 1.25 lakh: standard pace'}</span>
      {r.evidence && (
        <div style={{ marginTop: 4 }}>
          Evidence: {!r.evidence.mailTracked ? null : r.evidence.mail ? <span>mailbox — emailed on <b style={{ color: r.evidence.mail.level === 'low' ? '#F87171' : r.evidence.mail.level === 'healthy' ? '#5EEAD4' : '#E4E6F0' }}>{r.evidence.mail.total - r.evidence.mail.flagged} of {r.evidence.mail.total} working days</b> ({r.evidence.mail.flagged} idle, {r.evidence.mail.pct}%; since {r.evidence.mail.from}) — {r.evidence.mail.level === 'low' ? 'low activity' : r.evidence.mail.level === 'healthy' ? 'healthy' : 'moderate'}</span> : <span>mailbox — n/a</span>}{r.evidence.mailTracked ? ' · ' : ''}{r.evidence.ei ? <span>EI Index <b style={{ color: r.evidence.ei.level === 'High concern' ? '#F87171' : r.evidence.ei.level === 'OK' ? '#5EEAD4' : '#F59E0B' }}>{r.evidence.ei.level}</b>{r.evidence.ei.score != null ? ` (${Math.round(r.evidence.ei.score * 10) / 10})` : ''}</span> : <span>EI Index — not refreshed yet</span>} · <b style={{ color: '#E4E6F0' }}>{r.evidence.judgement}</b>
          {r.held ? <b style={{ color: '#F59E0B' }}> · escalation held at Suggested PA: mailbox is healthy and the EI Index is OK</b> : ''}
        </div>
      )}
      {nx && !(r.record && ['pip', 'atl'].indexOf(r.stage) >= ['pip', 'atl'].indexOf(nx.stage)) ? <span> · next: <b style={{ color: '#E4E6F0' }}>{nx.label}</b> after {nx.inChecks} more weekly check{nx.inChecks === 1 ? '' : 's'} if still under review</span> : r.stage === 'atl' ? <span> · final stage</span> : null}
    </div>
  );
}
const NEW_PA_STATUS = {
  fired: PA_ALGO_STATUS_STYLE.fired, clear: PA_ALGO_STATUS_STYLE.clear,
  'no-data': PA_ALGO_STATUS_STYLE['no-data'], 'no-salary-data': PA_ALGO_STATUS_STYLE['no-salary-data'],
};
// Sorting for the New PA Algo lists: a "Sort by" select plus an ascending/descending toggle. Empty values always go last.
function sortRows(list, key, dir, accessors) {
  const get = accessors[key];
  if (key === 'default' || !get) return list;
  const m = dir === 'asc' ? 1 : -1;
  return [...list].sort((a, b) => {
    const x = get(a), y = get(b);
    const xn = x == null || x === '', yn = y == null || y === '';
    if (xn || yn) return xn && yn ? 0 : xn ? 1 : -1;
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * m || a.name.localeCompare(b.name);
  });
}
// Clickable column header: click to sort by it, click again to reverse, a third click clears the sort.
function SortHead({ label, k, sortKey, sortDir, onSort, right }) {
  const active = sortKey === k;
  return (
    <span onClick={() => onSort(k)} title="Click to sort" style={{ cursor: 'pointer', userSelect: 'none', color: active ? '#A5A7FA' : undefined, textAlign: right ? 'right' : undefined }}>
      {label}{active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : <span style={{ opacity: 0.35 }}> ↕</span>}
    </span>
  );
}
const TEXT_SORT_KEYS = new Set(['name', 'manager']);
const resultRank = (r) => (r.status === 'fired' ? 0 : r.status === 'clear' ? 1 : 2);
const SORT_C1 = { name: (r) => r.name, manager: (r) => r.manager, tenure: (r) => r.tenure, salary: (r) => r.salaryInr, daysLeft: (r) => r.daysLeft, assign: (r) => r.clean, result: resultRank };
const SORT_UTIL = { name: (r) => r.name, manager: (r) => r.manager, tenure: (r) => r.tenure, salary: (r) => r.salaryInr, util: (r) => r.avg, result: resultRank };
const SORT_SALES = { name: (r) => r.name, manager: (r) => r.manager, tenure: (r) => r.tenure, compared: (r) => (r.yoy ? 1 : 0), latestNr: (r) => r.latestNr, compareNr: (r) => r.compareNr, change: (r) => r.change, grown: (r) => (r.stepCount ? r.grewCount / r.stepCount : null), result: resultRank };

const MAT_PILL = { label: 'On maternity leave', bg: 'rgba(244,114,182,0.14)', color: '#F472B6', border: 'rgba(244,114,182,0.35)' };
const MAT_ROW = { background: 'rgba(244,114,182,0.08)', borderLeft: '3px solid rgba(244,114,182,0.55)' };
function NewPaCond1({ rows: allRows, employees, setModal }) {
  const rows = allRows.filter((r) => !maternityNow(r.id)); // people on maternity leave are not assessed — listed at the bottom, in pink
  const matRows = allRows.filter((r) => maternityNow(r.id));
  const [statusFilter, setStatusFilter] = useState(null);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState(null);
  const [sortKey, setSortKey] = useState('default');
  const [sortDir, setSortDir] = useState('desc');
  const onSort = (k) => { if (sortKey !== k) { setSortKey(k); setSortDir(TEXT_SORT_KEYS.has(k) ? 'asc' : 'desc'); } else if ((sortDir === 'asc') === TEXT_SORT_KEYS.has(k)) setSortDir(sortDir === 'asc' ? 'desc' : 'asc'); else { setSortKey('default'); setSortDir('desc'); } };
  const count = (f) => rows.filter(f).length;
  const cards = [
    ['fired', 'Needs Review', count((r) => r.status === 'fired'), '244,63,94', '#F87171', 'Zero assignments as main trainer'],
    ['clear', 'Clear', count((r) => r.status === 'clear'), '20,184,166', '#5EEAD4', 'Has at least one main-trainer assignment'],
    ['missing', 'Missing data', count((r) => r.status === 'no-data' || r.status === 'no-salary-data'), '245,158,11', '#F59E0B', 'No assignment feed or no salary on file'],
  ];
  const q = search.trim().toLowerCase();
  const shown0 = rows
    .filter((r) => !statusFilter || (statusFilter === 'missing' ? r.status === 'no-data' || r.status === 'no-salary-data' : r.status === statusFilter))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q));
  const shown = [...sortRows(shown0, sortKey, sortDir, SORT_C1), ...(statusFilter ? [] : matRows.filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q)))];
  const cols = '1.5fr 1.1fr 0.8fr 1fr 1fr 1.1fr 0.9fr 24px';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ ...card, padding: '16px 20px' }}>
        <div className="mono" style={{ fontSize: 10, letterSpacing: '.1em', color: '#A5A7FA', marginBottom: 6 }}>STEP 1 · TRAINER · CONDITION 1</div>
        <div style={{ fontSize: 13.5, color: '#E4E6F0', lineHeight: 1.6 }}>
          Zero assignments as main trainer (a negative-feedback assignment does not count).<br />
          <b>Up to 90 days</b> of tenure for trainers under 1.25 lac · <b>up to 45 days</b> for trainers at 1.25 lac or above.
        </div>
        <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 6 }}>Preview only — this tab proposes, it does not issue a PA or PIP. It is separate from the PA Algo tab. More conditions will be added one at a time.</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 16 }}>
        {cards.map(([key, label, n, rgb, color, sub]) => (
          <div key={key} onClick={() => setStatusFilter(statusFilter === key ? null : key)} style={{ cursor: 'pointer', border: `1px solid rgba(${rgb},${statusFilter === key ? 0.7 : 0.28})`, background: `rgba(${rgb},0.06)`, borderRadius: 16, padding: '16px 20px' }}>
            <div style={{ fontSize: 12, color }}>{label}</div>
            <div className="disp" style={{ fontSize: 30, fontWeight: 600, color: '#fff', lineHeight: 1.2 }}>{n}</div>
            <div style={{ fontSize: 11.5, color: '#8A90A8' }}>{sub}</div>
          </div>
        ))}
      </div>
      <StageStrip rows={rows} />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder="Search by name or employee ID…" style={{ flex: 1, minWidth: 220, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
      </div>
      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <SortHead label="Employee" k="name" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Manager" k="manager" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Joined" k="tenure" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Salary side" k="salary" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Tenure / window" k="daysLeft" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Main-trainer assignments" k="assign" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Result" k="result" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><span />
        </div>
        {shown.length === 0 && <div style={{ padding: 24, fontSize: 13, color: '#6E7488' }}>No trainers in their window match.</div>}
        {shown.map((r) => {
          const st = maternityNow(r.id) ? MAT_PILL : (stagePill(r) || NEW_PA_STATUS[r.status] || NEW_PA_STATUS['no-data']);
          const emp = employees.find((x) => x.id === r.id);
          const open = openId === r.id;
          return (
            <Fragment key={r.id}>
              <div className="hoverrow" onClick={() => emp && setModal(decorate(emp))} style={{ display: 'grid', gridTemplateColumns: cols, padding: '14px 18px', alignItems: 'center', borderBottom: open ? 'none' : '1px solid rgba(255,255,255,0.05)', fontSize: 12.5, cursor: 'pointer', ...(maternityNow(r.id) ? MAT_ROW : {}) }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><span style={{ fontWeight: 600 }}>{r.name}</span><span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{r.id}</span><MaternityBadge e={r} /></div>
                <span style={{ color: '#A8AEC4' }}>{r.manager}</span>
                <span style={{ color: '#A8AEC4' }}>{r.doj}</span>
                <span style={{ color: '#A8AEC4' }}>{r.salaryLabel || 'No salary on file'}{r.salaryNote && <div style={{ fontSize: 10.5, color: '#6E7488', marginTop: 2 }}>{r.salaryNote}</div>}</span>
                <span style={{ color: '#A8AEC4' }}>{r.window ? <>Day <b style={{ color: '#E4E6F0' }}>{r.tenure}</b> of {r.window}<span style={{ color: '#6E7488' }}> · {r.daysLeft} left</span></> : `Day ${r.tenure}`}</span>
                <span style={{ color: '#A8AEC4' }}>{r.total == null ? '—' : <><b style={{ color: r.clean ? '#5EEAD4' : '#F87171' }}>{r.clean}</b> counted{r.excluded ? <span style={{ color: '#F59E0B' }}> · {r.excluded} excluded (-ve feedback)</span> : ''}<span style={{ color: '#6E7488' }}> · {r.total} total</span></>}</span>
                <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{st.label}{r.status === 'fired' && <StruckRecord r={r} />}</span>
                <span onClick={(ev) => { ev.stopPropagation(); setOpenId(open ? null : r.id); }} style={{ color: '#6E7488', cursor: 'pointer', textAlign: 'center' }}>{open ? '▾' : '▸'}</span>
              </div>
              {open && (
                <div style={{ padding: '4px 18px 16px 18px', borderBottom: '1px solid rgba(255,255,255,0.05)', background: 'rgba(255,255,255,0.015)', fontSize: 12, color: '#A8AEC4' }}>
                  <StageLine r={r} />
                  {r.assignments?.length ? (
                    <table style={{ borderCollapse: 'collapse', minWidth: 520 }}>
                      <thead><tr>{['Assignment', 'Course', 'Start date', 'Counted?'].map((h) => <th key={h} style={{ textAlign: 'left', padding: '4px 14px 4px 0', fontWeight: 500, color: '#6E7488' }}>{h}</th>)}</tr></thead>
                      <tbody>{r.assignments.map((a) => <tr key={a.id}><td style={{ padding: '3px 14px 3px 0' }}>{a.id}</td><td style={{ padding: '3px 14px 3px 0' }}>{a.course}</td><td style={{ padding: '3px 14px 3px 0' }}>{a.start}</td><td style={{ padding: '3px 0', color: a.negative ? '#F59E0B' : '#5EEAD4' }}>{a.negative ? 'No — negative feedback' : 'Yes'}</td></tr>)}</tbody>
                    </table>
                  ) : <span>{r.status === 'no-data' ? 'No assignment data has been synced for this person yet.' : r.status === 'no-salary-data' ? 'No salary on file, so the 45/90-day window cannot be chosen.' : 'No main-trainer assignment on file since joining.'}</span>}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function NewPaUtilCond({ rows: allRows, employees, setModal, step, threshold, lowBand, highBand, windowText }) {
  const rows = allRows.filter((r) => !maternityNow(r.id));
  const matRows = allRows.filter((r) => maternityNow(r.id));
  const [statusFilter, setStatusFilter] = useState(null);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState(null);
  const [sortKey, setSortKey] = useState('default');
  const [sortDir, setSortDir] = useState('desc');
  const onSort = (k) => { if (sortKey !== k) { setSortKey(k); setSortDir(TEXT_SORT_KEYS.has(k) ? 'asc' : 'desc'); } else if ((sortDir === 'asc') === TEXT_SORT_KEYS.has(k)) setSortDir(sortDir === 'asc' ? 'desc' : 'asc'); else { setSortKey('default'); setSortDir('desc'); } };
  const miss = (r) => r.status === 'no-data' || r.status === 'no-salary-data';
  const cards = [
    ['fired', 'Needs Review', rows.filter((r) => r.status === 'fired').length, '244,63,94', '#F87171', `Average utilization below ${threshold}%`],
    ['clear', 'Clear', rows.filter((r) => r.status === 'clear').length, '20,184,166', '#5EEAD4', `${threshold}% or more`],
    ['missing', 'Missing data', rows.filter(miss).length, '245,158,11', '#F59E0B', 'No utilization synced or no salary on file'],
  ];
  const q = search.trim().toLowerCase();
  const shown0 = rows
    .filter((r) => !statusFilter || (statusFilter === 'missing' ? miss(r) : r.status === statusFilter))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q));
  const shown = [...sortRows(shown0, sortKey, sortDir, SORT_UTIL), ...(statusFilter ? [] : matRows.filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q)))];
  const cols = '1.5fr 1.1fr 0.8fr 1fr 1.2fr 1.3fr 0.9fr 24px';
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ ...card, padding: '16px 20px' }}>
        <div className="mono" style={{ fontSize: 10, letterSpacing: '.1em', color: '#A5A7FA', marginBottom: 6 }}>STEP {step} · TRAINER · CONDITION {step}</div>
        <div style={{ fontSize: 13.5, color: '#E4E6F0', lineHeight: 1.6 }}>
          Less than <b>{threshold}% utilization {windowText}</b>, averaged over the months that have data.<br />
          <b>{lowBand}</b> of tenure for trainers under 1.25 lac · <b>{highBand}</b> for trainers at 1.25 lac or above. Overseas salaries (USD) are converted to INR before the split.
        </div>
        <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 6 }}>The current month is included even though it is still in progress. Preview only — nothing is issued.</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 16 }}>
        {cards.map(([key, label, n, rgb, color, sub]) => (
          <div key={key} onClick={() => setStatusFilter(statusFilter === key ? null : key)} style={{ cursor: 'pointer', border: `1px solid rgba(${rgb},${statusFilter === key ? 0.7 : 0.28})`, background: `rgba(${rgb},0.06)`, borderRadius: 16, padding: '16px 20px' }}>
            <div style={{ fontSize: 12, color }}>{label}</div>
            <div className="disp" style={{ fontSize: 30, fontWeight: 600, color: '#fff', lineHeight: 1.2 }}>{n}</div>
            <div style={{ fontSize: 11.5, color: '#8A90A8' }}>{sub}</div>
          </div>
        ))}
      </div>
      <StageStrip rows={rows} />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder="Search by name or employee ID…" style={{ flex: 1, minWidth: 220, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
      </div>
      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <SortHead label="Employee" k="name" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Manager" k="manager" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Joined" k="tenure" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Salary side" k="salary" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Tenure band" k="tenure" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label={`Utilization (${windowText.replace(/^in the /, '')})`} k="util" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Result" k="result" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><span />
        </div>
        {shown.length === 0 && <div style={{ padding: 24, fontSize: 13, color: '#6E7488' }}>No trainers in these tenure bands match.</div>}
        {shown.map((r) => {
          const st = maternityNow(r.id) ? MAT_PILL : (stagePill(r) || NEW_PA_STATUS[r.status] || NEW_PA_STATUS['no-data']);
          const emp = employees.find((x) => x.id === r.id);
          const open = openId === r.id;
          return (
            <Fragment key={r.id}>
              <div className="hoverrow" onClick={() => emp && setModal(decorate(emp))} style={{ display: 'grid', gridTemplateColumns: cols, padding: '14px 18px', alignItems: 'center', borderBottom: open ? 'none' : '1px solid rgba(255,255,255,0.05)', fontSize: 12.5, cursor: 'pointer', ...(maternityNow(r.id) ? MAT_ROW : {}) }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><span style={{ fontWeight: 600 }}>{r.name}</span><span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{r.id}</span><MaternityBadge e={r} /></div>
                <span style={{ color: '#A8AEC4' }}>{r.manager}</span>
                <span style={{ color: '#A8AEC4' }}>{r.doj}</span>
                <span style={{ color: '#A8AEC4' }}>{r.salaryLabel || 'No salary on file'}{r.salaryNote && <div style={{ fontSize: 10.5, color: '#6E7488', marginTop: 2 }}>{r.salaryNote}</div>}</span>
                <span style={{ color: '#A8AEC4' }}>{r.bandLabel || '—'}<span style={{ color: '#6E7488' }}> · day {r.tenure}</span></span>
                <span style={{ color: '#A8AEC4' }}>{r.avg == null ? '—' : <><b style={{ color: r.avg < threshold ? '#F87171' : '#5EEAD4' }}>{r.avg}%</b> avg<span style={{ color: '#6E7488' }}> · {r.monthsUsed} month{r.monthsUsed === 1 ? '' : 's'} of data</span></>}</span>
                <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{st.label}{r.status === 'fired' && <StruckRecord r={r} />}</span>
                <span onClick={(ev) => { ev.stopPropagation(); setOpenId(open ? null : r.id); }} style={{ color: '#6E7488', cursor: 'pointer', textAlign: 'center' }}>{open ? '▾' : '▸'}</span>
              </div>
              {open && (
                <div style={{ padding: '4px 18px 16px 18px', borderBottom: '1px solid rgba(255,255,255,0.05)', background: 'rgba(255,255,255,0.015)', fontSize: 12, color: '#A8AEC4' }}>
                  <StageLine r={r} />
                  {r.months?.length ? (
                    <table style={{ borderCollapse: 'collapse', minWidth: 460 }}>
                      <thead><tr>{['Month', 'SC util', 'Non-SC util (capped)', 'Utilization'].map((h) => <th key={h} style={{ textAlign: 'left', padding: '4px 14px 4px 0', fontWeight: 500, color: '#6E7488' }}>{h}</th>)}</tr></thead>
                      <tbody>{r.months.map((m) => <tr key={m.month}><td style={{ padding: '3px 14px 3px 0' }}>{m.month}{m.current ? <span style={{ color: '#6E7488' }}> (in progress)</span> : ''}</td><td style={{ padding: '3px 14px 3px 0' }}>{m.sc != null ? `${m.sc}%` : '—'}</td><td style={{ padding: '3px 14px 3px 0' }}>{m.nonSc != null ? `${m.nonSc}%` : '—'}</td><td style={{ padding: '3px 0', fontWeight: 600, color: m.util != null && m.util < threshold ? '#F87171' : '#E4E6F0' }}>{m.util != null ? `${m.util}%` : '—'}</td></tr>)}</tbody>
                    </table>
                  ) : <span>{r.status === 'no-salary-data' ? 'No salary on file, so the tenure band cannot be chosen.' : 'No utilization has been synced for this person yet.'}</span>}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

const INR_L = (n) => (n == null ? '—' : `₹${(n / 100000).toFixed(2)}L`);
// Quarter-wise NR columns for one salesperson (single series, so no legend; the table beside it is the data view).
const inrShort = (n) => (Math.abs(n) >= 1e7 ? `${(n / 1e7).toFixed(1)}Cr` : `${(n / 1e5).toFixed(1)}L`);
function NrQuarterChart({ quarters }) {
  const [hover, setHover] = useState(null);
  if (!quarters?.length) return <div style={{ color: '#6E7488' }}>No quarter-wise NR on file.</div>;
  const W = 560, H = 250, PL = 46, PR = 12, PT = 26, PB = 40;
  const vals = quarters.filter((q) => !q.noData).map((q) => q.nr);
  // clean axis steps (1, 2, 2.5, 5 x 10^k), three intervals or so
  const rawLo = Math.min(0, ...vals), rawHi = Math.max(0, ...vals) || 1;
  const rough = (rawHi - rawLo) / 3, mag = 10 ** Math.floor(Math.log10(rough)), unit = [1, 2, 2.5, 5, 10].find((m) => m * mag >= rough) * mag;
  const lo = Math.floor(rawLo / unit) * unit, hi = Math.ceil((rawHi * 1.08) / unit) * unit;
  const y = (v) => PT + ((hi - v) / (hi - lo)) * (H - PT - PB);
  const step = (W - PL - PR) / quarters.length, bw = Math.min(24, step * 0.5);
  const ticks = Array.from({ length: Math.round((hi - lo) / unit) + 1 }, (_, i) => lo + unit * i);
  const col = '#338ced';
  // 4px rounded data end, square at the baseline
  const bar = (x, v) => {
    const y0 = y(0), y1 = y(v), r = Math.min(4, Math.abs(y0 - y1) / 2, bw / 2), up = v >= 0;
    if (Math.abs(y0 - y1) < 1) return `M${x},${y0}h${bw}`;
    return up
      ? `M${x},${y0}L${x},${y1 + r}Q${x},${y1} ${x + r},${y1}L${x + bw - r},${y1}Q${x + bw},${y1} ${x + bw},${y1 + r}L${x + bw},${y0}Z`
      : `M${x},${y0}L${x},${y1 - r}Q${x},${y1} ${x + r},${y1}L${x + bw - r},${y1}Q${x + bw},${y1} ${x + bw},${y1 - r}L${x + bw},${y0}Z`;
  };
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', maxWidth: 560, height: 'auto', display: 'block' }} role="img" aria-label="Quarter-wise NR">
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PL} x2={W - PR} y1={y(t)} y2={y(t)} stroke="rgba(255,255,255,0.07)" strokeWidth="1" />
          <text x={PL - 6} y={y(t) + 3.5} textAnchor="end" fontSize="9.5" fill="#6E7488">{inrShort(t)}</text>
        </g>
      ))}
      <line x1={PL} x2={W - PR} y1={y(0)} y2={y(0)} stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
      {quarters.map((q, i) => {
        const x = PL + step * i + (step - bw) / 2;
        const labelY = q.nr >= 0 ? y(q.nr) - 6 : y(q.nr) + 13;
        return (
          <g key={q.quarter} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} style={{ cursor: 'default' }}>
            <rect x={PL + step * i} y={PT - 6} width={step} height={H - PT - PB + 6} fill="transparent" />
            {q.noData ? <text x={x + bw / 2} y={y(0) - 8} textAnchor="middle" fontSize="9.5" fill="#6E7488">No data</text> : <path d={bar(x, q.nr)} fill={q.inProgress ? 'rgba(51,140,237,0.28)' : col} stroke={q.inProgress ? col : 'none'} strokeDasharray={q.inProgress ? '3 3' : undefined} strokeWidth="1.2" opacity={hover != null && hover !== i ? 0.55 : 1} />}
            {!q.noData && <text x={x + bw / 2} y={labelY} textAnchor="middle" fontSize="10" fill="#C7CBDA">{inrShort(q.nr)}</text>}
            <text x={x + bw / 2} y={H - PB + 15} textAnchor="middle" fontSize="10" fill="#A8AEC4">{q.quarter.replace(' 20', " '")}</text>
            {q.noData ? <text x={x + bw / 2} y={H - PB + 27} textAnchor="middle" fontSize="8.5" fill="#6E7488">not joined</text> : (q.latest || q.compared || q.inProgress || q.partial) && <text x={x + bw / 2} y={H - PB + 27} textAnchor="middle" fontSize="8.5" fill="#6E7488">{q.inProgress ? 'in progress' : q.latest ? 'latest' : q.compared ? 'compared' : 'part qtr'}</text>}
          </g>
        );
      })}
      {hover != null && (() => {
        const q = quarters[hover];
        const g = (o) => (o ? `${o.pct == null ? (o.up ? '▲ up' : '▼ down') : `${o.up ? '▲' : '▼'} ${Math.abs(o.pct)}%`}` : '—');
        const tx = Math.min(Math.max(PL + step * hover + step / 2 - 78, PL), W - PR - 156);
        return (
          <g pointerEvents="none">
            <rect x={tx} y={2} width="156" height="40" rx="6" fill="#161A2B" stroke="rgba(255,255,255,0.18)" />
            <text x={tx + 8} y={16} fontSize="10.5" fill="#E4E6F0" fontWeight="600">{q.quarter}{q.inProgress ? ' (in progress)' : ''} · {q.noData ? `No data · Joined ${q.joined}` : INR_L(q.nr)}</text>
            <text x={tx + 8} y={32} fontSize="10" fill="#A8AEC4">vs previous qtr {g(q.qoq)}{q.yoy ? ` · yr ${g(q.yoy)}` : ''}</text>
          </g>
        );
      })()}
    </svg>
  );
}

function NewPaSales({ rows: allRows0, employees, setModal }) {
  const [group, setGroup] = useState('all'); // all | upto2 | over2
  const inGroup = (r) => (group === 'asm' ? r.isAsm : group === 'all' ? true : group === 'upto6' ? r.monthly : !r.isAsm && !r.monthly && (group === 'over2' ? r.yoy : !r.yoy));
  const allRows = allRows0.filter(inGroup);
  const rows = allRows.filter((r) => !maternityNow(r.id));
  const matRows = allRows.filter((r) => maternityNow(r.id));
  const gCount = (f) => allRows0.filter((r) => !maternityNow(r.id) && f(r)).length;
  const [statusFilter, setStatusFilter] = useState(null);
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState(null);
  const [sortKey, setSortKey] = useState('default');
  const [sortDir, setSortDir] = useState('desc');
  const onSort = (k) => { if (sortKey !== k) { setSortKey(k); setSortDir(TEXT_SORT_KEYS.has(k) ? 'asc' : 'desc'); } else if ((sortDir === 'asc') === TEXT_SORT_KEYS.has(k)) setSortDir(sortDir === 'asc' ? 'desc' : 'asc'); else { setSortKey('default'); setSortDir('desc'); } };
  const cards = [
    ['fired', 'Needs Review', rows.filter((r) => r.status === 'fired').length, '244,63,94', '#F87171', (group === 'upto6' ? 'NR did not grow in every month' : group === 'all' ? 'Latest period did not grow (new joiners: any month)' : 'Latest quarter did not grow vs the one before')],
    ['clear', 'Clear', rows.filter((r) => r.status === 'clear').length, '20,184,166', '#5EEAD4', (group === 'upto6' ? 'NR grew every month' : group === 'all' ? 'Latest period grew (new joiners: every month)' : 'Latest quarter grew vs the one before')],
    ['missing', 'Not enough data', rows.filter((r) => r.status === 'no-data').length, '245,158,11', '#F59E0B', (group === 'upto6' ? 'Fewer than two full months, or NR not on file' : 'Fewer than two full quarters, or NR not on file')],
  ];
  const q = search.trim().toLowerCase();
  const shown0 = rows
    .filter((r) => !statusFilter || (statusFilter === 'missing' ? r.status === 'no-data' : r.status === statusFilter))
    .filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q));
  const shown = [...sortRows(shown0, sortKey, sortDir, SORT_SALES), ...(statusFilter ? [] : matRows.filter((r) => !q || r.name.toLowerCase().includes(q) || String(r.id).toLowerCase().includes(q)))];
  const cols = '1.5fr 1.1fr 0.9fr 1.1fr 1.1fr 1.1fr 0.8fr 0.9fr 24px';
  const yrs = (d) => `${Math.floor(d / 365)}y ${Math.floor((d % 365) / 30)}m`;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ ...card, padding: '16px 20px' }}>
        <div className="mono" style={{ fontSize: 10, letterSpacing: '.1em', color: '#A5A7FA', marginBottom: 6 }}>SALES · NR GROWTH</div>
        <div style={{ fontSize: 13.5, color: '#E4E6F0', lineHeight: 1.6 }}>
          Acceptable performance is <b>growing NR</b>. Tenure 6 months to 2 years: <b>growing quarter on quarter</b> — the latest quarter must be higher than the quarter before it (earlier quarters are shown for context). Once the current quarter is almost over, it counts as the latest quarter using NR to date. Up to 6 months: month on month, every full month since joining. Tenure over 2 years: <b>year on year, for the same quarter</b>.<br />
          Needs Review when the latest quarter is not above the previous one (month on month: when any month did not grow; over 2 years, when the latest quarter is not above the same quarter last year).
        </div>
        <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 6 }}>Uses NR (before salary and marketing cost). In the last quarter of its run the current quarter is counted to date; before that it is reference only. “Lead-quality NR” is information from the Good Leads file (Tier A and repeat sales) — it does not change the result. Preview only — nothing is issued.</div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {[['all', 'All salespeople', gCount(() => true)], ['upto6', 'Tenure up to 6 months · month on month', gCount((r) => r.monthly)], ['upto2', 'Tenure 6 months to 2 years · quarter on quarter', gCount((r) => !r.isAsm && !r.monthly && !r.yoy)], ['over2', 'Tenure over 2 years · year on year', gCount((r) => !r.isAsm && !r.monthly && r.yoy)], ['asm', 'Assistant Sales Managers', gCount((r) => r.isAsm)]].map(([key, label, n]) => (
          <div key={key} onClick={() => { setGroup(key); setStatusFilter(null); setOpenId(null); }} style={{ cursor: 'pointer', border: `1px solid ${group === key ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: group === key ? 'rgba(20,184,166,0.16)' : 'rgba(255,255,255,0.03)', color: group === key ? '#5EEAD4' : '#A8AEC4', borderRadius: 10, padding: '8px 14px', fontSize: 12.5, fontWeight: 600, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span>{label}</span><span className="mono" style={{ fontSize: 11, opacity: 0.8 }}>{n}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 16 }}>
        {cards.map(([key, label, n, rgb, color, sub]) => (
          <div key={key} onClick={() => setStatusFilter(statusFilter === key ? null : key)} style={{ cursor: 'pointer', border: `1px solid rgba(${rgb},${statusFilter === key ? 0.7 : 0.28})`, background: `rgba(${rgb},0.06)`, borderRadius: 16, padding: '16px 20px' }}>
            <div style={{ fontSize: 12, color }}>{label}</div>
            <div className="disp" style={{ fontSize: 30, fontWeight: 600, color: '#fff', lineHeight: 1.2 }}>{n}</div>
            <div style={{ fontSize: 11.5, color: '#8A90A8' }}>{sub}</div>
          </div>
        ))}
      </div>
      <StageStrip rows={rows} />
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder="Search by name or employee ID…" style={{ flex: 1, minWidth: 220, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
      </div>
      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <SortHead label="Employee" k="name" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Manager" k="manager" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Tenure" k="tenure" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Compared as" k="compared" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Latest quarter NR" k="latestNr" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Compared with" k="compareNr" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Latest change · quarters grown" k="change" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><SortHead label="Result" k="result" sortKey={sortKey} sortDir={sortDir} onSort={onSort} /><span />
        </div>
        {shown.length === 0 && <div style={{ padding: 24, fontSize: 13, color: '#6E7488' }}>No salespeople match.</div>}
        {shown.map((r) => {
          const st = maternityNow(r.id) ? MAT_PILL : stagePill(r) ? stagePill(r) : r.status === 'no-data' ? { ...PA_ALGO_STATUS_STYLE['no-data'], label: 'Not enough data' } : (NEW_PA_STATUS[r.status] || NEW_PA_STATUS['no-data']);
          const emp = employees.find((x) => x.id === r.id);
          const open = openId === r.id;
          return (
            <Fragment key={r.id}>
              <div className="hoverrow" onClick={() => emp && setModal(decorate(emp))} style={{ display: 'grid', gridTemplateColumns: cols, padding: '14px 18px', alignItems: 'center', borderBottom: open ? 'none' : '1px solid rgba(255,255,255,0.05)', fontSize: 12.5, cursor: 'pointer', ...(maternityNow(r.id) ? MAT_ROW : {}) }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}><span style={{ fontWeight: 600 }}>{r.name}</span><span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{r.id} · {r.designation}</span><MaternityBadge e={r} /></div>
                <span style={{ color: '#A8AEC4' }}>{r.manager}</span>
                <span style={{ color: '#A8AEC4' }}>{yrs(r.tenure)}</span>
                <span style={{ color: '#A8AEC4' }}>{r.rule}</span>
                <span style={{ color: '#A8AEC4' }}>{r.latestNr == null ? '—' : <><b style={{ color: '#E4E6F0' }}>{INR_L(r.latestNr)}</b><span style={{ color: '#6E7488' }}> · {r.latestLabel}</span></>}</span>
                <span style={{ color: '#A8AEC4' }}>{r.compareNr == null ? '—' : <>{INR_L(r.compareNr)}<span style={{ color: '#6E7488' }}> · {r.compareLabel}</span></>}</span>
                <span style={{ color: r.status === 'fired' ? '#F87171' : r.status === 'clear' ? '#5EEAD4' : '#6E7488', fontWeight: 600 }}>{r.change == null ? (r.status === 'no-data' ? '—' : 'n/a') : `${r.change > 0 ? '+' : ''}${r.change}%`}{r.adjusted && <div style={{ fontSize: 10.5, fontWeight: 400, color: '#8A90A8' }} title="Lucky-lead NR credited at 50%">adjusted {r.adjusted.change == null ? 'n/a' : `${r.adjusted.change > 0 ? '+' : ''}${r.adjusted.change}%`}</div>}{r.stepCount > 1 && <div style={{ fontSize: 10.5, fontWeight: 400, color: r.grewCount === r.stepCount ? '#5EEAD4' : '#F59E0B', marginTop: 2 }}>{r.grewCount} of {r.stepCount} {r.monthly ? 'months' : 'quarters'} grew</div>}</span>
                <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{st.label}{r.status === 'fired' && <StruckRecord r={r} />}</span>
                <span onClick={(ev) => { ev.stopPropagation(); setOpenId(open ? null : r.id); }} style={{ color: '#6E7488', cursor: 'pointer', textAlign: 'center' }}>{open ? '▾' : '▸'}</span>
              </div>
              {open && (
                <div style={{ padding: '4px 18px 16px 18px', borderBottom: '1px solid rgba(255,255,255,0.05)', background: 'rgba(255,255,255,0.015)', fontSize: 12, color: '#A8AEC4', display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <StageLine r={r} />
                  {r.note && <div style={{ color: '#F59E0B' }}>{r.note}</div>}
                  {r.stepCount > 0 && (r.monthly || r.yoy
                    ? <div style={{ color: '#A8AEC4' }}>{r.monthly ? 'Month-on-month test, every full month since joining' : 'Year-on-year test'} — <b style={{ color: r.status === 'fired' ? '#F87171' : '#5EEAD4' }}>{r.grewCount} of {r.stepCount} grew</b>{r.failed?.length ? <span style={{ color: '#F87171' }}> · did not grow: {r.failed.join(', ')}</span> : ''}</div>
                    : <div style={{ color: '#A8AEC4' }}>Quarter-on-quarter test — latest quarter {r.latestLabel}{r.toDate ? ' (to date)' : ''} vs {r.compareLabel}: <b style={{ color: r.status === 'fired' ? '#F87171' : '#5EEAD4' }}>{(r.adjusted ? r.adjusted.change : r.change) == null ? (r.latestNr > r.compareNr ? 'up' : 'not up') : `${(r.adjusted ? r.adjusted.change : r.change) > 0 ? '+' : ''}${r.adjusted ? r.adjusted.change : r.change}%`}{r.adjusted ? ' after lucky-deal adjustment' : ''} · {r.status === 'fired' ? 'not growth' : 'growth'}</b><span style={{ color: '#6E7488' }}> · earlier quarters for context: {r.grewCount} of {r.stepCount} steps grew</span></div>)}
                  {r.best && <div style={{ color: '#A8AEC4' }}>Best quarter: <b style={{ color: '#E4E6F0' }}>{INR_L(r.best.nr)}</b> ({r.best.quarter}) · latest quarter is <b style={{ color: r.best.flag ? '#F87171' : '#E4E6F0' }}>{r.best.ratio}%</b> of it{r.best.flag ? <span style={{ color: '#F87171', fontWeight: 700 }}> · ⚑ below 50% of best quarter</span> : ''}</div>}
                  <div style={{ display: 'flex', gap: 28, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                    <div style={{ flex: '1 1 440px', minWidth: 320 }}><NrQuarterChart quarters={r.quarters} /></div>
                    <table style={{ borderCollapse: 'collapse', flex: '0 1 420px', fontSize: 12.5 }}>
                      <thead><tr>
                        <th style={{ textAlign: 'left', padding: '4px 16px 8px 0', fontWeight: 500, color: '#6E7488' }}>{r.monthly ? 'Month' : 'Quarter'}</th>
                        <th style={{ textAlign: 'right', padding: '4px 16px 8px 0', fontWeight: 500, color: '#6E7488' }}>NR</th>
                        <th style={{ textAlign: 'right', padding: '4px 0 8px 0', fontWeight: 500, color: r.yoy ? '#6E7488' : '#A5A7FA' }}>Growth vs previous {r.monthly ? 'month' : 'quarter'}{r.yoy ? '' : ' (the test)'}</th>
                        {r.yoy && <th style={{ textAlign: 'right', padding: '4px 0 8px 16px', fontWeight: 500, color: '#A5A7FA' }}>vs same quarter last year (the test)</th>}
                      </tr></thead>
                      <tbody>
                        {(r.quarters || []).map((q) => {
                          const cell = (o, emphasis) => !o ? <span style={{ color: '#6E7488' }}>{q.inProgress ? 'in progress' : q.partial ? 'part quarter' : '—'}</span>
                            : <span style={{ color: o.up ? '#5EEAD4' : '#F87171', fontWeight: emphasis ? 700 : 500 }}>{o.up ? '▲' : '▼'} {o.pct == null ? (o.up ? 'up from nil' : 'down') : `${o.up ? '+' : ''}${o.pct}%`}</span>;
                          if (q.noData) return (
                            <tr key={q.quarter} style={{ borderTop: '1px solid rgba(255,255,255,0.06)', color: '#6E7488' }}>
                              <td style={{ padding: '6px 16px 6px 0' }}>{q.quarter}</td>
                              <td colSpan={r.yoy ? 3 : 2} style={{ padding: '6px 0', textAlign: 'right' }}>No data · Joined {q.joined}</td>
                            </tr>
                          );
                          return (
                            <tr key={q.quarter} style={{ borderTop: '1px solid rgba(255,255,255,0.06)', color: q.inProgress ? '#6E7488' : '#E4E6F0' }}>
                              <td style={{ padding: '6px 16px 6px 0' }}>{q.quarter}{q.inProgress ? ' (in progress)' : ''}{q.latest ? <b style={{ color: '#A5A7FA' }}> · latest</b> : ''}</td>
                              <td style={{ padding: '6px 16px 6px 0', textAlign: 'right' }}>{INR_L(q.nr)}</td>
                              <td style={{ padding: '6px 0', textAlign: 'right' }}>{cell(q.qoq, !r.yoy)}</td>
                              {r.yoy && <td style={{ padding: '6px 0 6px 16px', textAlign: 'right' }}>{q.yoy ? cell(q.yoy, true) : <span style={{ color: '#6E7488' }}>{q.inProgress ? 'in progress' : '—'}</span>}</td>}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {r.adjusted && <div style={{ color: '#A8AEC4' }}>Lucky deals (Tier A leads and repeat sales — little effort, unlikely to repeat) are credited at 50%. Lucky share of NR: <b style={{ color: '#E4E6F0' }}>{r.adjusted.compareShare}%</b> in {r.compareLabel} → <b style={{ color: '#E4E6F0' }}>{r.adjusted.latestShare}%</b> in {r.latestLabel} ({r.adjusted.latestCovered} covered). Judged on adjusted NR <b style={{ color: '#E4E6F0' }}>{INR_L(r.adjusted.compareNr)}</b> → <b style={{ color: '#E4E6F0' }}>{INR_L(r.adjusted.latestNr)}</b> = <b style={{ color: r.adjusted.grew ? '#5EEAD4' : '#F87171' }}>{r.adjusted.change == null ? 'n/a' : `${r.adjusted.change > 0 ? '+' : ''}${r.adjusted.change}%`}</b> (reported NR {r.change == null ? 'n/a' : `${r.change > 0 ? '+' : ''}${r.change}%`}){r.adjusted.grew !== r.adjusted.rawGrew ? <b style={{ color: '#F59E0B' }}> · the lucky deals change the result</b> : ''}</div>}
                  {!r.adjusted && r.lucky && <div style={{ color: '#6E7488' }}>Lucky-deal share of {r.lucky.label} NR: {r.lucky.share}% (₹{(r.lucky.nr / 100000).toFixed(2)}L, {r.lucky.covered} covered) — information only for this comparison.</div>}
                </div>
              )}
            </Fragment>
          );
        })}
      </div>
    </div>
  );
}

function NewPaAlgo({ data, employees, setModal }) {
  const [team, setTeam] = useState('Trainer');
  const [step, setStep] = useState('c1');
  const firedN = (rows) => (rows || []).filter((r) => r.status === 'fired' && !maternityNow(r.id)).length;
  const tabs = [['c1', 'Condition 1 · no assignments', firedN(data.c1)], ['c2', 'Condition 2 · utilization below 15%', firedN(data.c2)], ['c3', 'Condition 3 · utilization below 25%', firedN(data.c3)], ['c4', 'Condition 4 · utilization below 60%', firedN(data.c4)]];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        {['Trainer', 'Sales'].map((t) => (
          <div key={t} onClick={() => setTeam(t)} style={{ cursor: 'pointer', border: `1px solid ${team === t ? 'rgba(99,102,241,0.45)' : 'rgba(255,255,255,0.1)'}`, background: team === t ? 'rgba(99,102,241,0.2)' : 'rgba(255,255,255,0.03)', color: team === t ? '#C7C9FB' : '#A8AEC4', borderRadius: 10, padding: '8px 18px', fontSize: 13.5, fontWeight: 600 }}>{t}</div>
        ))}
      </div>
      {team === 'Sales' ? <NewPaSales rows={data.sales || []} employees={employees} setModal={setModal} /> : <>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {tabs.map(([key, label, n]) => (
          <div key={key} onClick={() => setStep(key)} style={{ cursor: 'pointer', border: `1px solid ${step === key ? 'rgba(99,102,241,0.6)' : 'rgba(255,255,255,0.1)'}`, background: step === key ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)', color: step === key ? '#A5A7FA' : '#A8AEC4', borderRadius: 10, padding: '9px 16px', fontSize: 13.5, fontWeight: 600, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span>{label}</span><span className="mono" style={{ fontSize: 11, opacity: 0.8 }}>{n} to review</span>
          </div>
        ))}
      </div>
      {step === 'c1' && <NewPaCond1 rows={data.c1 || []} employees={employees} setModal={setModal} />}
      {step === 'c2' && <NewPaUtilCond key="c2" rows={data.c2 || []} employees={employees} setModal={setModal} step={2} threshold={15} lowBand="3–6 months" highBand="45 days–3 months" windowText="in the last 180 days" />}
      {step === 'c3' && <NewPaUtilCond key="c3" rows={data.c3 || []} employees={employees} setModal={setModal} step={3} threshold={25} lowBand="6–12 months" highBand="3–5 months" windowText="in the last 180 days" />}
      {step === 'c4' && <NewPaUtilCond key="c4" rows={data.c4 || []} employees={employees} setModal={setModal} step={4} threshold={60} lowBand="12 months and above" highBand="5 months and above" windowText="in the last 360 days (12 months)" />}
      </>}
    </div>
  );
}

function PaAlgo({ employees, filter, setFilter, setModal }) {
  const [team, setTeam] = useState('Trainer');
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  const [firedOnly, setFiredOnly] = useState(true);
  // Needs Review / Clear / Missing data summary cards double as a filter —
  // independent of firedOnly below (which stays for the quick "just show me
  // what needs attention" default). Clicking the active card again clears it.
  const [statusFilter, setStatusFilter] = useState(null);
  // Local to this screen (unlike filter/setFilter, which is shared top-level
  // state reused across several screens) — a second, independent narrowing
  // dimension alongside the tier/region tabs. Reset whenever team or the
  // tier/region tab changes, since Trainer's band labels are tier-specific
  // (a band picked under one tier rarely exists under another) and a stale
  // selection would otherwise silently zero out the row list.
  const [bandFilter, setBandFilter] = useState(null);
  // Which row's evidence panel is open — one at a time, keyed by employee
  // id. Evidence is the raw data behind whatever fired (which months, which
  // assignment ids, etc.) shown inline so it's visible without opening the
  // employee modal or another screen.
  const [expandedId, setExpandedId] = useState(null);
  const [futureNrDetail, setFutureNrDetail] = useState(null);
  const [targetDetail, setTargetDetail] = useState(null);
  const [utilDetail, setUtilDetail] = useState(null); // Trainer: click the utilization cell for the last 6 months + averages

  // 'ASM' / 'ATM' are sections split out of Sales / Trainer by designation.
  const baseTeam = team === 'ATM' ? 'Trainer' : team === 'ASM' ? 'Sales' : team;
  const designationOf = (e) => (e.designation || '').trim();
  // Koenig gives manager-level (ASM-type) quarterly targets to some Sales
  // managers whose designation isn't "Assistant Sales Manager" (e.g. Regional
  // Manager) — they count as ASMs too.
  const isAsm = (e) => designationOf(e) === 'Assistant Sales Manager' || (e.quarterTargets || []).some((t) => t.type === 'ASM');
  const inSection = (e) => team === 'ASM' ? isAsm(e)
    : team === 'ATM' ? designationOf(e) === 'Assistant Technical Manager'
    : team === 'Sales' ? !isAsm(e)
    : designationOf(e) !== 'Assistant Technical Manager';
  const isTrainer = baseTeam === 'Trainer';
  const algoKey = isTrainer ? 'trainerPaAlgo' : 'salesPaAlgo';
  const tabKey = isTrainer ? 'tier' : 'region';

  // Everyone is listed, including people who have come back from maternity leave. Only someone whose last working day has
  // passed is left out; people on leave right now stay but go to the bottom, highlighted pink.
  const todayIstIso = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10);
  const lwdPassed = (e) => !!e.lastWorkingDay && String(e.lastWorkingDay).slice(0, 10) < todayIstIso;
  const pool = employees.filter((e) => e.team === baseTeam && inSection(e) && e[algoKey] && !lwdPassed(e) && (includeInactive || e.active !== false));
  const firedCount = pool.filter((e) => e[algoKey].status === 'fired').length;
  const clearCount = pool.filter((e) => e[algoKey].status === 'clear').length;
  const noDataCount = pool.filter((e) => isPaAlgoMissing(e[algoKey])).length;

  // Object.entries gives [value, label] pairs (both maps are keyed by the
  // underlying tier/region value) — swapped to [label, value] to match the
  // [label, val] destructuring below.
  const tabDefs = isTrainer
    ? [['All Tiers', null], ...Object.entries(PA_ALGO_TIER_LABELS).map(([val, label]) => [label, val])]
    : [['All Regions', null], ...Object.entries(PA_ALGO_REGION_LABELS).map(([val, label]) => [label, val])];
  const tabs = tabDefs.map(([label, val]) => ({
    label, val, active: filter === val || (!filter && !val),
    count: val ? pool.filter((e) => e[algoKey][tabKey] === val).length : pool.length,
  }));

  // Tenure band filter tabs — built from whichever band labels actually
  // occur in the current tier/region selection (bandPool), rather than a
  // fixed list, since Trainer's bands are tier-specific (e.g. K11's "any
  // tenure (K11)" vs the under-125K tier's "0-3 months"/"3-6 months"/…) and
  // an unfiltered "All Tiers" view mixes all three tiers' vocabularies.
  // Ordered by each label's lowest tenure_days in the current pool so it
  // always reads youngest-to-oldest regardless of which tier(s) contributed
  // the labels.
  const bandPool = pool.filter((e) => !filter || e[algoKey][tabKey] === filter);
  const bandMinTenure = new Map();
  for (const e of bandPool) {
    const b = e[algoKey].band;
    if (!b) continue;
    const t = e.tenure ?? 0;
    if (!bandMinTenure.has(b) || t < bandMinTenure.get(b)) bandMinTenure.set(b, t);
  }
  const bandLabels = [...bandMinTenure.keys()].sort((a, b) => bandMinTenure.get(a) - bandMinTenure.get(b));
  const bandTabs = [['All tenure bands', null], ...bandLabels.map((l) => [l, l])].map(([label, val]) => ({
    label, val, active: bandFilter === val || (!bandFilter && !val),
    count: val ? bandPool.filter((e) => e[algoKey].band === val).length : bandPool.length,
  }));

  const q = search.trim().toLowerCase();
  const rows = pool
    .filter((e) => !filter || e[algoKey][tabKey] === filter)
    .filter((e) => !bandFilter || e[algoKey].band === bandFilter)
    .filter((e) => !statusFilter || (statusFilter === 'missing' ? isPaAlgoMissing(e[algoKey]) : e[algoKey].status === statusFilter))
    // The "needs attention only" default must not hide the rows a status card
    // was clicked to show (Missing data / Clear are never 'fired').
    .filter((e) => statusFilter || !firedOnly || e[algoKey].status === 'fired' || e[algoKey].negFeedbackSuggestion)
    .filter((e) => !q || e.name.toLowerCase().includes(q) || String(e.id).toLowerCase().includes(q))
    .map(decorate)
    // Tenure band order — youngest first (0-3 months, then 3-6, etc.),
    // same for both teams since it's driven by raw tenure_days rather than
    // each tier's own differently-worded band labels.
    .sort((a, b) => (Number(!!maternityNow(a.id)) - Number(!!maternityNow(b.id))) || (a.tenure ?? 0) - (b.tenure ?? 0) || a.name.localeCompare(b.name));

  const gridCols = isTrainer ? '1.2fr .6fr .7fr .8fr 1.5fr .8fr .8fr 26px' : '1.4fr .8fr 1.5fr .8fr 1.5fr .8fr 1fr 26px';
  // Current calendar month's utilization, read off the same trailing
  // history the PA Algo evidence panel uses — falls back to the most
  // recent month on file (labelled) if this month hasn't synced yet.
  function thisMonthUtil(e) {
    const details = e.utilMonthlyDetails;
    if (!details?.length) return null;
    const now = new Date();
    const key = `${now.toLocaleString('en-US', { month: 'short' })} ${now.getFullYear()}`;
    const current = details.find((m) => m.month === key);
    if (current?.util != null) return { label: `${current.util}%`, isCurrent: true };
    const latest = [...details].reverse().find((m) => m.util != null);
    return latest ? { label: `${latest.util}% (${latest.month})`, isCurrent: false } : null;
  }
  const quarterTargetLabel = quarterTargetFor;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        {['Trainer', 'ATM', 'Sales', 'ASM'].map((t) => (
          <div key={t} onClick={() => { setTeam(t); setFilter(null); setBandFilter(null); setStatusFilter(null); }} style={{ cursor: 'pointer', border: `1px solid ${team === t ? 'rgba(99,102,241,0.45)' : 'rgba(255,255,255,0.1)'}`, background: team === t ? 'rgba(99,102,241,0.2)' : 'rgba(255,255,255,0.03)', color: team === t ? '#FFFFFF' : '#9BA1B8', borderRadius: 10, padding: '8px 16px', fontSize: 13, fontWeight: 600 }}>
            {t}
          </div>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 16 }}>
        <div onClick={() => setStatusFilter(statusFilter === 'fired' ? null : 'fired')} style={{ cursor: 'pointer', border: `1px solid rgba(244,63,94,${statusFilter === 'fired' ? 0.7 : 0.28})`, background: 'linear-gradient(150deg,rgba(244,63,94,0.13),rgba(244,63,94,0.02))', borderRadius: 16, padding: 20 }}><div style={{ fontSize: 12, color: '#A8AEC4' }}>Needs Review</div><div className="disp" style={{ fontSize: 36, fontWeight: 600, marginTop: 6, color: '#F43F5E' }}>{firedCount}</div></div>
        <div onClick={() => setStatusFilter(statusFilter === 'clear' ? null : 'clear')} style={{ cursor: 'pointer', border: `1px solid rgba(20,184,166,${statusFilter === 'clear' ? 0.7 : 0.28})`, background: 'linear-gradient(150deg,rgba(20,184,166,0.13),rgba(20,184,166,0.02))', borderRadius: 16, padding: 20 }}><div style={{ fontSize: 12, color: '#A8AEC4' }}>Clear</div><div className="disp" style={{ fontSize: 36, fontWeight: 600, marginTop: 6, color: '#5EEAD4' }}>{clearCount}</div></div>
        <div onClick={() => setStatusFilter(statusFilter === 'missing' ? null : 'missing')} style={{ cursor: 'pointer', border: `1px solid rgba(245,158,11,${statusFilter === 'missing' ? 0.7 : 0.28})`, background: 'linear-gradient(150deg,rgba(245,158,11,0.13),rgba(245,158,11,0.02))', borderRadius: 16, padding: 20 }}><div style={{ fontSize: 12, color: '#A8AEC4' }}>Missing data</div><div className="disp" style={{ fontSize: 36, fontWeight: 600, marginTop: 6, color: '#F59E0B' }}>{noDataCount}</div></div>
      </div>
      {statusFilter && (
        <div onClick={() => setStatusFilter(null)} style={{ cursor: 'pointer', alignSelf: 'flex-start', border: '1px solid rgba(99,102,241,0.4)', background: 'rgba(99,102,241,0.1)', color: '#A5A7FA', borderRadius: 10, padding: '8px 14px', fontSize: 12.5 }}>
          Filtered to: {statusFilter === 'fired' ? 'Needs Review' : statusFilter === 'clear' ? 'Clear' : 'Missing data'} ×
        </div>
      )}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {tabs.map((t) => (
          <div key={t.label} onClick={() => { setFilter(t.val); setBandFilter(null); }} style={{ cursor: 'pointer', border: `1px solid ${t.active ? 'rgba(99,102,241,0.45)' : 'rgba(255,255,255,0.1)'}`, background: t.active ? 'rgba(99,102,241,0.2)' : 'rgba(255,255,255,0.03)', color: t.active ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '8px 16px', fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span>{t.label}</span><span className="mono" style={{ fontSize: 11, opacity: 0.75 }}>{t.count}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {bandTabs.map((t) => (
          <div key={t.label} onClick={() => setBandFilter(t.val)} style={{ cursor: 'pointer', border: `1px solid ${t.active ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: t.active ? 'rgba(20,184,166,0.16)' : 'rgba(255,255,255,0.03)', color: t.active ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '7px 14px', fontSize: 12.5, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span>{t.label}</span><span className="mono" style={{ fontSize: 10.5, opacity: 0.75 }}>{t.count}</span>
          </div>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          value={search}
          onChange={(ev) => setSearch(ev.target.value)}
          placeholder="Search by name or employee ID…"
          style={{ flex: 1, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }}
        />
        <FiredOnlyToggle value={firedOnly} onChange={setFiredOnly} allLabel={isTrainer ? 'All Trainers' : 'All Sales'} />
        <IncludeInactiveToggle value={includeInactive} onChange={setIncludeInactive} />
      </div>
      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: gridCols, columnGap: isTrainer ? 0 : 18, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          {isTrainer
            ? <><span>Employee</span><span>This month</span><span>Salary tier</span><span>Tenure band</span><span>Rule</span><span>Status</span><span style={{ textAlign: 'right' }}>Neg. feedback (7d)</span><span /></>
            : <><span>Employee</span><span>Region</span><span>Quarter targets ({TARGET_QUARTERS.map((q) => q.name).join(' · ')} {TARGET_QUARTERS[0].year} · True NR)</span><span>Tenure band</span><span>Rule</span><span style={{ textAlign: 'right' }}>Status</span><span>Future NR</span><span /></>}
        </div>
        {rows.map((e) => {
          const algo = e[algoKey];
          // Under 3 months tenure there are no PA Algo criteria — say so instead of 'No data'.
          const st = !isTrainer && algo.status === 'no-data' && /^No PA Algo criteria/.test(algo.rule || '')
            ? { label: '<3 months tenure', bg: 'rgba(255,255,255,0.05)', color: '#A8AEC4', border: 'rgba(255,255,255,0.14)' }
            : PA_ALGO_STATUS_STYLE[algo.status] || PA_ALGO_STATUS_STYLE['no-data'];
          const sugg = isTrainer && algo.negFeedbackSuggestion ? NEG_FEEDBACK_SUGGESTION_STYLE[algo.negFeedbackSuggestion] : null;
          // Sales rows always open: the SCs Raised block is shown whether or not a rule fired.
          const hasEvidence = algo.evidence?.length > 0 || !isTrainer;
          const isExpanded = expandedId === e.id;
          const util = isTrainer ? thisMonthUtil(e) : null;
          const targets = !isTrainer ? TARGET_QUARTERS.map((q) => ({ q, t: quarterTargetLabel(e, 'true', q) })) : [];
          const futureNr = !isTrainer ? futureNrSummary(e) : null;
          return (
            <Fragment key={e.id}>
              <div className="hoverrow" onClick={() => setModal(e)} style={{ display: 'grid', gridTemplateColumns: gridCols, columnGap: isTrainer ? 0 : 18, padding: '14px 18px', alignItems: 'center', borderBottom: isExpanded ? 'none' : '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', fontSize: 13, ...e.rowStyle, ...(maternityNow(e.id) ? { background: 'rgba(244,114,182,0.08)', borderLeft: '3px solid rgba(244,114,182,0.55)' } : {}) }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontWeight: 600 }}>{e.name}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{e.id}{e.inactive ? ' · Inactive' : ''}</span>
                  <ResignedBadge e={e} />
                  {e.tenure != null && (
                    <span className="mono" style={{ fontSize: 10, color: '#6E7488' }}>{formatTenure(e.tenure)}</span>
                  )}
                  {e.activePipRange && <span style={{ fontSize: 10, color: '#F59E0B' }}>{e.activePipRange}</span>}
                </div>
                {isTrainer && (
                  <span onClick={(ev) => { ev.stopPropagation(); setUtilDetail(e); }} title="Last 6 months + 3 and 6 month averages" style={{ fontSize: 12, color: util?.isCurrent ? '#A5A7FA' : '#8A90A8', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>{util?.label || 'View'}</span>
                )}
                <span style={{ fontSize: 12, color: '#A8AEC4' }}>{isTrainer ? (PA_ALGO_TIER_LABELS[algo.tier] || '—') : (PA_ALGO_REGION_LABELS[algo.region] || '—')}</span>
                {!isTrainer && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                    {targets.map(({ q, t: target }) => (
                      <div key={q.name} style={{ display: 'flex', gap: 6, alignItems: 'baseline' }}>
                        <span className="mono" style={{ fontSize: 10, color: '#6E7488', width: 18 }}>{q.name}</span>
                        {target?.unavailable ? <span title={target.unavailable} style={{ fontSize: 12, color: '#6E7488' }}>—</span> : target ? (
                          <span onClick={(ev) => { ev.stopPropagation(); setTargetDetail({ emp: e, target }); }} style={{ cursor: 'pointer' }}>
                            <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: target.achieved ? '#5EEAD4' : '#F87171', textDecoration: 'underline', textUnderlineOffset: 3 }}>{target.targetLabel} / {target.nrLabel} <span style={{ fontWeight: 400, fontSize: 10.5 }}>· {target.pct}{target.isTrue ? ` · ${target.monthsAvailable}/3 mo` : ''}</span></span>
                          </span>
                        ) : <span style={{ fontSize: 12, color: '#6E7488' }}>—</span>}
                      </div>
                    ))}
                  </div>
                )}
                <span style={{ fontSize: 12, color: '#A8AEC4' }}>{algo.band || '—'}</span>
                <span style={{ fontSize: 12, color: '#A8AEC4' }}>{algo.rule || '—'}</span>
                {isTrainer
                  ? <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{st.label}</span>
                  : <span style={{ justifySelf: 'end', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{st.label}</span>}
                {!isTrainer && (
                  futureNr ? (
                    <span onClick={(ev) => { ev.stopPropagation(); setFutureNrDetail(e); }} className="mono" style={{ fontSize: 12.5, color: '#A5A7FA', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>
                      {futureNr.label}
                    </span>
                  ) : <span style={{ fontSize: 12, color: '#6E7488' }}>—</span>
                )}
                {isTrainer && (sugg
                  ? <span style={{ justifySelf: 'end', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: sugg.bg, color: sugg.color, border: `1px solid ${sugg.border}` }}>{sugg.label}</span>
                  : <span style={{ justifySelf: 'end', fontSize: 12, color: '#6E7488' }}>—</span>)}
                <button
                  type="button"
                  title={hasEvidence ? 'Show the data behind this' : undefined}
                  onClick={(ev) => { ev.stopPropagation(); if (hasEvidence) setExpandedId(isExpanded ? null : e.id); }}
                  style={{ justifySelf: 'center', background: 'none', border: 'none', padding: 0, fontSize: 12, color: hasEvidence ? '#9BA1B8' : 'transparent', cursor: hasEvidence ? 'pointer' : 'default' }}
                >
                  {hasEvidence ? (isExpanded ? '▾' : '▸') : ''}
                </button>
              </div>
              {isExpanded && hasEvidence && <PaAlgoEvidence evidence={algo.evidence} emp={e} />}
            </Fragment>
          );
        })}
        {!rows.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No {isTrainer ? 'Trainers' : 'Sales reps'} match this filter.</div>}
      </div>
      {futureNrDetail && <FutureNrModal emp={futureNrDetail} onClose={() => setFutureNrDetail(null)} />}
      {targetDetail && <QuarterTargetModal emp={targetDetail.emp} target={targetDetail.target} onClose={() => setTargetDetail(null)} />}
      {utilDetail && <UtilizationModal emp={utilDetail} onClose={() => setUtilDetail(null)} />}
    </div>
  );
}

// A trainer's utilization for the last 6 months including the current one
// (newest first) with the 3 and 6 month averages, current month counted. Same
// utilization figures as the rest of the dashboard (176 h/month capacity).
const UTIL_MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
function UtilizationModal({ emp, onClose }) {
  const details = emp.utilMonthlyDetails || [];
  const idxOf = (label) => { const m = /^([A-Za-z]{3})[a-z]*[-\s](\d{4})$/.exec(String(label || '').trim()); return m ? Number(m[2]) * 12 + UTIL_MON.indexOf(m[1].toLowerCase()) : null; };
  const byIdx = new Map(details.map((d) => [idxOf(d.month), d]));
  const now = new Date();
  const cur = now.getFullYear() * 12 + now.getMonth();
  const label = (i) => `${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][i % 12]} ${Math.floor(i / 12)}`;
  const six = Array.from({ length: 6 }, (_, k) => cur - k).map((i) => ({ i, d: byIdx.get(i) || null }));
  const avgOf = (rows) => { const v = rows.filter((r) => r.d && Number.isFinite(Number(r.d.util))).map((r) => Number(r.d.util)); return v.length ? { avg: v.reduce((s, x) => s + x, 0) / v.length, n: v.length } : null; };
  const a3 = avgOf(six.slice(0, 3)), a6 = avgOf(six);
  const pc = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(Number(v))}%`);
  const hrs = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : `${Math.round(Number(v) * 10) / 10}h`);
  const col = (v) => (v == null ? '#6E7488' : Number(v) >= 50 ? '#5EEAD4' : '#F87171');
  const gridCols = 'minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr)';
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 480, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — utilization</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>Last 6 months, latest first (this month included)</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '14px 24px 0', display: 'flex', gap: 10 }}>
          {[['3-month avg', a3], ['6-month avg', a6]].map(([t, a]) => (
            <div key={t} style={{ flex: 1, border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.03)', borderRadius: 12, padding: '12px 14px' }}>
              <div style={{ fontSize: 11.5, color: '#8A90A8' }}>{t}</div>
              <div className="disp" style={{ fontSize: 22, fontWeight: 600, color: col(a?.avg), marginTop: 4 }}>{a ? `${Math.round(a.avg)}%` : '—'}</div>
              {a && <div style={{ fontSize: 10.5, color: '#6E7488', marginTop: 2 }}>over {a.n} month{a.n === 1 ? '' : 's'} with data</div>}
            </div>
          ))}
        </div>
        <div style={{ padding: '8px 24px 22px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
            <span>Month</span><span style={{ textAlign: 'right' }}>Utilization</span><span style={{ textAlign: 'right' }}>Hours</span>
          </div>
          {six.map(({ i, d }) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: '#C7CBDA' }}>{label(i)}{i === cur && <span style={{ fontSize: 10.5, color: '#6E7488' }}> (so far)</span>}</span>
              <span className="mono" style={{ textAlign: 'right', color: col(d?.util) }}>{pc(d?.util)}</span>
              <span className="mono" style={{ textAlign: 'right', color: '#8A90A8' }}>{hrs(d?.hours)}</span>
            </div>
          ))}
          <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.5, marginTop: 8 }}>Averages include the current month (still in progress); a month with no figure is left out and the count says how many were used. Green is 50% or more.</div>
        </div>
      </div>
    </div>
  );
}

const lakhs = (n) => '₹' + (n / 100000).toFixed(1) + 'L';

// Future NR - NR already booked for the months after the current one (Koenig
// CC/ENR feed with a future end date, see syncPms). null = never synced.
function futureNrSummary(e) {
  if (!e.nrFutureDetails) return null;
  return { label: lakhs(e.nrFutureDetails.reduce((sum, m) => sum + (m.nr || 0), 0)) };
}

// How the "target / achieved" figure is worked out: achieved is the employee's True NR from the Koenig API for all
// three months of the quarter (lib/quarterTrueNr.js), against Koenig's CSM target.
function QuarterTargetModal({ emp, target, onClose }) {
  const lakhs = (n) => '₹' + (n / 100000).toFixed(1) + 'L';
  // An upcoming month = later than the current calendar month (month keys look like 'Dec-2026').
  const MON3 = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const nowIdx = new Date().getFullYear() * 12 + new Date().getMonth();
  const isUpcoming = (key) => { const [mo, yr] = String(key).split('-'); return Number(yr) * 12 + MON3.indexOf(mo.slice(0, 3).toLowerCase()) > nowIdx; };
  const q = target.q;
  const gridCols = '1fr 1fr';
  const color = target.achieved ? '#5EEAD4' : '#F87171';
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(ev) => ev.stopPropagation()} style={{ width: '100%', maxWidth: 460, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — {q.name} {q.year} target</div>
            <div className="mono" style={{ fontSize: 12.5, color, marginTop: 3 }}>{target.targetLabel} target / {target.nrLabel} achieved · {target.pct}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <span>Month</span><span style={{ textAlign: 'right' }}>True NR (Koenig API)</span>
          </div>
          {target.breakdown.map((m) => (
            <div key={m.month} style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: '#C7CBDA' }}>{m.month.replace('-', ' ')}{m.isFuture && <span style={{ fontSize: 10.5, color: '#A5A7FA' }}> (booked)</span>}</span>
              {m.trueNr == null ? (isUpcoming(m.month) ? <span style={{ textAlign: 'right', fontSize: 11.5, fontStyle: 'italic', color: '#A8AEC4' }}>No numbers returned from API</span> : <span />) : <span className="mono" style={{ textAlign: 'right', color: m.trueNr < 0 ? '#F87171' : '#5EEAD4' }}>{lakhs(m.trueNr)}</span>}
            </div>
          ))}
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', fontSize: 13, fontWeight: 600 }}>
            <span style={{ color: '#FFFFFF' }}>Achieved (sum of 3 months)</span>
            <span className="mono" style={{ textAlign: 'right', color: '#FFFFFF' }}>{target.nrLabel}</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '4px 0 10px', fontSize: 13 }}>
            <span style={{ color: '#A8AEC4' }}>Target ({q.name} CSM target)</span>
            <span className="mono" style={{ textAlign: 'right', color: '#A8AEC4' }}>{target.targetLabel}</span>
          </div>
          <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 8, lineHeight: 1.55 }}>
            Achieved % = {target.nrLabel} ÷ {target.targetLabel} × 100 = <b style={{ color }}>{target.pct}</b>. Achieved is True NR (net of salary and marketing cost) exactly as Koenig's API returns it, summed across the three calendar months of {q.name} {q.year}. A month marked "booked" has not finished yet: its figure is Koenig's True NR for revenue already booked for it. A month with no number is left blank and adds nothing to the total; for an upcoming month the API has not returned anything for, the row says so. The target is the CSM target Koenig holds for this quarter.
          </div>
        </div>
      </div>
    </div>
  );
}

function FutureNrModal({ emp, onClose }) {
  const months = emp.nrFutureDetails || [];
  const gridCols = '1fr 1fr';
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 440, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — future NR</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{lakhs(months.reduce((sum, m) => sum + (m.nr || 0), 0))} booked for upcoming months</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <span>Month</span><span style={{ textAlign: 'right' }}>NR</span>
          </div>
          {months.map((m) => (
            <div key={m.month} style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
              <span style={{ color: '#C7CBDA' }}>{m.month.replace('-', ' ')}</span>
              <span className="mono" style={{ textAlign: 'right', color: m.nr > 0 ? '#5EEAD4' : '#6E7488' }}>{lakhs(m.nr)}</span>
            </div>
          ))}
          <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 14, lineHeight: 1.5 }}>
            NR already recorded against months after the current one. Not counted in the PA Algo's NR checks.
          </div>
        </div>
      </div>
    </div>
  );
}

// The raw data behind a fired (or any) PA Algo condition — one block per
// contributing condition (e.g. the band's own utilization/NR check, plus a
// negative-feedback or zero-SC override if that also fired), each a small
// table of the exact months/assignments/SCs involved. Shown inline under
// the row it belongs to so the reason for a flag is fully visible without
// opening the employee modal or another screen.
function PaAlgoEvidence({ evidence, emp }) {
  // Sales NR tables get a True NR column beside NR. The band checks decide on
  // NR before salary and marketing cost; the ROI rules decide on True NR (their
  // own evidence tables already show True NR only).
  const trueByMonth = new Map((emp?.trueNrDetails || []).map((m) => [m.month, m.trueNr]));
  const withTrue = (ev) => {
    if (emp?.team !== 'Sales' || ev.columns?.[0] !== 'Month' || ev.columns?.[1] !== 'NR' || !ev.rows?.length) return ev;
    return {
      ...ev,
      columns: ['Month', 'NR (before salary & mktg cost)', 'True NR'],
      rows: ev.rows.map((r) => [...r, trueByMonth.has(r[0]) ? '₹' + trueByMonth.get(r[0]).toLocaleString('en-IN') : '—']),
    };
  };
  evidence = (evidence || []).map(withTrue);
  // SCs raised — informational for Sales, shown regardless of whether any rule fired.
  const scDates = (emp?.scDetails || []).map((s) => s.createdOn).filter(Boolean).sort();
  const scRecent = scDates.filter((d) => Date.now() - new Date(d).getTime() <= 30 * 86400000).length;
  const scLast = scDates.length ? scDates[scDates.length - 1].slice(0, 10) : null;
  // Index scores sit alongside the rule evidence — informational, not PA Algo rules.
  const idxKeys = indexKeysFor(emp);
  return (
    <div style={{ padding: '2px 18px 16px 40px', background: 'rgba(255,255,255,0.015)', borderBottom: '1px solid rgba(255,255,255,0.05)', display: 'flex', flexDirection: 'column', gap: 14 }}>
      {emp?.team === 'Sales' && (
        <div>
          <div style={{ fontSize: 11, fontWeight: 600, color: '#C7CBDA', textTransform: 'uppercase', letterSpacing: '.04em' }}>SCs Raised</div>
          <div style={{ fontSize: 12, color: '#8A90A8', marginTop: 3 }}>
            <b style={{ color: scRecent > 0 ? '#5EEAD4' : '#C7CBDA' }}>{scRecent}</b> {scRecent === 1 ? 'student card' : 'student cards'} raised in the last 30 days · Last SC raised: <b style={{ color: '#C7CBDA' }}>{scLast || 'none on file'}</b>. Shown for reference — it is not one of the PA Algo's rules.
          </div>
        </div>
      )}
      {idxKeys.map((k) => {
        const rows = indexRows(emp, k);
        const label = INDEX_LABELS[k];
        return (
          <div key={k}>
            <div style={{ fontSize: 11, fontWeight: 600, color: '#C7CBDA', textTransform: 'uppercase', letterSpacing: '.04em' }}>{label}</div>
            <div style={{ fontSize: 12, color: '#8A90A8', marginTop: 3 }}>
              {rows.length
                ? <>Latest score <b style={{ color: scoreColor(rows[0].score) }}>{rows[0].score.toLocaleString('en-IN')}</b> (saved {rows[0].month}). Shown for reference — it is not one of the PA Algo's rules.</>
                : `Not in Koenig's ${label} feed yet.`}
            </div>
            {rows.length > 1 && (
              <table style={{ width: '100%', maxWidth: 560, borderCollapse: 'collapse', fontSize: 12, marginTop: 6 }}>
                <thead><tr><th style={{ textAlign: 'left', padding: '3px 10px 3px 0', color: '#5C6178', fontWeight: 500 }}>Month</th><th style={{ textAlign: 'left', padding: '3px 10px 3px 0', color: '#5C6178', fontWeight: 500 }}>{label}</th></tr></thead>
                <tbody>{rows.map((r) => <tr key={r.month}><td style={{ padding: '2px 10px 2px 0', color: '#A8AEC4' }}>{r.month}</td><td style={{ padding: '2px 10px 2px 0', color: '#A8AEC4' }}>{r.score.toLocaleString('en-IN')}</td></tr>)}</tbody>
              </table>
            )}
          </div>
        );
      })}
      {evidence.map((ev, i) => (
        <div key={i}>
          <div style={{ fontSize: 11, fontWeight: 600, color: '#C7CBDA', textTransform: 'uppercase', letterSpacing: '.04em' }}>{ev.label}</div>
          {ev.summary && <div style={{ fontSize: 12, color: '#8A90A8', marginTop: 3 }}>{ev.summary}</div>}
          {ev.rows?.length > 0 && (
            <table style={{ width: '100%', maxWidth: 560, borderCollapse: 'collapse', fontSize: 12, marginTop: 6 }}>
              <thead>
                <tr>{ev.columns.map((c, ci) => <th key={ci} style={{ textAlign: 'left', padding: '3px 10px 3px 0', color: '#5C6178', fontWeight: 500 }}>{c}</th>)}</tr>
              </thead>
              <tbody>
                {ev.rows.map((r, ri) => (
                  <tr key={ri}>{r.map((cell, ci) => <td key={ci} style={{ padding: '2px 10px 2px 0', color: '#A8AEC4' }}>{cell}</td>)}</tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
    </div>
  );
}

function WorryIndex({ employees, filter, setFilter, setModal }) {
  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);
  // Defaults to off — isScoredEmployee (lib/data.js) now scores every
  // employee, not just New Joiners/active PA-PIP, by explicit request, so
  // this screen should show everyone by default too. A long-tenured
  // veteran's "weeks since joining" signal math (SCs raised, tech calls <
  // 1/week) can still explode into a score in the thousands — that's an
  // accepted tradeoff of scoring everyone, not a bug — so the toggle stays
  // available for narrowing back down to New Joiners when that noise isn't
  // wanted.
  const [njOnly, setNjOnly] = useState(false);
  const [missing, setMissing] = useState([]);
  const toggleMissing = (key) => setMissing((m) => (m.includes(key) ? m.filter((k) => k !== key) : [...m, key]));
  // Weekly/Monthly/6 Months/All time — recomputes score, signalReport and
  // trendNote per employee for the selected window rather than reading the
  // all-time values lib/queries.js already attached server-side. Safe to
  // always recompute (even for 'All time'): computeSignalReport(e) with no
  // `since` produces the exact same result as the server did. Signals
  // without a countInWindow (see SIGNAL_DEFS) surface as 'not-windowed'
  // under Weekly/Monthly/6 Months rather than silently keeping their
  // all-time count under a window label that would misrepresent them.
  const [windowKey, setWindowKey] = useState('3month');
  // Custom range is a 5th option alongside the WORRY_WINDOWS presets — not
  // itself in that list (it has no fixed `days`), so it's tracked as its
  // own state and only consulted when windowKey === 'custom'.
  const [customRange, setCustomRange] = useState({ from: '', to: '' });
  const isCustomWindow = windowKey === 'custom';
  const windowDef = WORRY_WINDOWS.find((w) => w.key === windowKey) || WORRY_WINDOWS[0];
  const since = isCustomWindow
    // Only a "to" date picked still counts as windowed ("everything up
    // through that date") rather than silently falling back to all-time —
    // an epoch since with no lower bound of its own.
    ? (customRange.from ? new Date(`${customRange.from}T00:00:00`) : customRange.to ? new Date(0) : null)
    : windowSince(windowDef.days);
  const until = isCustomWindow && customRange.to ? new Date(`${customRange.to}T23:59:59`) : null;
  const windowLabel = isCustomWindow
    ? (customRange.from && customRange.to ? `${customRange.from} → ${customRange.to}` : 'Custom range (pick both dates)')
    : windowDef.label;
  const windowTrendPhrase = isCustomWindow ? `between ${customRange.from || '…'} and ${customRange.to || '…'}` : windowDef.trendPhrase;
  const windowedEmployees = employees.map((e) => {
    const signalReport = computeSignalReport(e, since ? { since, until } : {});
    const signals = signalReport.filter((s) => s.status === 'fired');
    return { ...e, signalReport, signals, score: e.predScore ?? computeWorryScore(signals), trendNote: e.predNote ?? trendNoteFor(signals, windowTrendPhrase) };
  });
  // score is non-null for every employee now (isScoredEmployee always
  // returns true) — the `!= null` check is just defensive.
  const active = windowedEmployees.map(decorate).filter((e) => (includeInactive || !e.inactive) && e.score != null && (!njOnly || isNewJoiner(e.tenure)));
  const tabs = [['All Departments', null], ['Sales', 'Sales'], ['Trainer', 'Trainer'], ['PT Team', 'PT Team'], ['FM Team', 'FM Team'], ['Recruitment Team', 'Recruitment Team']].map(([label, val]) => ({
    label, val, active: filter === val || (!filter && !val),
    count: val ? active.filter((e) => e.team === val).length : active.length,
  }));
  const q = search.trim().toLowerCase();
  const missingDefs = missingFiltersFor(filter);
  const ranked = active
    .filter((e) => !filter || e.team === filter)
    .filter((e) => !q || e.name.toLowerCase().includes(q) || String(e.id).toLowerCase().includes(q))
    .filter((e) => !missing.length || missing.every((k) => missingDefs.find((d) => d.key === k)?.test(e)))
    // People on maternity leave today go to the bottom (still ranked by score among themselves).
    .sort((a, b) => (Number(!!maternityNow(a.id)) - Number(!!maternityNow(b.id))) || a.score - b.score);
  const bandCounts = ranked.reduce((acc, e) => {
    acc[e.bandLabel] = (acc[e.bandLabel] || 0) + 1;
    return acc;
  }, {});
  // Reference tables scope to whichever department tab is selected, and each
  // row shows real coverage for that scope instead of just the static weight.
  const coverageFor = (s) => {
    const eligible = ranked.filter((e) => appliesToTeam(s.teams, e.team));
    const fired = eligible.filter((e) => e.signals.some((sig) => sig.label === s.label)).length;
    const noData = eligible.filter((e) => e.signalReport.find((r) => r.label === s.label)?.status === 'no-data').length;
    const notWindowed = eligible.filter((e) => e.signalReport.find((r) => r.label === s.label)?.status === 'not-windowed').length;
    return { eligible: eligible.length, fired, noData, notWindowed };
  };
  const posSignals = POS_SIGNALS.filter((s) => !filter || appliesToTeam(s.teams, filter));
  const negSignals = NEG_SIGNALS.filter((s) => !filter || appliesToTeam(s.teams, filter));

  const [showWeights, setShowWeights] = useState(false);
  const weightsBlock = (
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 22 }}>
        <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 16, background: 'rgba(20,184,166,0.03)', overflow: 'hidden' }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)' }} className="mono">
            <span style={{ fontSize: 10.5, letterSpacing: '.14em', color: '#14B8A6', textTransform: 'uppercase' }}>Positive signals</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr .8fr .5fr .9fr', padding: '9px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.08em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
            <span>Signal</span><span>Applies to</span><span style={{ textAlign: 'right' }}>Weight</span><span style={{ textAlign: 'right' }}>Coverage</span>
          </div>
          {posSignals.map((s) => {
            const cov = coverageFor(s);
            return (
              <div key={s.label} style={{ display: 'grid', gridTemplateColumns: '1fr .8fr .5fr .9fr', padding: '10px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.04)', opacity: !s.live ? 0.45 : !s.windowed && since != null ? 0.6 : 1 }}>
                <span style={{ fontSize: 13, color: '#C7CBDA', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span>{s.label}{s.note && <span className="mono" style={{ display: 'block', fontSize: 10, color: '#6E7488', marginTop: 2 }}>{s.note}</span>}</span>
                  {!s.live && <span className="mono" style={{ fontSize: 8.5, letterSpacing: '.06em', color: '#6E7488', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 999, padding: '2px 6px', textTransform: 'uppercase' }}>not tracked</span>}
                  {s.live && !s.windowed && since != null && <span className="mono" style={{ fontSize: 8.5, letterSpacing: '.06em', color: '#6E7488', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 999, padding: '2px 6px', textTransform: 'uppercase' }}>not dated</span>}
                </span>
                <span style={{ fontSize: 11, color: '#6E7488' }}>{s.teams}</span>
                <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12.5, color: '#14B8A6' }}>{s.w}</span>
                <span style={{ textAlign: 'right', fontSize: 11, color: '#6E7488' }}>
                  {s.live ? `fired ${cov.fired}/${cov.eligible}${cov.noData ? ` · ${cov.noData} no data` : ''}${cov.notWindowed ? ` · ${cov.notWindowed} not dated` : ''}` : '—'}
                </span>
              </div>
            );
          })}
        </div>
        <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 16, background: 'rgba(244,63,94,0.03)', overflow: 'hidden' }}>
          <div style={{ padding: '14px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)' }} className="mono">
            <span style={{ fontSize: 10.5, letterSpacing: '.14em', color: '#F43F5E', textTransform: 'uppercase' }}>Negative signals</span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr .8fr .5fr .9fr', padding: '9px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.08em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
            <span>Signal</span><span>Applies to</span><span style={{ textAlign: 'right' }}>Weight</span><span style={{ textAlign: 'right' }}>Coverage</span>
          </div>
          {negSignals.map((s) => {
            const cov = coverageFor(s);
            return (
              <div key={s.label} style={{ display: 'grid', gridTemplateColumns: '1fr .8fr .5fr .9fr', padding: '10px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.04)', opacity: !s.live ? 0.45 : !s.windowed && since != null ? 0.6 : 1 }}>
                <span style={{ fontSize: 13, color: '#C7CBDA', display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span>{s.label}{s.note && <span className="mono" style={{ display: 'block', fontSize: 10, color: '#6E7488', marginTop: 2 }}>{s.note}</span>}</span>
                  {!s.live && <span className="mono" style={{ fontSize: 8.5, letterSpacing: '.06em', color: '#6E7488', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 999, padding: '2px 6px', textTransform: 'uppercase' }}>not tracked</span>}
                  {s.live && !s.windowed && since != null && <span className="mono" style={{ fontSize: 8.5, letterSpacing: '.06em', color: '#6E7488', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 999, padding: '2px 6px', textTransform: 'uppercase' }}>not dated</span>}
                </span>
                <span style={{ fontSize: 11, color: '#6E7488' }}>{s.teams}</span>
                <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12.5, color: '#F87171' }}>{s.w}</span>
                <span style={{ textAlign: 'right', fontSize: 11, color: '#6E7488' }}>
                  {s.live ? `fired ${cov.fired}/${cov.eligible}${cov.noData ? ` · ${cov.noData} no data` : ''}${cov.notWindowed ? ` · ${cov.notWindowed} not dated` : ''}` : '—'}
                </span>
              </div>
            );
          })}
        </div>
      </div>
  );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {tabs.map((t) => (
          <div key={t.label} onClick={() => setFilter(t.val)} style={{ cursor: 'pointer', border: `1px solid ${t.active ? 'rgba(99,102,241,0.45)' : 'rgba(255,255,255,0.1)'}`, background: t.active ? 'rgba(99,102,241,0.2)' : 'rgba(255,255,255,0.03)', color: t.active ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '8px 16px', fontSize: 13, display: 'flex', gap: 8, alignItems: 'center' }}>
            <span>{t.label}</span><span className="mono" style={{ fontSize: 11, opacity: 0.75 }}>{t.count}</span>
          </div>
        ))}
        <div onClick={() => setShowWeights(true)} style={{ cursor: 'pointer', marginLeft: 'auto', border: '1px solid rgba(99,102,241,0.45)', background: 'rgba(99,102,241,0.16)', color: '#C7C9FB', borderRadius: 999, padding: '8px 16px', fontSize: 13, fontWeight: 600 }}>View Weights</div>
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <span className="mono" style={{ fontSize: 10, letterSpacing: '.1em', color: '#5C6178', textTransform: 'uppercase', marginRight: 2 }}>Window</span>
        {WORRY_WINDOWS.map((w) => (
          <div key={w.key} onClick={() => setWindowKey(w.key)} style={{ cursor: 'pointer', border: `1px solid ${windowKey === w.key ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: windowKey === w.key ? 'rgba(20,184,166,0.18)' : 'rgba(255,255,255,0.03)', color: windowKey === w.key ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '6px 14px', fontSize: 12.5 }}>
            {w.label}
          </div>
        ))}
        <div onClick={() => setWindowKey('custom')} style={{ cursor: 'pointer', border: `1px solid ${isCustomWindow ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: isCustomWindow ? 'rgba(20,184,166,0.18)' : 'rgba(255,255,255,0.03)', color: isCustomWindow ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '6px 14px', fontSize: 12.5 }}>
          Custom range
        </div>
        {isCustomWindow && (
          <>
            <input type="date" value={customRange.from} onChange={(ev) => setCustomRange((r) => ({ ...r, from: ev.target.value }))}
              style={{ border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: '5px 9px', fontSize: 12, color: '#E4E6F0', colorScheme: 'dark' }} />
            <span style={{ color: '#5C6178', fontSize: 12 }}>to</span>
            <input type="date" value={customRange.to} onChange={(ev) => setCustomRange((r) => ({ ...r, to: ev.target.value }))}
              style={{ border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: '5px 9px', fontSize: 12, color: '#E4E6F0', colorScheme: 'dark' }} />
          </>
        )}
        {since && (
          <span style={{ fontSize: 11, color: '#6E7488' }}>
            Signals with no per-event date on file (tech calls, exam results, skills pace, polls) can't be scoped to a window — shown as "no dated records" and excluded from this score.
          </span>
        )}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          value={search}
          onChange={(ev) => setSearch(ev.target.value)}
          placeholder="Search by name or employee ID…"
          style={{ flex: 1, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }}
        />
        <NjOnlyToggle value={njOnly} onChange={setNjOnly} />
        <IncludeInactiveToggle value={includeInactive} onChange={setIncludeInactive} />
      </div>
      <MissingFilterChips defs={missingDefs} active={missing} onToggle={toggleMissing} />
      <div>
        <div className="disp" style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>Bands</div>
        <div style={{ fontSize: 12.5, color: '#8A90A8', marginBottom: 14 }}>Every signal carries a credit weight — minor ±0.5, average ±1, major ±2. The running total places the NJ in one of four bands.</div>
        <div style={{ fontSize: 12.5, color: '#8A90A8', marginBottom: 8 }}>Sales and Trainers use the <b style={{ color: '#E4E6F0' }}>prediction Worry Index</b> — the same score and level the weekly prediction reports use, refreshed every Monday. PT, FM and Recruitment keep the signal score below.</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 12, marginBottom: 12 }}>
          {[['High concern', '#F43F5E', 'Sales −9 or below · Trainer −9 or below'], ['Watch', '#F59E0B', 'Sales −6 to −9 · Trainer −4 to −9'], ['OK', '#14B8A6', 'Above the Watch line']].map(([label, color, range]) => (
            <div key={label} style={{ border: `1px solid ${color}4D`, background: `${color}12`, borderRadius: 14, padding: 18 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <div className="disp" style={{ fontSize: 17, fontWeight: 600, color }}>{label}</div>
                <div className="disp" style={{ fontSize: 20, fontWeight: 600, color }}>{bandCounts[label] || 0}</div>
              </div>
              <div className="mono" style={{ fontSize: 12, color: '#8A90A8', marginTop: 4 }}>{range}</div>
            </div>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4,1fr)', gap: 12 }}>
          {WORRY_BANDS.map((b) => (
            <div key={b.label} style={{ border: `1px solid ${b.color}4D`, background: `${b.color}12`, borderRadius: 14, padding: 18 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <div className="disp" style={{ fontSize: 17, fontWeight: 600, color: b.color }}>{b.label}</div>
                <div className="disp" style={{ fontSize: 20, fontWeight: 600, color: b.color }}>{bandCounts[b.label] || 0}</div>
              </div>
              <div className="mono" style={{ fontSize: 12, color: '#8A90A8', marginTop: 4 }}>{b.range}</div>
              <div style={{ fontSize: 12.5, color: '#8A90A8', marginTop: 8, lineHeight: 1.5 }}>{b.desc}</div>
            </div>
          ))}
        </div>
      </div>

      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ padding: '16px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
          <div className="disp" style={{ fontSize: 15, fontWeight: 600 }}>Every NJ, ranked worst to best</div>
          <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 2 }}>{windowLabel} · click a row for the full signal breakdown</div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1.5fr .9fr .7fr .8fr 2fr', padding: '10px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 10, letterSpacing: '.1em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
          <span>Employee</span><span>Team</span><span style={{ textAlign: 'right' }}>Score</span><span>Band</span><span>Trend</span>
        </div>
        {ranked.map((e) => {
          return (
          <div key={e.id} className="hoverrow" onClick={() => setModal(e)} style={{ display: 'grid', gridTemplateColumns: '1.5fr .9fr .7fr .8fr 2fr', padding: '13px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', cursor: 'pointer', fontSize: 13, ...e.rowStyle }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>{e.name}</span>
              <span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>{e.id}</span>
              <ResignedBadge e={e} />
              <F2fBadge e={e} active={missing} />
              {e.activePipRange && <span style={{ fontSize: 10.5, color: '#F59E0B' }}>{e.activePipRange}</span>}
            </div>
            <span style={{ color: '#A8AEC4', fontSize: 12.5 }}>{e.team}</span>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontWeight: 600, color: e.bandColor }}>{e.scoreStr}</span>
            <span style={{ justifySelf: 'start', fontSize: 11, padding: '4px 9px', borderRadius: 999, background: `${e.bandColor}1F`, color: e.bandColor, border: `1px solid ${e.bandColor}55` }}>{e.bandLabel}</span>
            <span style={{ fontSize: 12, color: '#8A90A8' }}>{e.trendNote}</span>
          </div>
          );
        })}
        {!ranked.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No NJ matches this filter.</div>}
      </div>

      {weightsBlock}
      {showWeights && (
        <div onClick={() => setShowWeights(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 30, zIndex: 60 }}>
          <div onClick={(ev) => ev.stopPropagation()} style={{ width: '100%', maxWidth: 1180, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
            <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>Worry Index weights</div>
                <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{filter ? `Signals that apply to ${filter}` : 'All signals'} · {windowLabel}</div>
              </div>
              <div onClick={() => setShowWeights(false)} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
            </div>
            <div style={{ padding: 22 }}>{weightsBlock}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function fmtIst(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' IST';
}
// Time only, no date — used inside a day-grouped list where the date's
// already in the group header (see EmployeeMeetingsModal).
function fmtIstTime(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit' }) + ' IST';
}
function fmtDuration(seconds) {
  if (seconds == null) return '—';
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
}
function fmtDelay(seconds) {
  if (seconds == null) return '—';
  if (seconds <= 0) return `${fmtDuration(-seconds)} early`;
  return `${fmtDuration(seconds)} late`;
}
const TIMING_COLORS = {
  'On Time': '#5EEAD4',
  Late: '#F59E0B',
  'Did Not Join': '#F87171',
  'No Data': '#6E7488',
};

// Graph API Calls — Sales' Teams meetings pulled from each rep's Outlook
// calendar (join timing) plus, once a callRecords webhook notification has
// matched a meeting, whether audio/video quality was flagged. Timing/A-V
// quality themselves are still purely informational (see the "not tracked"
// badges still on those two signals in Worry Index) — but whether a meeting
// had an external (client) participant feeds the "External meetings < 1 per
// week" Worry Index signal, via employees.external_meetings_count.
// Graph API Calls hosts two views: the Teams meetings tracker and the
// unreplied-email review. Emails are never bulk-loaded into the dashboard —
// the second view only carries per-person counts, and the messages themselves
// are fetched live for one person at a time.
function GraphCalls({ meetings, employees, filter, setFilter }) {
  const [view, setView] = useState('meetings');
  const tabs = [{ key: 'meetings', label: 'Meetings' }, { key: 'emails', label: 'Unreplied Emails' }];
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ display: 'flex', gap: 8 }}>
        {tabs.map((t) => (
          <div key={t.key} onClick={() => setView(t.key)}
            style={{ cursor: 'pointer', borderRadius: 10, padding: '9px 16px', fontSize: 13.5, fontWeight: 600, border: `1px solid ${view === t.key ? 'rgba(99,102,241,0.6)' : 'rgba(255,255,255,0.1)'}`, background: view === t.key ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)', color: view === t.key ? '#A5A7FA' : '#A8AEC4' }}>
            {t.label}
          </div>
        ))}
      </div>
      {view === 'meetings'
        ? <GraphMeetingsPanel meetings={meetings} employees={employees} filter={filter} setFilter={setFilter} />
        : <UnrepliedEmailsPanel employees={employees} />}
    </div>
  );
}

function fmtAge(iso) {
  const hrs = (Date.now() - new Date(iso).getTime()) / 36e5;
  return hrs < 48 ? `${Math.round(hrs)}h` : `${Math.floor(hrs / 24)}d`;
}

function UnrepliedEmailsPanel({ employees }) {
  const [search, setSearch] = useState('');
  const [scope, setScope] = useState('All');
  const [detail, setDetail] = useState(null);

  const scopes = ['All', 'Sales', 'Trainer', 'PT Team', 'FM Team', 'Recruitment Team', 'ATM'];
  const inScope = (e) => scope === 'All' || (scope === 'ATM' ? e.team === 'Trainer' && (e.designation || '').trim() === 'Assistant Technical Manager' : e.team === scope);
  const q = search.trim().toLowerCase();
  const rows = (employees || [])
    .filter((e) => e.active && e.unrepliedEmailCount != null && inScope(e) && (!q || e.name.toLowerCase().includes(q)))
    // A count only means something once the list behind it is saved — until
    // then "Load emails" can show a different number, so the row says to check.
    .sort((a, b) => (b.unrepliedListSaved ? b.unrepliedEmailCount : -1) - (a.unrepliedListSaved ? a.unrepliedEmailCount : -1) || a.name.localeCompare(b.name));
  const confirmed = rows.filter((e) => e.unrepliedListSaved);
  const total = confirmed.reduce((sum, e) => sum + e.unrepliedEmailCount, 0);
  const withAny = confirmed.filter((e) => e.unrepliedEmailCount > 0).length;
  const pending = rows.length - confirmed.length;
  const lastSynced = (employees || []).map((e) => e.unrepliedSyncedAt).filter(Boolean).sort().pop();
  const gridCols = '1.6fr .9fr .9fr 1fr 1.2fr';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ border: '1px solid rgba(99,102,241,0.25)', background: 'rgba(99,102,241,0.06)', borderRadius: 12, padding: '12px 16px', fontSize: 12.5, color: '#A8AEC4', lineHeight: 1.5 }}>
        Counts come from each employee's Outlook via Microsoft Graph. A request counts as unanswered only when it was addressed to them directly (on the To line, not Cc — including mail from a group or shared mailbox when it specifically asks them to act or confirm), it needs their response or action, more than 7 calendar days have passed since it reached them (a reminder or follow-up never restarts the 7 days), and no meaningful response is found in the whole conversation or in what they sent. Each candidate thread is read in full, received and sent mail together, by AI. Advertising, newsletters, system mail, announcements, FYI mail and mail that was already answered are not counted. If who is responsible, or whether they already responded, cannot be confirmed (cold outreach, polls and portal actions answered outside email, unclear assignment) the thread is marked Needs review and is NOT counted. Each employee's list (subject, sender, date and a one-line reason — no email body) is saved at sync time and shown when you click "Load emails"; "Refresh live" re-reads the mailbox. Employees marked "check mailbox" have no saved list yet.
        {lastSynced ? ` Counts last refreshed ${fmtIst(lastSynced)}.` : ''}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
        {[{ label: 'Unanswered > 7 days', value: total, color: '#F59E0B' }, { label: 'Employees with unanswered mail', value: withAny, color: '#A5A7FA' }, { label: pending ? `Employees confirmed (${pending} still to check)` : 'Employees covered', value: confirmed.length, color: '#5EEAD4' }].map((c) => (
          <div key={c.label} style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.025)', borderRadius: 12, padding: '13px 14px' }}>
            <div className="disp" style={{ fontSize: 24, fontWeight: 600, color: c.color, letterSpacing: '-0.02em' }}>{c.value}</div>
            <div style={{ fontSize: 11, color: '#A8AEC4', marginTop: 3 }}>{c.label}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {scopes.map((t) => (
          <div key={t} onClick={() => setScope(t)}
            style={{ cursor: 'pointer', borderRadius: 10, padding: '8px 14px', fontSize: 13, border: `1px solid ${scope === t ? 'rgba(99,102,241,0.6)' : 'rgba(255,255,255,0.1)'}`, background: scope === t ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)', color: scope === t ? '#A5A7FA' : '#A8AEC4' }}>
            {t === 'ATM' ? 'Assistant Technical Managers' : t}
          </div>
        ))}
        <input value={search} onChange={(ev) => setSearch(ev.target.value)} placeholder="Search by employee name…"
          style={{ flex: 1, minWidth: 200, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '9px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }} />
      </div>

      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <span>Employee</span><span>Team</span><span style={{ textAlign: 'right' }}>Unanswered</span><span style={{ textAlign: 'right' }}>Of threads</span><span style={{ textAlign: 'right' }}>Emails</span>
        </div>
        {rows.map((e) => (
          <div key={e.id} className="hoverrow" style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '13px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
            <span style={{ fontWeight: 600 }}>{e.name}</span>
            <span style={{ fontSize: 12, color: '#6E7488' }}>{e.team}</span>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 13, color: !e.unrepliedListSaved ? '#6E7488' : e.unrepliedEmailCount > 0 ? '#F59E0B' : '#6E7488' }}>{e.unrepliedListSaved ? e.unrepliedEmailCount : '—'}</span>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: '#8A90A8' }}>{e.unrepliedListSaved ? (e.unrepliedEmailTotal ?? '—') : 'check mailbox'}</span>
            <span onClick={() => setDetail(e)} style={{ textAlign: 'right', fontSize: 12.5, color: '#A5A7FA', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>Load emails</span>
          </div>
        ))}
        {!rows.length && <div style={{ padding: 18, fontSize: 12.5, color: '#6E7488' }}>No unreplied-email counts yet — run the unrepliedemails sync feed (scripts/sync-unreplied-emails.mjs).</div>}
      </div>

      {detail && <UnrepliedEmailsModal emp={detail} onClose={() => setDetail(null)} />}
    </div>
  );
}

// Fetches one employee's unreplied threads live from Outlook when opened.
// Subject/sender show in the list; clicking a row reveals the preview and
// recipients.
function UnrepliedEmailsModal({ emp, onClose }) {
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [open, setOpen] = useState(null);
  const [liveNonce, setLiveNonce] = useState(0); // >0 = re-read the mailbox from Outlook now

  useEffect(() => {
    let cancelled = false;
    setState({ loading: true, error: null, data: null });
    fetch(`/api/outlook/unreplied?employeeId=${encodeURIComponent(emp.id)}${liveNonce ? '&live=1' : ''}`)
      .then(async (r) => {
        const text = await r.text();
        try { return JSON.parse(text); } catch { return { ok: false, error: r.status === 504 || /timeout|error occurred/i.test(text) ? 'Outlook took too long to respond for this mailbox — try again in a moment.' : `Unexpected response (${r.status}).` }; }
      })
      .then((j) => { if (!cancelled) setState(j.ok ? { loading: false, error: null, data: j } : { loading: false, error: j.error || 'Failed to load', data: null }); })
      .catch((err) => { if (!cancelled) setState({ loading: false, error: err.message, data: null }); });
    return () => { cancelled = true; };
  }, [emp.id, liveNonce]);

  const list = state.data?.unreplied || [];
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 820, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — unreplied emails</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>
              {state.loading ? (liveNonce ? 'Reading the mailbox from Outlook — can take a minute…' : 'Loading…') : state.error ? 'Could not load' : `${list.length} unanswered request${list.length === 1 ? '' : 's'} (waiting more than ${Math.round(state.data.graceHours / 24)} days, looked back ${state.data.lookbackDays} days)${(state.data.needsReview || []).length ? ` · ${state.data.needsReview.length} to review, not counted` : ''} ·${state.data.source === 'live' ? 'read live just now' : `as of ${fmtIst(state.data.syncedAt)}`}`}
            </div>
          </div>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flex: 'none' }}>
            {!state.loading && <span onClick={() => setLiveNonce((n) => n + 1)} title="Re-read this mailbox from Outlook now (slow on large inboxes)" style={{ fontSize: 12, color: '#A5A7FA', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>Refresh live</span>}
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
          </div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          {state.error && <div style={{ fontSize: 12.5, color: '#F87171', paddingTop: 12 }}>{state.error}</div>}
          {list.map((m) => (
            <div key={m.id} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
              <div className="hoverrow" onClick={() => setOpen(open === m.id ? null : m.id)} style={{ display: 'grid', gridTemplateColumns: '1.8fr 1.2fr .7fr .6fr', gap: 10, padding: '11px 0', alignItems: 'center', fontSize: 12.5, cursor: 'pointer' }}>
                <span style={{ color: '#C7CBDA', fontWeight: m.isRead ? 400 : 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.subject}</span>
                <span className="mono" style={{ fontSize: 11, color: '#8A90A8', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.fromName || m.fromAddress}</span>
                <span className="mono" style={{ fontSize: 11, color: '#8A90A8' }}>{fmtIst(m.receivedDateTime)}</span>
                <span className="mono" style={{ fontSize: 11, color: '#F59E0B', textAlign: 'right' }}>{fmtAge(m.receivedDateTime)} waiting</span>
              </div>
              {open === m.id && (
                <div style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 10, padding: 14, margin: '0 0 12px', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12 }}>
                  <div><span style={{ color: '#8A90A8' }}>From </span><span style={{ color: '#C7CBDA' }}>{m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress}</span></div>
                  <div><span style={{ color: '#8A90A8' }}>To </span><span style={{ color: '#C7CBDA' }}>{m.to.join(', ') || '—'}</span></div>
                  {m.cc.length > 0 && <div><span style={{ color: '#8A90A8' }}>Cc </span><span style={{ color: '#C7CBDA' }}>{m.cc.join(', ')}</span></div>}
                  <div><span style={{ color: '#8A90A8' }}>Status </span><span style={{ color: '#C7CBDA' }}>{m.isRead ? 'Read, not replied' : 'Unread'}</span></div>
                  <div style={{ color: '#A8AEC4', lineHeight: 1.5, marginTop: 4 }}>{m.preview || '(no preview)'}</div>
                  {m.categoryReason && <div style={{ fontSize: 11.5, color: '#6E7488' }}>Why: {m.categoryReason}</div>}
                  {m.webLink && <a href={m.webLink} target="_blank" rel="noreferrer" style={{ color: '#A5A7FA', marginTop: 4 }}>Open in Outlook ↗</a>}
                </div>
              )}
            </div>
          ))}
          {!state.loading && !state.error && !list.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>Nothing awaiting a reply.</div>}
          {(state.data?.notNeeded || []).length > 0 && (
            <div style={{ marginTop: 18 }}>
              <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 6 }}>
                Read and set aside — answered or no reply needed ({state.data.notNeeded.length})
              </div>
              {state.data.notNeeded.map((m) => (
                <div key={m.id} style={{ display: 'grid', gridTemplateColumns: '1.8fr .9fr 1.5fr', gap: 10, padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12, opacity: 0.8 }}>
                  <span style={{ color: '#A8AEC4', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={m.subject}>{m.subject}</span>
                  <span style={{ fontSize: 10.5, color: '#8A90A8', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 6, padding: '2px 7px', justifySelf: 'start' }}>{{ answered: 'Answered / resolved', not_actionable: 'No action needed', acknowledgement: 'Acknowledgement', report_fyi: 'Report / FYI', information: 'Information only' }[m.category] || m.category}</span>
                  <span style={{ color: '#6E7488', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={m.categoryReason}>{m.categoryReason}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function GraphMeetingsPanel({ meetings: allMeetings, employees, filter, setFilter }) {
  const [search, setSearch] = useState('');
  // Sales and Assistant Technical Managers (team 'Trainer') are kept apart —
  // the default view is Sales only, so ATMs never inflate the Sales numbers.
  const [scope, setScope] = useState('Sales');
  // Date range (IST calendar days, inclusive). Default "All" = everything
  // synced so far; the sync pulls the last 7 days per run, so history builds up.
  const [rangeFrom, setRangeFrom] = useState('');
  const [rangeTo, setRangeTo] = useState('');
  const inRange = (m) => {
    const day = istDayKey(m.scheduledStart);
    return (!rangeFrom || day >= rangeFrom) && (!rangeTo || day <= rangeTo);
  };
  const ranged = allMeetings.filter(inRange);
  // ATMs: every meeting is kept; split into External (an outside attendee/organizer) and Internal (company-only invite).
  const [kind, setKind] = useState('all');
  // An outside address on the invite is not enough. Classroom / course-day / webinar invites carry the learners'
  // addresses and run for hours — that is training, so it counts as Internal. A real external ATM meeting is a short
  // client call (like a tech call) of about 30 min, 1 hour or 1.5 hours, and its title cannot be relied on.
  const isExt = atmIsExternal;
  const kindOf = (m) => (isExt(m) ? 'external' : 'internal');
  const atmRanged = ranged.filter((m) => m.team === 'Trainer');
  const kindCounts = { all: atmRanged.length, external: atmRanged.filter(isExt).length, internal: atmRanged.filter((m) => !isExt(m)).length };
  const meetings = ranged.filter((m) => (scope === 'ATM' ? m.team === 'Trainer' && (kind === 'all' || kindOf(m) === kind) : m.team === 'Sales'));
  // Of the External ones: did the ATM actually join, and was the camera on?
  const extList = atmRanged.filter(isExt);
  // A camera record means the ATM was on the call even where Teams attendance could not be read (timing 'No Data').
  const extJoined = extList.filter((m) => m.joinedAt || m.timingStatus === 'On Time' || m.timingStatus === 'Late' || m.cameraOn != null);
  const extStats = { total: extList.length, joined: extJoined.length, didNotJoin: extList.filter((m) => m.timingStatus === 'Did Not Join').length, notCheckable: extList.filter((m) => m.timingStatus === 'No Data' && m.cameraOn == null).length, camOn: extJoined.filter((m) => m.cameraOn === true).length, camOff: extJoined.filter((m) => m.cameraOn === false).length, camUnknown: extJoined.filter((m) => m.cameraOn == null).length };
  const scopeCounts = { Sales: ranged.filter((m) => m.team === 'Sales').length, ATM: atmRanged.length };
  const allDays = allMeetings.map((m) => istDayKey(m.scheduledStart)).sort();
  const dataFrom = allDays[0], dataTo = allDays[allDays.length - 1];
  const presetDays = (n) => {
    const to = istDayKey(new Date().toISOString());
    const from = istDayKey(new Date(Date.now() - (n - 1) * 864e5).toISOString());
    setRangeFrom(from); setRangeTo(to);
  };
  const [empDetail, setEmpDetail] = useState(null);
  const [meetingDetail, setMeetingDetail] = useState(null);
  const [rosterDetail, setRosterDetail] = useState(null);

  const rosterByEmployee = new Map((employees || []).map((e) => [e.id, e]));

  const total = meetings.length;
  const onTime = meetings.filter((m) => m.timingStatus === 'On Time').length;
  const late = meetings.filter((m) => m.timingStatus === 'Late').length;
  const didNotJoin = meetings.filter((m) => m.timingStatus === 'Did Not Join').length;
  const avIssues = meetings.filter((m) => m.avIssue === true).length;
  const recorded = meetings.filter((m) => m.recordingCount > 0).length;
  const notRecorded = meetings.filter((m) => m.recordingCount === 0).length;

  const cards = [
    { label: 'Meetings Tracked', count: total, color: '#A5A7FA', filterVal: null },
    { label: 'On Time', count: onTime, color: '#5EEAD4', filterVal: 'OnTime' },
    { label: 'Late', count: late, color: '#F59E0B', filterVal: 'Late' },
    { label: 'Did Not Join', count: didNotJoin, color: '#F87171', filterVal: 'DidNotJoin' },
    { label: 'A/V Issues', count: avIssues, color: '#F87171', filterVal: 'AvIssue' },
    { label: 'Recorded', count: recorded, color: '#5EEAD4', filterVal: 'Recorded' },
    { label: 'Not Recorded', count: notRecorded, color: '#F59E0B', filterVal: 'NotRecorded' },
  ].map((c) => ({ ...c, active: filter === c.filterVal || (!filter && c.filterVal === null) }));

  const matchesFilter = (m) => {
    if (filter === 'OnTime') return m.timingStatus === 'On Time';
    if (filter === 'Late') return m.timingStatus === 'Late';
    if (filter === 'DidNotJoin') return m.timingStatus === 'Did Not Join';
    if (filter === 'AvIssue') return m.avIssue === true;
    if (filter === 'Recorded') return m.recordingCount > 0;
    if (filter === 'NotRecorded') return m.recordingCount === 0;
    return true;
  };

  // One row per employee — meeting-level detail (start time, joined time,
  // timing, quality) lives behind "Click to see meeting details" so this
  // list stays scannable even for reps with dozens of tracked meetings.
  const byEmployee = new Map();
  for (const m of meetings) {
    if (!byEmployee.has(m.employeeId)) byEmployee.set(m.employeeId, { employeeId: m.employeeId, employeeName: m.employeeName, team: m.team, meetings: [] });
    byEmployee.get(m.employeeId).meetings.push(m);
  }
  const q = search.trim().toLowerCase();
  const employeeRows = [...byEmployee.values()]
    .filter((e) => !q || e.employeeName.toLowerCase().includes(q))
    .filter((e) => !filter || e.meetings.some(matchesFilter))
    .map((e) => ({
      ...e,
      total: e.meetings.length,
      onTime: e.meetings.filter((m) => m.timingStatus === 'On Time').length,
      late: e.meetings.filter((m) => m.timingStatus === 'Late').length,
      didNotJoin: e.meetings.filter((m) => m.timingStatus === 'Did Not Join').length,
      avIssues: e.meetings.filter((m) => m.avIssue === true).length,
      recorded: e.meetings.filter((m) => m.recordingCount > 0).length,
      checkable: e.meetings.filter((m) => m.recordingCount != null).length,
      rosterCount: rosterByEmployee.get(e.employeeId)?.rosterCount ?? null,
      rosterDetails: rosterByEmployee.get(e.employeeId)?.rosterDetails ?? [],
    }))
    .sort((a, b) => a.employeeName.localeCompare(b.employeeName));

  const gridCols = '1.4fr .8fr .8fr .8fr .8fr .8fr .8fr 1fr 1.3fr';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 20 }}>
      <div style={{ border: '1px solid rgba(99,102,241,0.25)', background: 'rgba(99,102,241,0.06)', borderRadius: 12, padding: '12px 16px', fontSize: 12.5, color: '#A8AEC4', lineHeight: 1.5 }}>
        Sourced from each Sales rep's (and Assistant Technical Manager's) Outlook calendar and Teams attendance reports via Microsoft Graph — meetings organized by Gunjan Setia (recurring internal briefings) and meetings titled ILO, tech call or Course Advice are excluded, everything else stays in. Sales shows client (external) meetings only; Assistant Technical Managers show all meetings, split into External and Internal. Audio/video quality only appears once a callRecords webhook notification arrives for that meeting — "No Data" there just means none has landed yet, not a clean call. Roster is a separate feed (Koenig's Get CSM Roster) — click it to see that rep's on-file shift history. A meeting with any non-@koenig-solutions.com attendee or organizer counts as a client meeting (shown in each meeting's detail) and feeds the "External meetings &lt; 1 per week" Worry Index signal — timing/A-V quality here don't feed the score yet.
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7,1fr)', gap: 10 }}>
        {cards.map((c) => (
          <div key={c.label} onClick={() => setFilter(c.active && c.filterVal !== null ? null : c.filterVal)}
            style={{ cursor: 'pointer', border: `1px solid ${c.active ? c.color : 'rgba(255,255,255,0.09)'}`, background: c.active ? 'rgba(255,255,255,0.07)' : 'rgba(255,255,255,0.025)', borderRadius: 12, padding: '13px 14px' }}>
            <div className="disp" style={{ fontSize: 24, fontWeight: 600, color: c.color, letterSpacing: '-0.02em' }}>{c.count}</div>
            <div style={{ fontSize: 11, color: '#A8AEC4', marginTop: 3, lineHeight: 1.3 }}>{c.label}</div>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        {[{ key: 'Sales', label: 'Sales' }, { key: 'ATM', label: 'Assistant Technical Managers' }].map((t) => (
          <div key={t.key} onClick={() => setScope(t.key)}
            style={{ cursor: 'pointer', borderRadius: 10, padding: '8px 14px', fontSize: 13, border: `1px solid ${scope === t.key ? 'rgba(99,102,241,0.6)' : 'rgba(255,255,255,0.1)'}`, background: scope === t.key ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)', color: scope === t.key ? '#A5A7FA' : '#A8AEC4' }}>
            {t.label} <span style={{ opacity: 0.7, fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 11.5 }}>({scopeCounts[t.key]})</span>
          </div>
        ))}
      </div>

      {scope === 'ATM' && (
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 12, color: '#8A90A8' }}>Meeting type</span>
          {[{ key: 'all', label: 'All meetings' }, { key: 'external', label: 'External' }, { key: 'internal', label: 'Internal' }].map((t) => (
            <div key={t.key} onClick={() => setKind(t.key)}
              style={{ cursor: 'pointer', borderRadius: 10, padding: '7px 12px', fontSize: 12.5, border: `1px solid ${kind === t.key ? 'rgba(99,102,241,0.6)' : 'rgba(255,255,255,0.1)'}`, background: kind === t.key ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)', color: kind === t.key ? '#A5A7FA' : '#A8AEC4' }}>
              {t.label} <span style={{ opacity: 0.7, fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 11.5 }}>({kindCounts[t.key]})</span>
            </div>
          ))}
        </div>
      )}
      {scope === 'ATM' && extStats.total > 0 && (
        <div style={{ fontSize: 12, color: '#8A90A8', lineHeight: 1.6 }}>
          External (client) invites: <b style={{ color: '#C7CBDA' }}>{extStats.total}</b> · ATM joined <b style={{ color: '#5EEAD4' }}>{extStats.joined}</b> · did not join <b style={{ color: extStats.didNotJoin ? '#F87171' : '#C7CBDA' }}>{extStats.didNotJoin}</b> · attendance not checkable <b style={{ color: '#C7CBDA' }}>{extStats.notCheckable}</b>
          {' '}— of those joined, camera on <b style={{ color: '#5EEAD4' }}>{extStats.camOn}</b>, off <b style={{ color: extStats.camOff ? '#F59E0B' : '#C7CBDA' }}>{extStats.camOff}</b>, unknown <b style={{ color: '#C7CBDA' }}>{extStats.camUnknown}</b>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, color: '#8A90A8' }}>Date range</span>
        {[{ label: 'All', fn: () => { setRangeFrom(''); setRangeTo(''); }, active: !rangeFrom && !rangeTo }, { label: 'Last 7 days', fn: () => presetDays(7) }, { label: 'Last 14 days', fn: () => presetDays(14) }, { label: 'Last 30 days', fn: () => presetDays(30) }].map((p) => (
          <div key={p.label} onClick={p.fn} style={{ cursor: 'pointer', borderRadius: 10, padding: '7px 12px', fontSize: 12.5, border: `1px solid ${p.active ? 'rgba(99,102,241,0.6)' : 'rgba(255,255,255,0.1)'}`, background: p.active ? 'rgba(99,102,241,0.15)' : 'rgba(255,255,255,0.03)', color: p.active ? '#A5A7FA' : '#A8AEC4' }}>{p.label}</div>
        ))}
        <input type="date" value={rangeFrom} min={dataFrom} max={rangeTo || dataTo} onChange={(ev) => setRangeFrom(ev.target.value)} style={{ border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '6px 10px', fontSize: 12.5, color: '#E4E6F0', colorScheme: 'dark' }} />
        <span style={{ fontSize: 12, color: '#6E7488' }}>to</span>
        <input type="date" value={rangeTo} min={rangeFrom || dataFrom} max={dataTo} onChange={(ev) => setRangeTo(ev.target.value)} style={{ border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '6px 10px', fontSize: 12.5, color: '#E4E6F0', colorScheme: 'dark' }} />
        <span style={{ fontSize: 11.5, color: '#6E7488' }}>
          {rangeFrom || rangeTo ? `Showing ${rangeFrom || dataFrom} → ${rangeTo || dataTo}` : `All synced meetings: ${dataFrom || '—'} → ${dataTo || '—'}`} (IST days)
        </span>
      </div>

      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          value={search}
          onChange={(ev) => setSearch(ev.target.value)}
          placeholder="Search by employee name…"
          style={{ flex: 1, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }}
        />
        <div onClick={() => setFilter(null)} style={{ border: '1px solid rgba(99,102,241,0.4)', background: 'rgba(99,102,241,0.1)', color: '#A5A7FA', borderRadius: 10, padding: '10px 14px', fontSize: 13, cursor: 'pointer', flex: 'none' }}>
          {filter ? `Filter: ${cards.find((c) => c.filterVal === filter)?.label} ×` : 'No filter applied'}
        </div>
      </div>

      <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '11px 18px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.06)' }}>
          <span>Employee</span><span style={{ textAlign: 'right' }}>Meetings</span><span style={{ textAlign: 'right' }}>On Time</span><span style={{ textAlign: 'right' }}>Late</span><span style={{ textAlign: 'right' }}>Did Not Join</span><span style={{ textAlign: 'right' }}>A/V Issues</span><span style={{ textAlign: 'right' }}>Recorded</span><span style={{ textAlign: 'right' }}>Roster</span><span style={{ textAlign: 'right' }}>Details</span>
        </div>
        {employeeRows.map((e) => (
          <div key={e.employeeId} className="hoverrow" style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '13px 18px', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 13 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <span style={{ fontWeight: 600 }}>{e.employeeName}</span>
              <span style={{ fontSize: 11, color: '#6E7488' }}>{e.team}</span>
            </div>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: '#C7CBDA' }}>{e.total}</span>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: '#5EEAD4' }}>{e.onTime}</span>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: e.late > 0 ? '#F59E0B' : '#6E7488' }}>{e.late}</span>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: e.didNotJoin > 0 ? '#F87171' : '#6E7488' }}>{e.didNotJoin}</span>
            <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: e.avIssues > 0 ? '#F87171' : '#6E7488' }}>{e.avIssues}</span>
            <span title="Meetings with a Teams recording / meetings whose recording status could be checked (Graph can look up the organizer)" style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: e.recorded > 0 ? '#5EEAD4' : '#6E7488' }}>{e.checkable ? `${e.recorded}/${e.checkable}` : '—'}</span>
            {e.rosterCount ? (
              <span onClick={() => setRosterDetail(e)} style={{ textAlign: 'right', fontSize: 12.5, color: '#A5A7FA', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>{e.rosterCount} shift{e.rosterCount === 1 ? '' : 's'}</span>
            ) : (
              <span style={{ textAlign: 'right', fontSize: 12, color: '#6E7488' }}>No data</span>
            )}
            <span onClick={() => setEmpDetail(e)} style={{ textAlign: 'right', fontSize: 12.5, color: '#A5A7FA', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>Click to see meeting details</span>
          </div>
        ))}
        {!employeeRows.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>{total === 0 ? 'No Teams meetings synced yet — run the graphmeetings sync feed.' : 'No employees match this filter.'}</div>}
      </div>

      {empDetail && <EmployeeMeetingsModal emp={empDetail} onClose={() => setEmpDetail(null)} onSelectMeeting={setMeetingDetail} />}
      {meetingDetail && <GraphMeetingModal meeting={meetingDetail} onClose={() => setMeetingDetail(null)} />}
      {rosterDetail && <EmployeeRosterModal emp={rosterDetail} onClose={() => setRosterDetail(null)} />}
    </div>
  );
}

// DD-MMM-YYYY, e.g. 19-Aug-2026.
function fmtRosterDate(dateStr) {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return dateStr;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' }).replace(/ /g, '-');
}

// Koenig sends times as "HH:mm:ss" — parsed manually (not via Date) since
// a bare time string has no reliable cross-browser Date parse.
function fmtRosterTime(timeStr) {
  if (!timeStr) return '—';
  const [h, m] = timeStr.split(':');
  const hour = parseInt(h, 10);
  if (Number.isNaN(hour)) return timeStr;
  const period = hour >= 12 ? 'PM' : 'AM';
  const displayHour = hour % 12 === 0 ? 12 : hour % 12;
  return `${displayHour}:${m} ${period}`;
}

// Duty roster from the Koenig "Get CSM Roster" feed — one row per shift day
// on file, newest first (see lib/syncRunners.js's syncCsmRoster).
function EmployeeRosterModal({ emp, onClose }) {
  const shifts = emp.rosterDetails || [];
  const gridCols = '1.1fr 1.5fr';
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.employeeName} — roster status</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{shifts.length} shift{shifts.length === 1 ? '' : 's'} on file</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '10px 0', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
            <span>Date</span><span>Timing</span>
          </div>
          {shifts.map((s, i) => {
            const dateLabel = s.startDate === s.endDate || !s.endDate
              ? fmtRosterDate(s.startDate)
              : `${fmtRosterDate(s.startDate)} → ${fmtRosterDate(s.endDate)}`;
            return (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '11px 0', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
                <span className="mono" style={{ color: '#C7CBDA' }}>{dateLabel}</span>
                <span className="mono" style={{ color: '#8A90A8' }}>{fmtRosterTime(s.startTime)} to {fmtRosterTime(s.endTime)}</span>
              </div>
            );
          })}
          {!shifts.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No roster data on file.</div>}
        </div>
      </div>
    </div>
  );
}

// IST calendar day (Asia/Kolkata, matching fmtIst/fmtIstTime elsewhere on
// this screen) so a meeting's group always matches the date its own row
// would show — en-CA gives YYYY-MM-DD, which also sorts correctly as a
// plain string for the Map's insertion order below.
function istDayKey(iso) {
  return new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
}
function istDayLabel(iso) {
  return new Date(iso).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });
}

function EmployeeMeetingsModal({ emp, onClose, onSelectMeeting }) {
  const meetings = [...emp.meetings].sort((a, b) => new Date(b.scheduledStart) - new Date(a.scheduledStart));
  const showCam = meetings.some((m) => m.team === 'Trainer');
  const gridCols = showCam ? '1.8fr .9fr .9fr .9fr .8fr .8fr .8fr .8fr' : '1.8fr .9fr .9fr .9fr .8fr .9fr .9fr';

  const days = new Map();
  for (const m of meetings) {
    const key = istDayKey(m.scheduledStart);
    if (!days.has(key)) days.set(key, []);
    days.get(key).push(m);
  }

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 820, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.employeeName} — meeting details</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{meetings.length} Teams {meetings.length === 1 ? 'meeting' : 'meetings'} tracked, across {days.size} day{days.size === 1 ? '' : 's'}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '8px 24px 24px' }}>
          {[...days.values()].map((dayMeetings) => (
            <div key={dayMeetings[0].id}>
              <div className="mono" style={{ fontSize: 11, letterSpacing: '.05em', color: '#8A90A8', padding: '12px 0 8px' }}>
                {istDayLabel(dayMeetings[0].scheduledStart)} <span style={{ color: '#5C6178' }}>· {dayMeetings.length} meeting{dayMeetings.length === 1 ? '' : 's'}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '0 0 6px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
                <span>Meeting</span><span>Time</span><span>Joined</span><span>Timing</span><span style={{ textAlign: 'right' }}>Duration</span>{showCam && <span style={{ textAlign: 'right' }}>Camera</span>}<span style={{ textAlign: 'right' }}>A/V Quality</span><span style={{ textAlign: 'right' }}>Recording</span>
              </div>
              {dayMeetings.map((m) => (
                <div key={m.id} className="hoverrow" onClick={() => onSelectMeeting(m)} style={{ display: 'grid', gridTemplateColumns: gridCols, gap: 10, padding: '11px 0', alignItems: 'center', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5, cursor: 'pointer' }}>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2, overflow: 'hidden' }}>
                    <span style={{ color: '#C7CBDA', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.subject}</span>
                    {m.clientEmails?.length > 0 && (
                      <span className="mono" style={{ fontSize: 10.5, color: m.team === 'Trainer' && !atmIsExternal(m) ? '#8A90A8' : '#A5A7FA', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{m.team === 'Trainer' && !atmIsExternal(m) ? 'Training — learners: ' : 'Client: '}{m.clientEmails.join(', ')}</span>
                    )}
                    {!(m.clientEmails?.length > 0) && m.team === 'Trainer' && (
                      <span className="mono" style={{ fontSize: 10.5, color: '#8A90A8' }}>Internal</span>
                    )}
                  </div>
                  <span className="mono" style={{ fontSize: 11.5, color: '#8A90A8' }}>{fmtIstTime(m.scheduledStart)}</span>
                  {m.attendanceUnavailable ? (
                    <span style={{ gridColumn: "3 / 6", fontSize: 11.5, color: "#F59E0B" }}>Not checkable — no Teams application access policy for this organizer</span>
                  ) : (<>
                  <span className="mono" style={{ fontSize: 11.5, color: '#8A90A8' }}>{fmtIstTime(m.joinedAt)}</span>
                  <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: `${TIMING_COLORS[m.timingStatus]}1F`, color: TIMING_COLORS[m.timingStatus], border: `1px solid ${TIMING_COLORS[m.timingStatus]}55` }}>{m.timingStatus}</span>
                  <span style={{ textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12, color: '#C7CBDA' }}>{fmtDuration(m.attendanceSeconds)}</span>
                  </>)}
                  {showCam && (
                    <span title={m.cameraOn == null ? (m.timingStatus === 'Did Not Join' ? 'Did not join' : 'No call record found for this meeting yet') : m.cameraOn ? 'Camera was on' : 'Camera stayed off'} style={{ textAlign: 'right', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, justifySelf: 'end', background: m.cameraOn === true ? 'rgba(20,184,166,0.14)' : m.cameraOn === false ? 'rgba(245,158,11,0.14)' : 'rgba(255,255,255,0.05)', color: m.cameraOn === true ? '#5EEAD4' : m.cameraOn === false ? '#F59E0B' : '#6E7488' }}>
                      {m.cameraOn == null ? (m.timingStatus === 'Did Not Join' ? 'Not joined' : 'No data') : m.cameraOn ? 'On' : 'Off'}
                    </span>
                  )}
                  <span style={{ textAlign: 'right', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, justifySelf: 'end', background: m.avIssue == null ? 'rgba(255,255,255,0.05)' : m.avIssue ? 'rgba(244,63,94,0.14)' : 'rgba(20,184,166,0.14)', color: m.avIssue == null ? '#6E7488' : m.avIssue ? '#F87171' : '#5EEAD4', border: `1px solid ${m.avIssue == null ? 'rgba(255,255,255,0.12)' : m.avIssue ? 'rgba(244,63,94,0.35)' : 'rgba(20,184,166,0.35)'}` }}>
                    {m.avIssue == null ? 'No Data' : m.avIssue ? 'Issue' : 'Clean'}
                  </span>
                  <span style={{ textAlign: 'right', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, justifySelf: 'end', background: m.recordingCount > 0 ? 'rgba(20,184,166,0.14)' : 'rgba(255,255,255,0.05)', color: m.recordingCount > 0 ? '#5EEAD4' : m.recordingCount === 0 ? '#F59E0B' : '#6E7488', border: `1px solid ${m.recordingCount > 0 ? 'rgba(20,184,166,0.35)' : 'rgba(255,255,255,0.12)'}` }}>
                    {m.recordingCount == null ? 'N/A' : m.recordingCount > 0 ? 'Recorded' : 'None'}
                  </span>
                </div>
              ))}
            </div>
          ))}
          {!meetings.length && <div style={{ fontSize: 12.5, color: '#6E7488', paddingTop: 12 }}>No meetings on file.</div>}
          <div style={{ fontSize: 11.5, color: '#6E7488', marginTop: 14 }}>Click a meeting for full detail, including any audio/video quality breakdown.</div>
        </div>
      </div>
    </div>
  );
}

function GraphMeetingModal({ meeting: m, onClose }) {
  const rows = [
    ['Employee', m.employeeName],
    ['Team', m.team],
    ['Organizer', m.organizerEmail || '—'],
    ...(m.clientEmails?.length ? [['Client email' + (m.clientEmails.length > 1 ? 's' : ''), m.clientEmails.join(', ')]] : []),
    ['Scheduled start', fmtIst(m.scheduledStart)],
    ['Scheduled end', fmtIst(m.scheduledEnd)],
    ['Joined at', fmtIst(m.joinedAt)],
    ['Left at', fmtIst(m.leftAt)],
    ['Delay vs. scheduled start', m.timingStatus === 'Did Not Join' ? '—' : fmtDelay(m.delaySeconds)],
    ['Attendance duration', fmtDuration(m.attendanceSeconds)],
    ['Recording', m.recordingCount == null ? 'Not checkable — no Teams application access policy for this organizer (or an outside organizer), or not checked yet' : m.recordingCount > 0 ? `Yes (${m.recordingCount})` : 'No recording made'],
    ['Call record matched', m.callRecordId || 'Not yet — no callRecords notification received for this meeting'],
  ];
  const problems = [...(m.avIssueDetails?.audioProblems || []).map((p) => ({ ...p, kind: 'Audio' })), ...(m.avIssueDetails?.videoProblems || []).map((p) => ({ ...p, kind: 'Video' }))];

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 70 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 620, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{m.subject}</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>{m.employeeName} · {m.timingStatus}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ border: '1px solid rgba(255,255,255,0.09)', background: 'rgba(255,255,255,0.02)', borderRadius: 12, padding: 16, display: 'flex', flexDirection: 'column', gap: 8 }}>
            {rows.map(([k, v]) => (
              <div key={k} style={{ display: 'flex', justifyContent: 'space-between', gap: 12, fontSize: 12.5 }}>
                <span style={{ color: '#8A90A8' }}>{k}</span>
                <span style={{ color: '#C7CBDA', textAlign: 'right' }}>{v}</span>
              </div>
            ))}
          </div>

          <div>
            <div style={{ fontSize: 12, color: '#8A90A8', marginBottom: 8 }}>Audio / video quality</div>
            {m.avIssue == null && (
              <div style={{ fontSize: 12.5, color: '#6E7488', border: '1px solid rgba(255,255,255,0.09)', borderRadius: 10, padding: 14 }}>No callRecords data matched to this meeting yet.</div>
            )}
            {m.avIssue === false && (
              <div style={{ fontSize: 12.5, color: '#5EEAD4', border: '1px solid rgba(20,184,166,0.3)', background: 'rgba(20,184,166,0.06)', borderRadius: 10, padding: 14 }}>No quality issues detected on this call.</div>
            )}
            {m.avIssue === true && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {problems.map((p, i) => (
                  <div key={i} style={{ border: '1px solid rgba(244,63,94,0.25)', background: 'rgba(244,63,94,0.05)', borderRadius: 10, padding: 12, fontSize: 12 }}>
                    <span style={{ color: '#F87171', fontWeight: 600 }}>{p.kind} issue</span>
                    <span style={{ color: '#A8AEC4' }}> — packet loss {(p.packetLoss * 100).toFixed(1)}%, jitter {p.jitterMs}ms, RTT {p.rttMs}ms</span>
                  </div>
                ))}
                {!problems.length && <div style={{ fontSize: 12.5, color: '#F87171' }}>Flagged, but no per-stream detail was recorded.</div>}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function Reports({ employees, responses, mgrResponses, week, filter, setFilter }) {
  const [mgrExpanded, setMgrExpanded] = useState(null);
  const [mgrState, setMgrState] = useState(null);
  const [section, setSection] = useState('checkin');
  const [expanded, setExpanded] = useState(null);
  const [emailPreview, setEmailPreview] = useState(false);
  const [toast, setToast] = useState(null);
  const [report15Preview, setReport15Preview] = useState(false);
  const [sending, setSending] = useState(false);
  const [sending15, setSending15] = useState(false);
  const [search, setSearch] = useState('');
  // `filter` here doubles as the Pending/Received/Overdue state tab, set by
  // DashboardClient's go() so Overview's "Weekly progress mail pending NJs"
  // card can land here pre-filtered to Pending.
  const stateFilter = filter;
  const setStateFilter = setFilter;

  const q = search.trim().toLowerCase();
  // Inactive NJs no longer receive the weekly check-in email at all (see
  // syncKoenig/weeklyReportRunner, both already active-only), so they're
  // excluded here unconditionally — no "Include inactives" toggle, unlike
  // every other screen — a Pending/Overdue row for someone who was never
  // even sent an email this week would be misleading, not just noise.
  const filteredResponses = responses
    .filter((r) => r.active !== false)
    .filter((r) => !stateFilter || r.state === stateFilter)
    .filter((r) => !q || r.name.toLowerCase().includes(q));
  const stateTabs = ['Pending', 'Received', 'Overdue'];

  const flashToast = (msg) => {
    setToast(msg);
    setTimeout(() => setToast(null), 5000);
  };

  const sendNow = async () => {
    if (sending) return;
    if (!window.confirm('Send this week\'s check-in email to every active NJ who hasn\'t received one yet? This sends real email.')) return;
    setSending(true);
    try {
      const res = await fetch('/api/weekly-report/send', { method: 'POST' });
      const json = await res.json();
      flashToast(json.ok ? json.message : `Send failed: ${json.error}`);
    } catch (err) {
      flashToast(`Send failed: ${err.message}`);
    } finally {
      setSending(false);
    }
  };

  const send15Now = async () => {
    if (sending15) return;
    if (!window.confirm('Send the 15-Day Report (Sales, Trainer, PT, FM, Recruitment) now? This sends real email.')) return;
    setSending15(true);
    try {
      const res = await fetch('/api/report15/send', { method: 'POST' });
      const json = await res.json();
      flashToast(json.ok ? json.message : `Send failed: ${json.error}`);
    } catch (err) {
      flashToast(`Send failed: ${err.message}`);
    } finally {
      setSending15(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18, position: 'relative' }}>
      {toast && (
        <div style={{ position: 'fixed', top: 24, right: 28, zIndex: 60, border: '1px solid rgba(20,184,166,0.4)', background: '#0F2320', color: '#5EEAD4', borderRadius: 10, padding: '10px 16px', fontSize: 13, boxShadow: '0 12px 30px -10px rgba(0,0,0,0.6)' }}>
          {toast}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
        <div style={{ border: '1px solid rgba(99,102,241,0.25)', background: 'linear-gradient(150deg,rgba(99,102,241,0.12),transparent)', borderRadius: 16, padding: 22 }}>
          <div className="disp" style={{ fontSize: 16, fontWeight: 600 }}>Weekly Report</div>
          <div style={{ fontSize: 13, color: '#8A90A8', marginTop: 6, lineHeight: 1.5 }}>Sends 2 progress questions to every active NJ who hasn't received one yet this week ({week}), with a link to submit answers, Cc'd to their manager. Runs automatically daily at 9AM IST, or trigger manually below.</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <span onClick={() => setEmailPreview(true)} className="hoverbtn" style={{ border: '1px solid rgba(99,102,241,0.45)', color: '#A5A7FA', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, cursor: 'pointer' }}>Preview email</span>
            <span onClick={sendNow} className="hoverbtn" style={{ border: '1px solid rgba(255,255,255,0.12)', color: '#C7CBDA', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, cursor: sending ? 'default' : 'pointer', opacity: sending ? 0.6 : 1 }}>{sending ? 'Sending…' : 'Send now'}</span>
          </div>
        </div>
        <div style={{ border: '1px solid rgba(20,184,166,0.25)', background: 'linear-gradient(150deg,rgba(20,184,166,0.1),transparent)', borderRadius: 16, padding: 22 }}>
          <div className="disp" style={{ fontSize: 16, fontWeight: 600 }}>15-Day Report</div>
          <div style={{ fontSize: 13, color: '#8A90A8', marginTop: 6, lineHeight: 1.5 }}>Live Worry Index snapshot across Sales, Trainer, PT, FM and Recruitment teams — every active NJ, full parameter breakdown, sent as one email.</div>
          <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
            <span onClick={() => setReport15Preview(true)} className="hoverbtn" style={{ border: '1px solid rgba(20,184,166,0.45)', color: '#5EEAD4', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, cursor: 'pointer' }}>Preview report</span>
            <span onClick={send15Now} className="hoverbtn" style={{ border: '1px solid rgba(255,255,255,0.12)', color: '#C7CBDA', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, cursor: sending15 ? 'default' : 'pointer', opacity: sending15 ? 0.6 : 1 }}>{sending15 ? 'Sending…' : 'Send now'}</span>
          </div>
        </div>
      </div>

      {emailPreview && <EmailPreviewModal onClose={() => setEmailPreview(false)} week={week} />}
      {report15Preview && <Report15PreviewModal onClose={() => setReport15Preview(false)} />}
      <div style={{ display: 'flex', gap: 10 }}>
        {[['checkin', 'Weekly check-in', responses.filter((r) => r.active !== false).length], ['manager', 'Manager feedback', mgrResponses.length]].map(([k, label, n]) => {
          const on = section === k;
          return (
            <div key={k} onClick={() => setSection(k)} className="disp" style={{ cursor: 'pointer', flex: 1, textAlign: 'center', border: `1px solid ${on ? 'rgba(99,102,241,0.55)' : 'rgba(255,255,255,0.1)'}`, background: on ? 'rgba(99,102,241,0.2)' : 'rgba(255,255,255,0.03)', color: on ? '#FFFFFF' : '#9BA1B8', borderRadius: 12, padding: '12px 16px', fontSize: 14, fontWeight: 600 }}>
              {label} <span className="mono" style={{ fontSize: 11, opacity: 0.7, marginLeft: 6 }}>{n}</span>
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <input
          value={search}
          onChange={(ev) => setSearch(ev.target.value)}
          placeholder="Search by name…"
          style={{ flex: 1, border: '1px solid rgba(255,255,255,0.1)', background: 'rgba(255,255,255,0.03)', borderRadius: 10, padding: '10px 14px', fontSize: 13, color: '#E4E6F0', outline: 'none' }}
        />
      </div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {stateTabs.map((s) => {
          const cur = section === 'checkin' ? stateFilter : mgrState;
          const setCur = section === 'checkin' ? setStateFilter : setMgrState;
          const on = cur === s;
          return (
            <div key={s} onClick={() => setCur(on ? null : s)} style={{ cursor: 'pointer', border: `1px solid ${on ? 'rgba(99,102,241,0.45)' : 'rgba(255,255,255,0.1)'}`, background: on ? 'rgba(99,102,241,0.2)' : 'rgba(255,255,255,0.03)', color: on ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '8px 16px', fontSize: 13 }}>
              {s}
            </div>
          );
        })}
      </div>
      {section === 'checkin' && <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ padding: '15px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <span className="disp" style={{ fontSize: 15, fontWeight: 600 }}>Weekly response tracker · {week}</span>
          <span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>click a row to read the response →</span>
        </div>
        {!responses.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No weekly report sent yet for {week}.</div>}
        {!!responses.length && !filteredResponses.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No responses match this filter.</div>}
        {filteredResponses.map((r) => {
          const canExpand = r.state === 'Received';
          const open = expanded === r.name;
          const st = r.state === 'Overdue' ? STATUS['PIP Issued'] : r.state === 'Received' ? STATUS['Confirmed'] : STATUS['In Progress'];
          return (
            <div key={r.name} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
              <div className={canExpand ? 'hoverrow' : ''} onClick={() => canExpand && setExpanded(open ? null : r.name)} style={{ display: 'grid', gridTemplateColumns: '1.3fr .8fr .8fr 1fr 1fr', padding: '13px 18px', alignItems: 'center', fontSize: 13, cursor: canExpand ? 'pointer' : 'default' }}>
                <span style={{ fontWeight: 600 }}>{r.name}</span>
                <span style={{ color: '#8A90A8', fontSize: 12 }}>sent {r.sent}</span>
                <span style={{ color: '#8A90A8', fontSize: 12 }}>{r.received}</span>
                <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{r.state}</span>
                <span style={{ textAlign: 'right', fontSize: 12, color: '#A8AEC4' }}>AI rating: <span style={{ color: st.color }}>{r.ai}{r.ai !== '—' ? '/5' : ''}</span>{canExpand && <span style={{ marginLeft: 8, color: '#6E7488' }}>{open ? '▲' : '▼'}</span>}</span>
              </div>
              {open && canExpand && (
                <div style={{ padding: '4px 18px 16px 18px', background: 'rgba(255,255,255,0.02)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div className="mono" style={{ fontSize: 10.5, color: '#6366F1', marginBottom: 3 }}>{r.q1}</div>
                    <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.5 }}>{r.a1}</div>
                  </div>
                  <div>
                    <div className="mono" style={{ fontSize: 10.5, color: '#6366F1', marginBottom: 3 }}>{r.q2}</div>
                    <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.5 }}>{r.a2}</div>
                  </div>
                  {r.q3 && (
                    <div>
                      <div className="mono" style={{ fontSize: 10.5, color: '#6366F1', marginBottom: 3 }}>{r.q3}</div>
                      <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.5 }}>{r.a3}{r.attachmentName ? ` — attached: ${r.attachmentName}` : ''}</div>
                    </div>
                  )}
                  {r.aiReason && (
                    <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 10 }}>
                      <div className="mono" style={{ fontSize: 10.5, color: '#6366F1', marginBottom: 3 }}>AI rating: {r.ai}/5</div>
                      <div style={{ fontSize: 12.5, color: '#8A90A8', lineHeight: 1.5, fontStyle: 'italic' }}>{r.aiReason}</div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>}
      {section === 'manager' && <div style={{ ...card, overflow: 'hidden' }}>
        <div style={{ padding: '15px 18px', borderBottom: '1px solid rgba(255,255,255,0.07)', display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
          <span className="disp" style={{ fontSize: 15, fontWeight: 600 }}>Manager PA/PIP feedback · {week}</span>
          <span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>sent Mondays to managers of people on PA/PIP · click a row to read →</span>
        </div>
        {!mgrResponses.length && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No manager PA/PIP feedback requested yet for {week}.</div>}
        {!!mgrResponses.length && !mgrResponses.some((r) => (!mgrState || r.state === mgrState) && (!q || r.name.toLowerCase().includes(q) || (r.manager || '').toLowerCase().includes(q))) && <div style={{ padding: '18px', fontSize: 12.5, color: '#6E7488' }}>No responses match this filter.</div>}
        {mgrResponses.filter((r) => !mgrState || r.state === mgrState).filter((r) => !q || r.name.toLowerCase().includes(q) || (r.manager || '').toLowerCase().includes(q)).map((r) => {
          const canExpand = r.state === 'Received';
          const key = r.name + '|' + r.manager;
          const open = mgrExpanded === key;
          const st = r.state === 'Overdue' ? STATUS['PIP Issued'] : r.state === 'Received' ? STATUS['Confirmed'] : STATUS['In Progress'];
          return (
            <div key={key} style={{ borderBottom: '1px solid rgba(255,255,255,0.05)' }}>
              <div className={canExpand ? 'hoverrow' : ''} onClick={() => canExpand && setMgrExpanded(open ? null : key)} style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr .8fr 1fr 1fr', padding: '13px 18px', alignItems: 'center', fontSize: 13, cursor: canExpand ? 'pointer' : 'default' }}>
                <span style={{ fontWeight: 600 }}>{r.name}{r.status ? <span style={{ marginLeft: 8, fontSize: 10.5, color: '#6E7488', fontWeight: 400 }}>{r.status}</span> : null}</span>
                <span style={{ color: '#8A90A8', fontSize: 12 }}>Mgr: {r.manager || '—'}</span>
                <span style={{ color: '#8A90A8', fontSize: 12 }}>{r.received}</span>
                <span style={{ justifySelf: 'start', fontSize: 10.5, padding: '4px 9px', borderRadius: 999, background: st.bg, color: st.color, border: `1px solid ${st.border}` }}>{r.state}</span>
                <span style={{ textAlign: 'right', fontSize: 12, color: '#A8AEC4' }}>AI rating: <span style={{ color: st.color }}>{r.rating || '—'}</span>{canExpand && <span style={{ marginLeft: 8, color: '#6E7488' }}>{open ? '▲' : '▼'}</span>}</span>
              </div>
              {open && canExpand && (
                <div style={{ padding: '4px 18px 16px 18px', background: 'rgba(255,255,255,0.02)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div>
                    <div className="mono" style={{ fontSize: 10.5, color: '#6366F1', marginBottom: 3 }}>{r.q1}</div>
                    <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.5 }}>{r.a1}</div>
                  </div>
                  <div>
                    <div className="mono" style={{ fontSize: 10.5, color: '#6366F1', marginBottom: 3 }}>{r.q2}</div>
                    <div style={{ fontSize: 13, color: '#C7CBDA', lineHeight: 1.5 }}>{r.a2}</div>
                  </div>
                  {r.reason && (
                    <div style={{ borderTop: '1px solid rgba(255,255,255,0.06)', paddingTop: 10 }}>
                      <div className="mono" style={{ fontSize: 10.5, color: '#6366F1', marginBottom: 3 }}>AI rating: {r.rating}</div>
                      <div style={{ fontSize: 12.5, color: '#8A90A8', lineHeight: 1.5, fontStyle: 'italic' }}>{r.reason}</div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>}
    </div>
  );
}

function EmailPreviewModal({ onClose, week }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 560, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '20px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span className="disp" style={{ fontSize: 17, fontWeight: 600 }}>Weekly report — email preview</span>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15 }}>×</div>
        </div>
        <div style={{ padding: 24, display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div style={{ fontSize: 12, color: '#6E7488' }}>
            <div><span className="mono">From:</span> samridhi.chugh@koenig-solutions.com</div>
            <div><span className="mono">Cc:</span> [Manager email]</div>
            <div><span className="mono">Subject:</span> Weekly NJ Check-In - [Name]</div>
          </div>
          <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 12, padding: 18, background: 'rgba(255,255,255,0.02)', fontSize: 13.5, color: '#C7CBDA', lineHeight: 1.6 }}>
            <p style={{ marginBottom: 12 }}>Hi [Name],</p>
            <p style={{ marginBottom: 12 }}>As part of our regular Check-In, we would like to understand your progress and focus areas for the week.</p>
            <p style={{ marginBottom: 12 }}>Please take a minute to respond to the following questions. Please click the button below to submit your responses:</p>
            {NJ_QUESTIONS.map((q) => (
              <div key={q.team} style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, color: q.color, marginBottom: 3 }}>{q.team} track</div>
                <div>1. {q.q1}</div>
                <div>2. {q.q2}</div>
                {q.q3 && <div>3. {q.q3}</div>}
              </div>
            ))}
            <p style={{ marginBottom: 12 }}>Your responses will help HR track your progress, understand your current priorities, and identify any support required during your initial months with the organization.</p>
            <p style={{ marginBottom: 12, color: '#F87171', fontWeight: 600 }}>Please note: non-response to this email will lead to a Shoddy by HR.</p>
            <p style={{ marginBottom: 12 }}>Thank you for your time and participation.</p>
            <p>Best regards,<br />EI Dashboard</p>
          </div>
          <div style={{ fontSize: 11.5, color: '#6E7488' }}>Sent per-employee with their own team's questions and a unique submission link, Cc'd to their manager. Runs automatically daily at 9AM IST, or via "Send now" above.</div>
        </div>
      </div>
    </div>
  );
}

function Report15PreviewModal({ onClose }) {
  // Renders /api/report15/preview in an iframe — the exact HTML the real
  // send would email, from the same buildReport15Html() call, so this can
  // never drift from what actually gets sent.
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, zIndex: 60 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 1220, height: '100%', maxHeight: '92vh', display: 'flex', flexDirection: 'column', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)', overflow: 'hidden' }}>
        <div style={{ padding: '16px 20px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flex: 'none' }}>
          <span className="disp" style={{ fontSize: 16, fontWeight: 600 }}>15-Day Report — preview</span>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15 }}>×</div>
        </div>
        <iframe src="/api/report15/preview" style={{ flex: 1, border: 'none', background: '#fff' }} title="15-Day Report preview" />
      </div>
    </div>
  );
}

// Line + filled-area trend chart, e.g. for the last-14-days external email
// series — gridlines/value labels on the left, hover any point (a wide
// invisible strip, not just the dot, so it's easy to hit) for its exact
// date + count.
function DailyTrendChart({ data }) {
  const [hover, setHover] = useState(null);
  const width = 600, height = 130, padLeft = 26, padRight = 6, padTop = 10, padBottom = 6;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const rawMax = Math.max(1, ...data.map((d) => d.count));
  const topVal = rawMax <= 4 ? 4 : Math.ceil(rawMax / 5) * 5;
  const xAt = (i) => padLeft + (data.length > 1 ? (i / (data.length - 1)) * plotW : plotW / 2);
  const yAt = (v) => padTop + plotH - (v / topVal) * plotH;
  const points = data.map((d, i) => ({ x: xAt(i), y: yAt(d.count), ...d }));
  const linePath = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${yAt(0)} L ${points[0].x.toFixed(1)} ${yAt(0)} Z`;
  const sliceW = plotW / data.length;

  return (
    <div style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${width} ${height}`} style={{ width: '100%', height: 130, display: 'block', overflow: 'visible' }}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={padLeft} x2={width - padRight} y1={yAt(topVal * f)} y2={yAt(topVal * f)} stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
            <text x={padLeft - 6} y={yAt(topVal * f) + 3} fontSize="9" textAnchor="end" fill="#6E7488">{Math.round(topVal * f)}</text>
          </g>
        ))}
        <path d={areaPath} fill="rgba(165,167,250,0.14)" stroke="none" />
        <path d={linePath} fill="none" stroke="#A5A7FA" strokeWidth="2" />
        {points.map((p, i) => (
          <circle key={p.date} cx={p.x} cy={p.y} r={hover === i ? 4 : 2.5} fill={hover === i ? '#FFFFFF' : '#A5A7FA'} stroke="#A5A7FA" strokeWidth={hover === i ? 1.5 : 0} />
        ))}
        {hover != null && <line x1={points[hover].x} x2={points[hover].x} y1={padTop} y2={yAt(0)} stroke="rgba(165,167,250,0.35)" strokeWidth="1" />}
        {points.map((p, i) => (
          <rect key={`hz-${p.date}`} x={padLeft + i * sliceW} y={0} width={sliceW} height={height}
            fill="transparent" onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} style={{ cursor: 'pointer' }} />
        ))}
      </svg>
      {hover != null && (
        <div style={{
          position: 'absolute', left: `${(points[hover].x / width) * 100}%`, top: Math.max(0, points[hover].y - 42),
          transform: 'translateX(-50%)', background: '#1B2033', border: '1px solid rgba(255,255,255,0.16)', borderRadius: 7,
          padding: '5px 9px', fontSize: 11, whiteSpace: 'nowrap', pointerEvents: 'none', boxShadow: '0 8px 20px -8px rgba(0,0,0,0.6)',
        }}>
          <div className="mono" style={{ color: '#FFFFFF', fontWeight: 600, fontSize: 13 }}>{points[hover].count}</div>
          <div style={{ color: '#8A90A8', fontSize: 10 }}>{new Date(points[hover].date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</div>
        </div>
      )}
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 9.5, color: '#6E7488', marginTop: 4, paddingLeft: `${(padLeft / width) * 100}%` }}>
        <span>{new Date(data[0].date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span>
        <span>{new Date(data[data.length - 1].date).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}</span>
      </div>
    </div>
  );
}

/* ---------- modal ---------- */

// "Score history" popup: the daily EI Index snapshots (lib/eiSnapshots.js)
// for one employee — a small trend line, and a side-by-side of any past day
// against today's live break-up. Only opened from the employee modal, so it
// takes no space on the main screens. Snapshots hold All time and 3-month
// scores only.
function EiHistoryModal({ emp, startWindow, onClose }) {
  const [win, setWin] = useState(startWindow === 'all' ? 'all' : '3month');
  const [compareDate, setCompareDate] = useState(null);
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    fetch(`/api/employees/${encodeURIComponent(emp.id)}/ei-history?window=${win}${compareDate ? `&date=${compareDate}` : ''}`)
      .then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then((d) => { if (!cancelled) setData(d); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [emp.id, win, compareDate]);

  const history = data?.history || [];
  // Default comparison: the snapshot closest to a week ago (else the oldest).
  useEffect(() => {
    if (compareDate || history.length < 2) return;
    const target = Date.now() - 7 * 86400000;
    const older = history.slice(0, -1);
    const pick = older.reduce((best, h) => (Math.abs(new Date(h.date) - target) < Math.abs(new Date(best.date) - target) ? h : best), older[0]);
    setCompareDate(pick.date);
  }, [history.length, compareDate]);

  const since = win === 'all' ? null : windowSince(91);
  const nowReport = computeSignalReport(emp, since ? { since } : {});
  const nowScore = computeWorryScore(nowReport.filter((s) => s.status === 'fired'));
  const then = data?.snapshot;
  const thenByLabel = new Map((then?.signals || []).map((s) => [s.l, s]));
  const fmt = (n) => (n > 0 ? `+${n}` : `${n}`);
  const cell = (status, count, pts) => status === 'fired' ? `${count > 1 ? `×${count} · ` : ''}${fmt(Math.round(pts * 100) / 100)}` : status === 'clear' ? '0' : '—';
  const rows = nowReport.map((s) => {
    const t = thenByLabel.get(s.label);
    const tp = t && t.s === 'fired' ? t.p : 0;
    const np = s.status === 'fired' ? s.pts : 0;
    return { label: s.label, then: t ? cell(t.s, t.n, t.p) : '—', now: cell(s.status, s.count, s.pts), delta: Math.round((np - tp) * 100) / 100, changed: t && (np !== tp) };
  });

  // Trend line: stored days plus today's live score as the last point.
  const pts = [...history.map((h) => h.score), nowScore].filter((v) => v != null);
  const W = 560, H = 70;
  const lo = Math.min(...pts), hi = Math.max(...pts), span = hi - lo || 1;
  const path = pts.map((v, i) => `${(i / Math.max(1, pts.length - 1)) * W},${H - 6 - ((v - lo) / span) * (H - 12)}`).join(' ');
  const winBtn = (key, label) => (
    <div key={key} onClick={() => { setWin(key); setCompareDate(null); setData(null); }} style={{ cursor: 'pointer', border: `1px solid ${win === key ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: win === key ? 'rgba(20,184,166,0.12)' : 'transparent', color: win === key ? '#5EEAD4' : '#8A90A8', borderRadius: 999, padding: '4px 11px', fontSize: 11.5 }}>{label}</div>
  );

  return (
    <div onClick={(e) => { e.stopPropagation(); onClose(); }} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 70 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 680, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '18px 24px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div className="disp" style={{ fontSize: 17, fontWeight: 600 }}>{emp.name} — EI Index history</div>
            <div style={{ fontSize: 12, color: '#6E7488', marginTop: 3 }}>Daily snapshots · compare any past day with today</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 28, height: 28, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '16px 24px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {winBtn('all', 'All time')}{winBtn('3month', '3 months')}
          </div>
          {failed && <div style={{ fontSize: 12.5, color: '#F87171' }}>Could not load history — close and try again.</div>}
          {!data && !failed && <div style={{ fontSize: 12.5, color: '#6E7488' }}>Loading history…</div>}
          {data && history.length < 2 && (
            <div style={{ fontSize: 12.5, color: '#8A90A8', lineHeight: 1.55 }}>
              History is still building — {history.length ? `first snapshot recorded ${history[0].date}` : 'no snapshot recorded yet'}. A snapshot is saved every day; the comparison appears from the second day onwards.
            </div>
          )}
          {data && history.length >= 2 && (
            <>
              <div>
                <svg width="100%" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" style={{ display: 'block', height: 70 }}>
                  <polyline fill="none" stroke="#5EEAD4" strokeWidth="2" points={path} vectorEffect="non-scaling-stroke" />
                </svg>
                <div className="mono" style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10.5, color: '#5C6178', marginTop: 4 }}>
                  <span>{history[0].date} · {history[0].score}</span><span>low {lo} · high {hi}</span><span>today · {nowScore}</span>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 12.5, color: '#A8AEC4' }}>
                Compare today with
                <select value={compareDate || ''} onChange={(ev) => { setCompareDate(ev.target.value); setData((d) => d && { ...d, snapshot: null }); }} style={{ border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: '5px 9px', fontSize: 12, color: '#E4E6F0', colorScheme: 'dark' }}>
                  {history.map((h) => <option key={h.date} value={h.date}>{h.date} (score {h.score})</option>)}
                </select>
                {then && <span style={{ color: nowScore - then.score >= 0 ? '#5EEAD4' : '#F87171' }}>{then.score} → {nowScore} ({fmt(Math.round((nowScore - then.score) * 100) / 100)})</span>}
              </div>
              {then && (
                <div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1.6fr .8fr .8fr .6fr', gap: 8, padding: '0 0 6px', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 9.5, letterSpacing: '.09em', color: '#5C6178', textTransform: 'uppercase', borderBottom: '1px solid rgba(255,255,255,0.07)' }}>
                    <span>Parameter</span><span style={{ textAlign: 'right' }}>{then.date}</span><span style={{ textAlign: 'right' }}>Today</span><span style={{ textAlign: 'right' }}>Change</span>
                  </div>
                  {rows.map((r) => (
                    <div key={r.label} style={{ display: 'grid', gridTemplateColumns: '1.6fr .8fr .8fr .6fr', gap: 8, padding: '7px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5, opacity: r.changed || r.now !== '—' ? 1 : 0.5 }}>
                      <span style={{ color: '#C7CBDA' }}>{r.label}</span>
                      <span className="mono" style={{ textAlign: 'right', color: '#8A90A8' }}>{r.then}</span>
                      <span className="mono" style={{ textAlign: 'right', color: '#C7CBDA' }}>{r.now}</span>
                      <span className="mono" style={{ textAlign: 'right', color: r.delta > 0 ? '#5EEAD4' : r.delta < 0 ? '#F87171' : '#5C6178' }}>{r.delta ? fmt(r.delta) : '·'}</span>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function EmployeeModal({ emp, onClose }) {
  const { pending, closeEmployee, openAlertPreview, alertModal } = useEmployeeActions();
  // Header, status pill and the Alert action below always read the true
  // all-time picture, independent of whatever window (if any) was active on
  // the screen that opened this modal — emp.score/signalReport may already
  // be pre-windowed (e.g. clicked from Worry Index mid-Monthly-view).
  // Raising a real PA/PIP alert off a partial windowed signal set would
  // misrepresent the employee, so it's recomputed from scratch here rather
  // than trusting the prop.
  const allTimeSignalReport = computeSignalReport(emp, {});
  const allTimeSignals = allTimeSignalReport.filter((s) => s.status === 'fired');
  // signalReport is set explicitly too (not just score) since
  // AlertPreviewModal reads emp.signalReport directly (see
  // useEmployeeActions/openAlertPreview above) — leaving the prop's
  // original value in place would leak whatever window was active on the
  // calling screen into the alert.
  const d = decorate({ ...emp, score: emp.predScore ?? computeWorryScore(allTimeSignals), signalReport: allTimeSignalReport, signals: allTimeSignals });

  // Worry Index box + signal breakdown below ARE window-aware — same
  // Weekly/Monthly/6 Months/All time selector as the Worry Index screen,
  // recomputed the same way (computeSignalReport's `since` option). 'All
  // time' with no `since` reproduces the exact all-time score above.
  const [windowKey, setWindowKey] = useState('3month');
  const [eiHistoryOpen, setEiHistoryOpen] = useState(false);
  const [lowDaysView, setLowDaysView] = useState(null); // label of the low-activity signal whose days are open
  const [customRange, setCustomRange] = useState({ from: '', to: '' });
  const isCustomWindow = windowKey === 'custom';
  const windowDef = WORRY_WINDOWS.find((w) => w.key === windowKey) || WORRY_WINDOWS[0];
  const since = isCustomWindow
    ? (customRange.from ? new Date(`${customRange.from}T00:00:00`) : customRange.to ? new Date(0) : null)
    : windowSince(windowDef.days);
  const until = isCustomWindow && customRange.to ? new Date(`${customRange.to}T23:59:59`) : null;
  const windowTrendPhrase = isCustomWindow ? `between ${customRange.from || '…'} and ${customRange.to || '…'}` : windowDef.trendPhrase;
  const signalReport = computeSignalReport(emp, since ? { since, until } : {});
  const signals = signalReport.filter((s) => s.status === 'fired');
  const score = emp.predScore ?? computeWorryScore(signals);
  const trendNote = emp.predNote ?? trendNoteFor(signals, windowTrendPhrase);
  const wd = decorate({ ...emp, score });
  const scored = score != null;
  const bandPct = scored ? Math.round(Math.max(0, Math.min(1, (score + 12) / 24)) * 100) + '%' : '0%';
  const weeks = emp.weeks.map((w) => ({ ...w, color: w.state === 'Overdue' ? '#F87171' : w.state === 'Received' ? '#5EEAD4' : '#A5A7FA' }));

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(4,6,12,0.72)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 40, zIndex: 50 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width: '100%', maxWidth: 820, maxHeight: '100%', overflow: 'auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20, background: '#101422', boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)' }}>
        <div style={{ padding: '24px 28px', borderBottom: '1px solid rgba(255,255,255,0.08)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <span className="disp" style={{ fontSize: 23, fontWeight: 600, letterSpacing: '-0.02em' }}>{d.name}</span>
              <ResignedBadge e={emp} />
              {d.statusLabel && <span style={{ fontSize: 10.5, padding: '4px 10px', borderRadius: 999, background: d.statusBg, color: d.statusColor, border: `1px solid ${d.statusBorder}` }}>{d.statusLabel}</span>}
            </div>
            <div className="mono" style={{ fontSize: 12, color: '#6E7488', marginTop: 6 }}>{d.id} · {d.team} · manager {d.manager} · {isNewJoiner(d.tenure) ? `day ${d.tenure} of 180` : `tenure ${d.tenure} days`}</div>
          </div>
          <div onClick={onClose} style={{ cursor: 'pointer', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 8, width: 30, height: 30, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#8A90A8', fontSize: 15, flex: 'none' }}>×</div>
        </div>
        <div style={{ padding: '24px 28px', display: 'flex', flexDirection: 'column', gap: 24 }}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1.35fr', gap: 22, alignItems: 'start' }}>
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 20, background: 'rgba(255,255,255,0.02)' }}>
              <div style={{ fontSize: 11.5, color: '#8A90A8' }}>Worry Index</div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 9, margin: '6px 0 14px' }}><span className="disp" style={{ fontSize: 42, fontWeight: 600, color: wd.bandColor, letterSpacing: '-0.03em' }}>{wd.scoreStr}</span><span style={{ fontSize: 12.5, color: wd.bandColor }}>{wd.bandLabel}</span></div>
              {scored && <>
                <div style={{ height: 8, borderRadius: 4, background: 'rgba(255,255,255,0.07)', overflow: 'hidden' }}><div style={{ height: '100%', width: bandPct, background: wd.bandColor, borderRadius: 4 }} /></div>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 10, color: '#5C6178', marginTop: 6 }}><span>−12</span><span>0</span><span>+12</span></div>
              </>}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 14, alignItems: 'center' }}>
                {WORRY_WINDOWS.map((w) => (
                  <div key={w.key} onClick={() => setWindowKey(w.key)} style={{ cursor: 'pointer', border: `1px solid ${windowKey === w.key ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: windowKey === w.key ? 'rgba(20,184,166,0.18)' : 'rgba(255,255,255,0.03)', color: windowKey === w.key ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '5px 11px', fontSize: 11.5 }}>
                    {w.label}
                  </div>
                ))}
                <div onClick={() => setWindowKey('custom')} style={{ cursor: 'pointer', border: `1px solid ${isCustomWindow ? 'rgba(20,184,166,0.45)' : 'rgba(255,255,255,0.1)'}`, background: isCustomWindow ? 'rgba(20,184,166,0.18)' : 'rgba(255,255,255,0.03)', color: isCustomWindow ? '#FFFFFF' : '#9BA1B8', borderRadius: 999, padding: '5px 11px', fontSize: 11.5 }}>
                  Custom
                </div>
              </div>
              {isCustomWindow && (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 8 }}>
                  <input type="date" value={customRange.from} onChange={(ev) => setCustomRange((r) => ({ ...r, from: ev.target.value }))}
                    style={{ border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: '4px 8px', fontSize: 11.5, color: '#E4E6F0', colorScheme: 'dark' }} />
                  <span style={{ color: '#5C6178', fontSize: 11.5 }}>to</span>
                  <input type="date" value={customRange.to} onChange={(ev) => setCustomRange((r) => ({ ...r, to: ev.target.value }))}
                    style={{ border: '1px solid rgba(255,255,255,0.14)', background: 'rgba(255,255,255,0.04)', borderRadius: 8, padding: '4px 8px', fontSize: 11.5, color: '#E4E6F0', colorScheme: 'dark' }} />
                </div>
              )}
              <div style={{ marginTop: 12, fontSize: 12.5, color: '#8A90A8', lineHeight: 1.55 }}>{trendNote}</div>
              <div onClick={() => setEiHistoryOpen(true)} style={{ marginTop: 10, fontSize: 11.5, color: '#A5A7FA', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3, width: 'fit-content' }}>Score history</div>
              {eiHistoryOpen && <EiHistoryModal emp={emp} startWindow={windowKey} onClose={() => setEiHistoryOpen(false)} />}
              {lowDaysView && <LowActivityDaysModal emp={emp} signalLabel={lowDaysView} since={since} until={until} windowLabel={isCustomWindow ? windowTrendPhrase : windowDef.label} onClose={() => setLowDaysView(null)} />}
            </div>
            <div>
              <div className="mono" style={{ fontSize: 10, letterSpacing: '.12em', color: '#5C6178', textTransform: 'uppercase', marginBottom: 10 }}>Signal breakdown — every parameter for {emp.team}</div>
              {since && (
                <div style={{ fontSize: 11.5, color: '#6E7488', lineHeight: 1.5, marginBottom: 10 }}>
                  Signals with no per-event date on file show "no dated records" and are excluded from this window's score — the Alert action above still uses the full all-time record regardless of this filter.
                </div>
              )}
              {!scored && (
                <div style={{ fontSize: 12.5, color: '#6E7488', lineHeight: 1.55 }}>
                  Not scored — Worry Index parameters only apply to New Joiners (first ~6 months) and active PA/PIP cases. Counts like SCs raised or tech calls accumulate over this employee's full tenure, so scoring them the same way would be meaningless.
                </div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                {signalReport.map((s) => {
                  const notSynced = s.status === 'no-data' || s.status === 'not-tracked' || s.status === 'not-windowed';
                  return (
                    <div key={s.label} style={{ display: 'flex', alignItems: 'center', gap: 12, opacity: notSynced ? 0.55 : 1 }}>
                      <span style={{ flex: 1, fontSize: 13, color: notSynced ? '#6E7488' : '#FFFFFF', display: 'flex', alignItems: 'center', gap: 8 }}>
                        {s.label}
                        {s.status === 'fired' && s.count > 1 && (
                          <span className="mono" style={{ fontSize: 10.5, color: '#6E7488' }}>×{s.count}</span>
                        )}
                        {s.detail && <span className="mono" style={{ fontSize: 10.5, color: s.detail.startsWith('Below') ? '#F87171' : s.detail.startsWith('Above') ? '#5EEAD4' : '#A5A7FA' }}>{s.detail}</span>}
                        {LOW_ACTIVITY_SIGNALS[s.label] && s.detail && (
                          <span onClick={() => setLowDaysView(s.label)} style={{ fontSize: 10.5, color: '#A5A7FA', cursor: 'pointer', textDecoration: 'underline', textUnderlineOffset: 3 }}>View days</span>
                        )}
                        {s.status !== 'fired' && (
                          <span className="mono" style={{ fontSize: 8.5, letterSpacing: '.06em', color: '#6E7488', border: '1px solid rgba(255,255,255,0.14)', borderRadius: 999, padding: '2px 6px', textTransform: 'uppercase', flex: 'none' }}>
                            {s.status === 'not-tracked' ? 'not tracked' : s.status === 'no-data' ? 'no data traced' : s.status === 'not-windowed' ? 'no dated records' : 'no incident'}
                          </span>
                        )}
                      </span>
                      <span className="mono" style={{ fontSize: 10, color: '#5C6178' }}>{s.weight}</span>
                      <span style={{ width: 56, textAlign: 'right', fontFamily: 'var(--font-ibm-plex-mono)', fontSize: 12.5, fontWeight: 600, color: s.status === 'fired' ? (s.pts < 0 ? '#F87171' : '#5EEAD4') : notSynced ? '#5C6178' : '#FFFFFF' }}>{s.status === 'fired' ? s.ptsStr : s.status === 'clear' ? '0' : '—'}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          {emp.team === 'Sales' && <NrComparison emp={emp} />}
          {indexKeysFor(emp).map((k) => <IndexCard key={k} emp={emp} indexKey={k} />)}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 18, background: 'rgba(255,255,255,0.02)' }}>
              <div className="disp" style={{ fontSize: 14, fontWeight: 600, marginBottom: 12 }}>Weekly progress emails</div>
              {weeks.map((w) => (
                <div key={w.week} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', fontSize: 12.5 }}>
                  <span className="mono" style={{ color: '#8A90A8' }}>{w.week}</span>
                  <span style={{ color: w.color }}>{w.state}</span>
                </div>
              ))}
            </div>
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 18, background: 'rgba(255,255,255,0.02)', maxHeight: 260, overflow: 'auto' }}>
              <div className="disp" style={{ fontSize: 14, fontWeight: 600, marginBottom: 12 }}>Manager feedback</div>
              {(emp.mgrFeedbackDetails || []).map((f, i, all) => {
                const rating = i === all.findIndex((x) => feedbackRating(x) != null) ? feedbackRating(f) : null;
                const ratingColor = FEEDBACK_RATING_UI[rating]?.color || '#6E7488';
                return (
                <div key={i} style={{ padding: '8px 0', borderBottom: '1px solid rgba(255,255,255,0.05)', borderLeft: rating ? `2px solid ${ratingColor}` : undefined, paddingLeft: rating ? 8 : undefined }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5 }}>
                    <span className="mono" style={{ color: '#8A90A8' }}>{f.date || '—'}</span>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      {rating && <span className="mono" style={{ fontSize: 9, letterSpacing: '.05em', textTransform: 'uppercase', color: ratingColor }}>{FEEDBACK_RATING_UI[rating].label}</span>}
                      <span style={{ color: '#6E7488' }}>{f.managerName || '—'}</span>
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: '#8A90A8', marginTop: 4, lineHeight: 1.45 }}>{f.strength || f.improvement || f.other || 'No text recorded for this entry.'}</div>
                </div>
                );
              })}
              {!(emp.mgrFeedbackDetails || []).length && <div style={{ fontSize: 12.5, color: '#6E7488' }}>No manager feedback on file.</div>}
            </div>
          </div>
          {d.team === 'Sales' && (
            <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 18, background: 'rgba(255,255,255,0.02)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 12 }}>
                <div className="disp" style={{ fontSize: 14, fontWeight: 600 }}>Emails sent outside Koenig domain</div>
                <span className="mono" style={{ fontSize: 20, fontWeight: 600, color: '#A5A7FA' }}>{emp.externalEmailCount ?? '—'}</span>
              </div>
              {(emp.externalEmailDaily || []).length ? (
                <DailyTrendChart data={emp.externalEmailDaily} />
              ) : (
                <div style={{ fontSize: 12.5, color: '#6E7488' }}>{emp.externalEmailCount == null ? 'Not synced yet.' : 'No external emails in this window.'}</div>
              )}
            </div>
          )}
          <div style={{ border: '1px solid rgba(255,255,255,0.09)', borderRadius: 14, padding: 18, background: 'rgba(255,255,255,0.02)' }}>
            <div className="disp" style={{ fontSize: 14, fontWeight: 600, marginBottom: 10 }}>HR notes</div>
            <div style={{ border: '1px solid rgba(255,255,255,0.1)', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: '#A8AEC4', lineHeight: 1.55, background: 'rgba(0,0,0,0.2)' }}>{emp.hrNote}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              {(d.bandLabel === 'Critical' || d.bandLabel === 'High concern') && !d.inactive && (
                <span onClick={() => openAlertPreview(d, { onDone: onClose })} style={{ border: '1px solid rgba(245,158,11,0.45)', color: '#F59E0B', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, cursor: 'pointer' }}>
                  Send feedback alert
                </span>
              )}
              {!d.inactive && (
                <span onClick={() => openAlertPreview(d, { onDone: onClose })} style={{ border: '1px solid rgba(244,63,94,0.45)', color: '#F87171', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, cursor: 'pointer' }}>
                  Issue PA/PIP
                </span>
              )}
              {!d.inactive && (d.status === 'Confirmed'
                ? <span style={{ border: '1px solid rgba(255,255,255,0.14)', color: '#6E7488', borderRadius: 8, padding: '7px 13px', fontSize: 12.5 }}>Closed</span>
                : <span onClick={() => closeEmployee(d, { onDone: onClose })} style={{ border: '1px solid rgba(20,184,166,0.45)', color: '#5EEAD4', borderRadius: 8, padding: '7px 13px', fontSize: 12.5, cursor: pending === `close:${d.id}` ? 'default' : 'pointer', opacity: pending === `close:${d.id}` ? 0.6 : 1 }}>
                    {pending === `close:${d.id}` ? 'Closing…' : 'Mark closed'}
                  </span>)}
            </div>
          </div>
        </div>
      </div>
      {alertModal}
    </div>
  );
}

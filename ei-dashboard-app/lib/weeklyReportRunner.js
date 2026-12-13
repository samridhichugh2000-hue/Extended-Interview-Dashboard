import { randomBytes } from 'crypto';
import { getDb } from './db.js';

function genToken() {
  return randomBytes(24).toString('base64url');
}

// Red line added to a check-in email when the employee (Sales) has raised no SC in the last 30 days.
const zeroScNote = (zeroSc) => (zeroSc
  ? `<p style="color:#DC2626;font-weight:600;">Our records show you have not raised any SC in the last 30 days.</p>`
  : '');

export function initialEmailHtml({ name, q1, q2, q3, link, zeroSc }) {
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">
      <p>Hi ${name},</p>
      <p>As part of our regular Check-In, we would like to understand your progress and focus areas for the week.</p>
      <p>Please take a minute to respond to the following questions. Please click the button below to submit your responses:</p>
      <ol style="padding-left:18px;">
        <li style="margin-bottom:8px;">${q1}</li>
        <li style="margin-bottom:8px;">${q2}</li>
        ${q3 ? `<li style="margin-bottom:8px;">${q3}</li>` : ''}
      </ol>
      <p>Your responses will help HR track your progress, understand your current priorities, and identify any support required during your initial months with the organization.</p>
      ${zeroScNote(zeroSc)}
      <p style="color:#DC2626;font-weight:600;">Please note: non-response to this email will lead to a Shoddy by HR.</p>
      <p>Thank you for your time and participation.</p>
      <p>Best regards,<br/>EI Dashboard</p>
      <p><a href="${link}" style="display:inline-block;background:#6366F1;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Submit your answers</a></p>
      <p style="color:#666;font-size:12.5px;">If the button doesn't work, use this link: ${link}</p>
    </div>`;
}

// Same shape as initialEmailHtml, reworded so it never implies the recipient
// is a new joiner (this goes to PA/PIP employees who are past the 6-month NJ
// check-in window — see sendPaPipWeeklyCheckIns below) — no "initial months
// with the organization" line, otherwise identical structure/tone.
export function paPipEmailHtml({ name, q1, q2, q3, link, zeroSc }) {
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">
      <p>Hi ${name},</p>
      <p>As part of our regular Check-In, we would like to understand your progress and focus areas for the week.</p>
      <p>Please take a minute to respond to the following questions. Please click the button below to submit your responses:</p>
      <ol style="padding-left:18px;">
        <li style="margin-bottom:8px;">${q1}</li>
        <li style="margin-bottom:8px;">${q2}</li>
        ${q3 ? `<li style="margin-bottom:8px;">${q3}</li>` : ''}
      </ol>
      <p>Your responses will help HR track your progress, understand your current priorities, and identify any support you may need going forward.</p>
      ${zeroScNote(zeroSc)}
      <p style="color:#DC2626;font-weight:600;">Please note: non-response to this email will lead to a Shoddy by HR.</p>
      <p>Thank you for your time and participation.</p>
      <p>Best regards,<br/>EI Dashboard</p>
      <p><a href="${link}" style="display:inline-block;background:#6366F1;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Submit your answers</a></p>
      <p style="color:#666;font-size:12.5px;">If the button doesn't work, use this link: ${link}</p>
    </div>`;
}

// Bounded well below SYNC_CONCURRENCY (20, used elsewhere for plain Koenig
// GETs) — these all send through the same Graph mailbox (SENDER_EMAIL), and
// unlike the per-employee Koenig feeds hitting distinct tokens, a burst of
// concurrent sendMail calls against one mailbox risks Graph's per-mailbox
// throttling. 5 is comfortably parallel (a ~100-employee batch is ~20 rounds
// instead of 100 fully sequential DB-insert-then-email round trips) without
// leaning on that limit.
const CHECKIN_MAIL_CONCURRENCY = 5;

// Employees taken off the weekly check-in by HR until the given date (inclusive, YYYY-MM-DD), even before the
// maternity record in Koenig starts covering today. Megha Vichhear: maternity leave 21 Dec 2026 - 31 May 2027, paused from 14 Dec 2026.
const CHECKIN_PAUSED_UNTIL = { EMP1347: '2027-05-31' };

const INITIAL_EMAIL_NO_CC_MANAGERS = ['Rohit Aggarwal'];

// Shared by sendWeeklyReports and sendPaPipWeeklyCheckIns — both insert one
// weekly_responses row per eligible employee (skipping anyone already sent
// this ISO week) and fire the initial check-in email off the same token/link
// scheme; they differ only in which employees qualify and the email's
// subject/copy.
//
// Runs the actual insert+send with bounded concurrency (mapWithConcurrency,
// same helper syncRunners.js's per-employee Koenig feeds use) instead of one
// employee at a time — a fully sequential loop over ~100 employees, each an
// awaited DB write plus a Graph API round trip, is what let the PA/PIP half
// of 2026-09-28's Monday send run past Vercel's 60s function limit even
// after the RC-lookup bottleneck (excludeFullyBookedTrainers) was fixed.
// Each employee's insert+send is also now caught individually — one bad
// email address or a transient Graph error no longer aborts everyone still
// queued behind it in the batch, unlike before when a single throw here
// propagated out and failed the whole job.
async function sendCheckIns({ db, week, employees, questionsByTeam, baseUrl, subjectFor, htmlFor, getManagerEmail, sendMail }) {
  const { questionsForEmployee } = await import('./data.js');
  const { mapWithConcurrency } = await import('./syncRunners.js');

  // Managers who are not CC'd on the initial question email only. The
  // response-confirmation email (app/api/weekly-response/[token]/route.js)
  // still CCs every manager, these included.
  const noInitialCc = new Set(INITIAL_EMAIL_NO_CC_MANAGERS.map((m) => getManagerEmail(m)).filter(Boolean));
  const ccFor = (emp) => {
    const mgrEmail = getManagerEmail(emp.manager, emp.team);
    return mgrEmail && noInitialCc.has(mgrEmail) ? undefined : mgrEmail;
  };

  const already = await db.execute({ sql: 'SELECT employee_id FROM weekly_responses WHERE week = ?', args: [week] });
  const alreadySent = new Set(already.rows.map((r) => r.employee_id));

  let skippedSent = 0;
  let skippedNoEmail = 0;
  let skippedNoQuestions = 0;
  let skippedMaternity = 0;
  // On approved maternity leave today (start/end recorded once, see lib/maternityLeave.js): no check-in.
  const { onMaternityIds } = await import('./maternityLeave.js');
  const onMaternity = await onMaternityIds(db);
  const toSend = [];
  for (const emp of employees) {
    const pausedUntil = CHECKIN_PAUSED_UNTIL[emp.id];
    if (onMaternity.has(emp.id) || (pausedUntil && new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10) <= pausedUntil)) { skippedMaternity++; continue; }
    if (alreadySent.has(emp.id)) { skippedSent++; continue; }
    if (!emp.email) { skippedNoEmail++; continue; }
    const q = questionsForEmployee(emp, questionsByTeam);
    if (!q) { skippedNoQuestions++; continue; }
    toSend.push({ emp, q });
  }

  // Sales only (SC data exists only for them): anyone past 30 days of tenure with no countable SC created in the
  // trailing 30 days gets a red line in their check-in. Same rule as the PA Algo's zero-SC condition (lib/paAlgo.js).
  const zeroScIds = new Set();
  const salesIds = toSend.filter(({ emp }) => emp.team === 'Sales').map(({ emp }) => emp.id);
  if (salesIds.length) {
    const { countableScs } = await import('./scFilter.js');
    const scRows = await db.execute({ sql: `SELECT id, tenure_days, sc_details FROM employees WHERE id IN (${salesIds.map(() => '?').join(',')})`, args: salesIds });
    const cutoff = Date.now() - 30 * 86400000;
    for (const r of scRows.rows) {
      if (Number(r.tenure_days) < 30 || !r.sc_details) continue;
      let list = [];
      try { list = countableScs(JSON.parse(r.sc_details)); } catch { continue; }
      if (!list.some((x) => { const t = new Date(x.createdOn).getTime(); return !isNaN(t) && t >= cutoff; })) zeroScIds.add(r.id);
    }
  }

  let sent = 0;
  let sendErrors = 0;
  await mapWithConcurrency(toSend, CHECKIN_MAIL_CONCURRENCY, async ({ emp, q }) => {
    const token = genToken();
    const link = `${baseUrl}/respond/${token}`;
    try {
      // Send first, record second — if sendMail throws, no weekly_responses
      // row goes in, so this employee is retried (not silently marked
      // "already sent") the next time this job runs, instead of the row
      // committing regardless of whether the email actually went out.
      await sendMail({
        to: emp.email,
        cc: ccFor(emp),
        subject: subjectFor(emp),
        html: htmlFor({ name: emp.name, q1: q.q1, q2: q.q2, q3: q.q3, link, emp, zeroSc: zeroScIds.has(emp.id) }),
      });

      await db.execute({
        sql: `INSERT INTO weekly_responses (employee_id, week, sent_at, received_at, state, q1, a1, q2, a2, q3, a3, ai_rating, token)
              VALUES (?, ?, ?, NULL, 'Pending', ?, NULL, ?, NULL, ?, NULL, NULL, ?)`,
        args: [emp.id, week, new Date().toISOString(), q.q1, q.q2, q.q3 || null, token],
      });
      sent++;
    } catch (err) {
      console.error(`Check-in send failed for ${emp.id}:`, err.message);
      sendErrors++;
    }
  });

  return { sent, total: employees.length, skippedSent, skippedNoEmail, skippedNoQuestions, skippedMaternity, sendErrors };
}

// Trainer-only — a trainer scheduled for 40+ 'SC' (Scheduled Class) hours
// this week is mid-batch, not sitting idle, so they're skipped from this
// week's check-in rather than asked to fill out a report while delivering.
// Sales/PT Team have no RC (Resource Chart) schedule concept in Koenig, so
// they pass through untouched.
//
// Reads the precomputed rc_fully_booked_week/rc_fully_booked_sc_hours
// columns (from the 'rcfullybooked' sync feed, run Sunday evening IST by Vercel Cron
// for the coming week — see syncTrainerFullyBooked in lib/syncRunners.js) instead of calling Koenig's RC Schedule API live, per
// Trainer, inside this request. That inline loop is what timed the whole
// 2026-09-28 Monday send out at the 60s function limit before any NJ/PA/PIP
// check-in email went out. Fails open per employee — a missing or stale
// (not this week) precheck sends the check-in anyway rather than going
// quiet for everyone if the 8AM job hasn't run yet or hiccuped.
const FULLY_BOOKED_SC_HOURS = 40;
function excludeFullyBookedTrainers(employees, week) {
  let skippedFullyBooked = 0;
  const kept = employees.filter((emp) => {
    if (emp.team !== 'Trainer' || !emp.email) return true;
    if (emp.rc_fully_booked_week !== week) return true;
    if ((emp.rc_fully_booked_sc_hours || 0) >= FULLY_BOOKED_SC_HOURS) { skippedFullyBooked++; return false; }
    return true;
  });
  return { employees: kept, skippedFullyBooked };
}

// Batch send — per-employee questions come from NJ_QUESTIONS in lib/data.js
// (a plain constants module, no 'use client', safe to import server-side —
// same as lib/queries.js already does for computeSignalReport etc).
export async function sendWeeklyReports() {
  const { getIsoWeek, isMondayIst } = await import('./weekUtils.js');
  if (!isMondayIst()) {
    return { message: 'Skipped — weekly NJ check-in only sends on Monday (IST), not today.' };
  }

  const db = getDb();
  const { NJ_QUESTIONS } = await import('./data.js');
  const { sendMail } = await import('./graphMailer.js');
  const { getManagerEmail } = await import('./managerDirectory.js');

  const week = getIsoWeek(new Date());
  const questionsByTeam = new Map(NJ_QUESTIONS.map((q) => [q.team, q]));
  const baseUrl = process.env.APP_BASE_URL;

  const employees = await db.execute("SELECT id, name, email, team, designation, manager, rc_fully_booked_week, rc_fully_booked_sc_hours FROM employees WHERE team IN ('Sales', 'Trainer', 'PT Team', 'FM Team', 'Recruitment Team') AND active = 1 AND dor IS NULL AND tenure_days < 182");
  const { employees: eligible, skippedFullyBooked } = excludeFullyBookedTrainers(employees.rows, week);

  const r = await sendCheckIns({
    db, week, employees: eligible, questionsByTeam, baseUrl, getManagerEmail, sendMail,
    subjectFor: (emp) => `Weekly NJ Check-In - ${emp.name}`,
    htmlFor: initialEmailHtml,
  });

  return { message: `Sent ${r.sent} of ${r.total} eligible active NJs for ${week} (${r.skippedSent} already sent, ${r.skippedNoEmail} no email on file${r.skippedNoQuestions ? `, ${r.skippedNoQuestions} no questions for team` : ''}${r.skippedMaternity ? `, ${r.skippedMaternity} on maternity leave` : ''},${skippedFullyBooked} Trainers skipped — 40+ SC hours scheduled this week${r.sendErrors ? `, ${r.sendErrors} send errors — will retry next run` : ''}).` };
}

// A PA/PIP case counts as "ongoing" only if today falls inside its own
// issued_on..review_by window — Koenig's is_active flag alone isn't enough
// to go by, since Koenig doesn't auto-close a case just because its review
// date passed (a case sits "active" indefinitely until someone formally
// closes it there). issued_on/review_by are display strings like "29 Jan
// 2026", which Date() parses fine for this day-level comparison.
export function hasOngoingPipWindow(pipRows, wantType, today) {
  return pipRows.some((r) => {
    if (r.type !== wantType) return false;
    const start = r.issued_on && new Date(r.issued_on);
    const end = r.review_by && new Date(r.review_by);
    if (!start || isNaN(start) || !end || isNaN(end)) return false;
    return start <= today && today <= end;
  });
}

// Same weekly cadence and weekly_responses tracking as the NJ check-in, but
// for active PA/PIP employees who've aged out of the 6-month NJ window
// (tenure_days >= 182, the NJ query's cutoff above) — they'd otherwise get
// no structured check-in at all once they stop being a "new joiner". Kept as
// a second population under the same 'weeklyreport' feed/cron rather than a
// standalone sync feed, since Vercel Hobby's 2-native-cron cap is already
// used by weeklyreport + weeklyresponsereport (see vercel.json) and this
// needs to run the same day/cadence anyway.
export async function sendPaPipWeeklyCheckIns() {
  const { getIsoWeek, isMondayIst } = await import('./weekUtils.js');
  if (!isMondayIst()) {
    return { message: 'Skipped — weekly PA/PIP check-in only sends on Monday (IST), not today.' };
  }

  const db = getDb();
  const { NJ_QUESTIONS } = await import('./data.js');
  const { sendMail } = await import('./graphMailer.js');
  const { getManagerEmail } = await import('./managerDirectory.js');

  const week = getIsoWeek(new Date());
  const questionsByTeam = new Map(NJ_QUESTIONS.map((q) => [q.team, q]));
  const baseUrl = process.env.APP_BASE_URL;
  const today = new Date();

  const candidates = await db.execute(
    "SELECT id, name, email, team, designation, manager, status, rc_fully_booked_week, rc_fully_booked_sc_hours FROM employees WHERE team IN ('Sales', 'Trainer', 'PT Team', 'FM Team', 'Recruitment Team') AND active = 1 AND dor IS NULL AND tenure_days >= 182 AND status IN ('PA Issued', 'PIP Issued')"
  );

  const ids = candidates.rows.map((e) => e.id);
  const pipStatusRows = ids.length
    ? await db.execute({ sql: `SELECT * FROM pip_status WHERE employee_id IN (${ids.map(() => '?').join(',')})`, args: ids })
    : { rows: [] };
  const pipByEmp = new Map();
  for (const p of pipStatusRows.rows) {
    if (!pipByEmp.has(p.employee_id)) pipByEmp.set(p.employee_id, []);
    pipByEmp.get(p.employee_id).push(p);
  }

  // Only the employees whose current status type actually has an ongoing
  // (not lapsed, not future) window get the check-in — this is what "active
  // PA/PIP" is supposed to mean, not just an unclosed Koenig flag.
  const ongoing = candidates.rows.filter((e) => {
    const wantType = e.status === 'PIP Issued' ? 'PIP' : 'PA';
    return hasOngoingPipWindow(pipByEmp.get(e.id) || [], wantType, today);
  });
  const skippedLapsed = candidates.rows.length - ongoing.length;
  const { employees, skippedFullyBooked } = excludeFullyBookedTrainers(ongoing, week);

  const r = await sendCheckIns({
    db, week, employees, questionsByTeam, baseUrl, getManagerEmail, sendMail,
    subjectFor: (emp) => `Weekly Progress Check-In - ${emp.name}`,
    htmlFor: paPipEmailHtml,
  });

  return { message: `Sent ${r.sent} of ${r.total} employees with an ongoing PA/PIP window for ${week} (${r.skippedSent} already sent, ${r.skippedNoEmail} no email on file${r.skippedNoQuestions ? `, ${r.skippedNoQuestions} no questions for team` : ''}${r.skippedMaternity ? `, ${r.skippedMaternity} on maternity leave` : ''},${skippedLapsed} excluded — PA/PIP flagged active in Koenig but window already lapsed, ${skippedFullyBooked} Trainers skipped — 40+ SC hours scheduled this week${r.sendErrors ? `, ${r.sendErrors} send errors — will retry next run` : ''}).` };
}

// Employees added to the weekly check-in by id regardless of tenure or
// PA/PIP status (HR request, effective Monday 2026-11-02): Rohit Aggarwal's
// team plus a few from Vardaan Aggarwal's. Listed by employee id, resolved
// against the employees table on 2026-11-01; HR supplied the ids for the
// four names that didn't match by name (EMP3794, EMP3259, EMP3279, EMP1477).
export const EXTRA_CHECKIN_EMPLOYEE_IDS = [
  'EMP4915', 'EMP3909', 'EMP3341', 'EMP3890', 'EMP3948', 'EMP3395', 'EMP3195', 'EMP1931', 'EMP2370',
  'EMP4893', 'EMP4890', 'EMP3929', 'EMP3775', 'EMP3307', 'EMP3318', 'EMP2645', 'EMP2525', 'EMP2400',
  'EMP2348', 'EMP2309', 'EMP1689', 'EMP1583', 'EMP1545', 'EMP1368', 'EMP1247', 'EMP1231', 'EMP844',
  'EMP830', 'EMP1227', 'EMP3794', 'EMP3259', 'EMP3279', 'EMP1477',
];
export const EXTRA_CHECKIN_MANAGERS = ['Raahil Aggarwal'];

// Third population under the same Monday 'weeklyreport' feed: the named ids
// above plus every active employee reporting to EXTRA_CHECKIN_MANAGERS. Runs
// after sendWeeklyReports and sendPaPipWeeklyCheckIns, and sendCheckIns skips
// anyone already holding a weekly_responses row for the week, so someone those
// two already emailed is not emailed twice. Under-182-day tenure gets the NJ
// wording, everyone else the PA/PIP-neutral wording.
export async function sendExtraWeeklyCheckIns() {
  const { getIsoWeek, isMondayIst } = await import('./weekUtils.js');
  if (!isMondayIst()) {
    return { message: 'Skipped — extra weekly check-in only sends on Monday (IST), not today.' };
  }

  const db = getDb();
  const { NJ_QUESTIONS } = await import('./data.js');
  const { sendMail } = await import('./graphMailer.js');
  const { getManagerEmail } = await import('./managerDirectory.js');

  const week = getIsoWeek(new Date());
  const questionsByTeam = new Map(NJ_QUESTIONS.map((q) => [q.team, q]));
  const baseUrl = process.env.APP_BASE_URL;

  const idMarks = EXTRA_CHECKIN_EMPLOYEE_IDS.map(() => '?').join(',');
  const mgrMarks = EXTRA_CHECKIN_MANAGERS.map(() => '?').join(',');
  const rows = await db.execute({
    sql: `SELECT id, name, email, team, designation, manager, tenure_days, rc_fully_booked_week, rc_fully_booked_sc_hours FROM employees
          WHERE active = 1 AND dor IS NULL AND (id IN (${idMarks}) OR LOWER(TRIM(manager)) IN (${mgrMarks}))`,
    args: [...EXTRA_CHECKIN_EMPLOYEE_IDS, ...EXTRA_CHECKIN_MANAGERS.map((m) => m.toLowerCase())],
  });
  const { employees, skippedFullyBooked } = excludeFullyBookedTrainers(rows.rows, week);
  const isNj = (emp) => emp.tenure_days < 182;

  const r = await sendCheckIns({
    db, week, employees, questionsByTeam, baseUrl, getManagerEmail, sendMail,
    subjectFor: (emp) => (isNj(emp) ? `Weekly NJ Check-In - ${emp.name}` : `Weekly Progress Check-In - ${emp.name}`),
    htmlFor: (args) => (isNj(args.emp) ? initialEmailHtml(args) : paPipEmailHtml(args)),
  });

  return { message: `Sent ${r.sent} of ${r.total} extra-list employees for ${week} (${r.skippedSent} already sent, ${r.skippedNoEmail} no email on file${r.skippedNoQuestions ? `, ${r.skippedNoQuestions} no questions for team` : ''}${r.skippedMaternity ? `, ${r.skippedMaternity} on maternity leave` : ''},${skippedFullyBooked} Trainers skipped — 40+ SC hours scheduled this week${r.sendErrors ? `, ${r.sendErrors} send errors — will retry next run` : ''}).` };
}

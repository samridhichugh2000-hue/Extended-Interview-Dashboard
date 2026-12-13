// Weekly manager feedback for everyone on an ongoing PA/PIP.
//
// Every Monday (inside the 'weeklyreport' feed) each manager gets ONE email listing their PA/PIP
// reportees, with a link per person. The manager answers two free-text questions on that link:
// are they working harder, and by when are results expected. The AI reads
// the answers into 'above average' | 'average' | 'below average' (lib/rateManagerPipFeedback.js).
//
// For a person on PA/PIP, the latest weekly answer REPLACES Koenig's manager-feedback entries as the
// source of the EI Index "Manager feedback" signal (see mergeWeeklyIntoFeedback + getEmployees in
// lib/queries.js); people with no weekly answer yet keep their Koenig feedback untouched.
import { randomBytes } from 'crypto';

export const MANAGER_PIP_QUESTIONS = {
  q1: 'Is the employee working harder?',
  q2: 'Results expected by when?',
};

// People nothing may be sent about, even if they are on a PA/PIP (see also MAIL_BLOCKLIST in lib/mailBlocklist.js).
// Left out only until the given date (inclusive, YYYY-MM-DD): HR instruction 2026-12-13, until maternity leave ends.
const MANAGER_REQUEST_PAUSED_UNTIL = { EMP1347: '2027-05-31' }; // Megha Vichhear

export const NO_MANAGER_REQUEST_IDS = new Set([
  'EMP4890', // Ashna Ahluwalia - HR instruction, 2026-12-07
]);

// Assistant Sales Managers / Assistant Technical Managers WERE left out of these requests (HR, 2026-12-07); from the next week (2026-12-14) they are asked about like everyone else, so this is no longer used here.
export function isAsmOrAtm(e) {
  const d = String(e.designation || '').trim().toLowerCase();
  if (d === 'assistant sales manager' || d === 'assistant technical manager') return true;
  try { return (JSON.parse(e.quarter_targets || '[]') || []).some((t) => t.type === 'ASM'); } catch { return false; }
}

const genToken = () => randomBytes(24).toString('base64url');
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export async function ensureManagerPipTable(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS manager_pip_feedback (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    week TEXT NOT NULL,
    manager_name TEXT,
    manager_email TEXT,
    token TEXT UNIQUE,
    state TEXT NOT NULL,
    sent_at TEXT,
    received_at TEXT,
    q1 TEXT, a1 TEXT, q2 TEXT, a2 TEXT, q3 TEXT, a3 TEXT,
    ai_rating TEXT,
    ai_rating_reason TEXT
  )`);
  await db.execute('CREATE INDEX IF NOT EXISTS idx_mpf_emp_week ON manager_pip_feedback (employee_id, week)');
  // group_token: ONE link per manager per week; every reportee row of that manager shares it. Added to a table
  // that may already exist without it, so check once per process.
  if (!groupColumnChecked) {
    const cols = (await db.execute('PRAGMA table_info(manager_pip_feedback)')).rows.map((r) => r.name);
    if (!cols.includes('group_token')) await db.execute('ALTER TABLE manager_pip_feedback ADD COLUMN group_token TEXT');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_mpf_group ON manager_pip_feedback (group_token)');
    groupColumnChecked = true;
  }
}
let groupColumnChecked = false;

// What to call the reportees in the email: Trainers -> "trainers", Sales -> "CSMs", everyone else
// (PT, FM, Recruitment, or a mix of teams under one manager) -> "employees".
export function reporteeNoun(items) {
  const teams = new Set(items.map((i) => i.team).filter(Boolean));
  if (teams.size === 1) {
    const t = [...teams][0];
    if (t === 'Trainer') return 'trainers';
    if (t === 'Sales') return 'CSMs';
  }
  return 'employees';
}

const DAY = 86400000;
const parseDay = (v) => { const d = v && new Date(v); return d && !isNaN(d) ? d : null; };
const mondayOf = (d) => { const m = new Date(d); m.setHours(0, 0, 0, 0); m.setDate(m.getDate() - ((m.getDay() + 6) % 7)); return m; };

// When the person's CURRENT continuous PA/PIP case began. An extension or re-issue (or a PA turning into a PIP)
// that starts within a week of the previous window ending counts as the same case, so it never restarts the wait.
export function pipCaseStart(pipRows, today) {
  const rows = pipRows.map((r) => ({ s: parseDay(r.issued_on), e: parseDay(r.review_by) })).filter((r) => r.s && r.e);
  let cur = rows.filter((r) => r.s <= today && today <= r.e).sort((a, b) => a.s - b.s)[0];
  if (!cur) return null;
  let start = cur.s;
  for (let moved = true; moved;) {
    moved = false;
    for (const r of rows) if (r.s < start && r.e >= start - 7 * DAY) { start = r.s; moved = true; }
  }
  return start;
}

// The first week after the week the case began is skipped: the first request goes out two Mondays after
// the issue week, so the manager has at least 8 days of real behaviour to comment on.
export function firstRequestDue(caseStart, today) {
  return today >= new Date(mondayOf(caseStart).getTime() + 14 * DAY);
}

// "On PIP (7 Dec 2026 – 4 Jan 2027)" from the person's PA/PIP rows: the window running today if there is one,
// otherwise the latest of their current type. Dates are printed as stored.
export function paPipStatusLine(status, pipRows, today = new Date()) {
  const type = status === 'PIP Issued' ? 'PIP' : status === 'PA Issued' ? 'PA' : null;
  const rows = (pipRows || []).filter((r) => !type || r.type === type);
  const day = (v) => { const d = v && new Date(v); return d && !isNaN(d) ? d : null; };
  const running = rows.find((r) => day(r.issued_on) && day(r.review_by) && day(r.issued_on) <= today && today <= day(r.review_by));
  const r = running || [...rows].sort((a, b) => (day(b.issued_on) || 0) - (day(a.issued_on) || 0))[0];
  if (!r) return `On ${type || 'PA/PIP'}`;
  return `On ${r.type} (${r.issued_on || '?'} – ${r.review_by || '?'})`;
}

// Sent to the manager (HR in copy) once their feedback is recorded. The AI rating is deliberately not shown.
// ONE email per submission, with a block per employee the manager answered for.
// entries: [{ employeeName, statusLine, q1, a1, q2, a2 }]
export function confirmationEmailHtml({ managerName, entries }) {
  const block = (e) => `
      <div style="border-top:1px solid #ddd;margin-top:14px;padding-top:10px;">
        <p style="margin:0 0 4px;"><b>${esc(e.employeeName)}</b></p>
        <p style="margin:0 0 8px;"><b>Status:</b> ${esc(e.statusLine)}</p>
        <p style="margin:0 0 8px;"><b>${esc(e.q1)}</b><br/>${esc(e.a1).split('\n').join('<br/>')}</p>
        <p style="margin:0;"><b>${esc(e.q2)}</b><br/>${esc(e.a2).split('\n').join('<br/>')}</p>
      </div>`;
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">
      <p>Hi ${esc(managerName || 'there')},</p>
      <p>Thanks - feedback submitted by you has been recorded.</p>
      ${entries.map(block).join('')}
      <p style="margin-top:18px;">Best Regards,<br/>Team HR</p>
    </div>`;
}

// "PA/PIP feedback recorded - Vishakha Dhonde" for one person, "... - 3 trainers" for several.
export function confirmationSubject(entries) {
  return `PA/PIP feedback recorded - ${entries.length === 1 ? entries[0].employeeName : `${entries.length} ${reporteeNoun(entries)}`}`;
}

export const REQUEST_SUBJECT = 'Action needed: Weekly PA/PIP feedback submission';

// ONE link per manager (link): the page lists every reportee below with the two questions each.
export function requestEmailHtml({ managerName, items, link }) {
  const rows = items.map((i) => `<li style="margin-bottom:4px;"><b>${esc(i.name)}</b> (${esc(i.type)})</li>`).join('');
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">
      <p>Hi ${esc(managerName || 'there')},</p>
      <p>The following ${reporteeNoun(items)} in your team are currently on a PA/PIP. Please share a short update on each (it takes about two minutes per person):</p>
      <ul style="padding-left:18px;">${rows}</ul>
      <p><a href="${link}" style="display:inline-block;background:#6366F1;color:#fff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;">Submit your feedback</a></p>
      <p style="color:#666;font-size:12.5px;">If the button doesn't work, use this link: ${link}</p>
      <p>For each person you will be asked two short questions:</p>
      <ol style="padding-left:18px;">
        <li>${MANAGER_PIP_QUESTIONS.q1}</li>
        <li>${MANAGER_PIP_QUESTIONS.q2}</li>
      </ol>
      <p><b>Strictly submit your feedback via the link above.</b></p>
      <p>Best Regards,<br/>Team HR</p>
    </div>`;
}

// Who each person's manager is according to the Koenig PA/PIP API (the manager on the PA/PIP record), by numeric employee code.
// employees.manager comes from the new-joiners feed and can be stale (Shkelzen Sadiku: "Simone" there, Jasmeet Kaur on his PA).
// Best effort: on any failure the caller falls back to employees.manager.
export async function pipApiManagers(today = new Date()) {
  const out = new Map();
  try {
    const { getPipPanelData } = await import('./koenigPipApi.js');
    const iso = (d) => d.toISOString().slice(0, 10);
    const rows = await getPipPanelData(iso(new Date(today.getTime() - 400 * 86400000)), iso(today));
    // Open cases first, then the most recent; the first row per employee wins.
    rows.sort((a, b) => (b.isActive ? 1 : 0) - (a.isActive ? 1 : 0) || String(b.createdOn || '').localeCompare(String(a.createdOn || '')));
    for (const r of rows) {
      const key = String(r.empCode);
      if (r.manager && String(r.manager).trim() && !out.has(key)) out.set(key, String(r.manager).trim());
    }
  } catch (err) {
    console.error('PA/PIP API manager lookup failed, using employees.manager:', err.message);
  }
  return out;
}

// Monday only. One email per manager; one row (and token) per reportee. Send first, record second, so a
// failed send leaves no rows and is retried on the next run.
export async function sendManagerPipFeedbackRequests() {
  const { getIsoWeek, isMondayIst } = await import('./weekUtils.js');
  if (!isMondayIst()) return { message: 'Skipped — manager PA/PIP feedback request only sends on Monday (IST), not today.' };

  const { getDb } = await import('./db.js');
  const { sendMail } = await import('./graphMailer.js');
  const { getManagerEmail } = await import('./managerDirectory.js');
  const { hasOngoingPipWindow } = await import('./weeklyReportRunner.js');
  const { onMaternityIds } = await import('./maternityLeave.js');
  const db = getDb();
  await ensureManagerPipTable(db);

  const week = getIsoWeek(new Date());
  const baseUrl = process.env.APP_BASE_URL;
  const today = new Date();

  const candidates = (await db.execute(
    "SELECT id, name, team, manager, status, designation, quarter_targets FROM employees WHERE team IN ('Sales', 'Trainer', 'PT Team', 'FM Team', 'Recruitment Team') AND active = 1 AND dor IS NULL AND status IN ('PA Issued', 'PIP Issued')"
  )).rows;
  const ids = candidates.map((e) => e.id);
  const pipRows = ids.length ? (await db.execute({ sql: `SELECT * FROM pip_status WHERE employee_id IN (${ids.map(() => '?').join(',')})`, args: ids })).rows : [];
  const pipBy = new Map();
  for (const p of pipRows) { if (!pipBy.has(p.employee_id)) pipBy.set(p.employee_id, []); pipBy.get(p.employee_id).push(p); }

  const pipMgr = await pipApiManagers(today);
  const onMaternity = await onMaternityIds(db);
  const already = new Set((await db.execute({ sql: 'SELECT employee_id FROM manager_pip_feedback WHERE week = ?', args: [week] })).rows.map((r) => r.employee_id));

  let skippedLapsed = 0, skippedFirstWeek = 0, skippedMaternity = 0, skippedSent = 0, noManager = 0, skippedExcluded = 0;
  const byManager = new Map();
  for (const e of candidates) {
    // Never asked about, whatever their PA/PIP status (HR instruction).
    if (NO_MANAGER_REQUEST_IDS.has(e.id) || (MANAGER_REQUEST_PAUSED_UNTIL[e.id] && new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10) <= MANAGER_REQUEST_PAUSED_UNTIL[e.id])) { skippedExcluded++; continue; }
    const type = e.status === 'PIP Issued' ? 'PIP' : 'PA';
    if (!hasOngoingPipWindow(pipBy.get(e.id) || [], type, today)) { skippedLapsed++; continue; }
    if (onMaternity.has(e.id)) { skippedMaternity++; continue; }
    const start = pipCaseStart(pipBy.get(e.id) || [], today);
    if (start && !firstRequestDue(start, today)) { skippedFirstWeek++; continue; }
    if (already.has(e.id)) { skippedSent++; continue; }
    // The PA/PIP record's manager first; employees.manager only when that is missing or not in the directory.
    const apiName = pipMgr.get(String(e.id).replace(/^EMP/i, ''));
    let mgrName = apiName || e.manager;
    let email = apiName ? getManagerEmail(apiName, e.team) : null;
    if (!email) { mgrName = e.manager; email = getManagerEmail(e.manager, e.team); }
    if (!email) { noManager++; continue; }
    if (!byManager.has(email)) byManager.set(email, { managerName: mgrName, items: [] });
    byManager.get(email).items.push({ id: e.id, name: e.name, team: e.team, type, token: genToken() });
  }

  let managersSent = 0, peopleSent = 0, sendErrors = 0;
  for (const [email, { managerName, items }] of byManager) {
    const groupToken = genToken();
    try {
      await sendMail({
        to: email,
        subject: REQUEST_SUBJECT,
        html: requestEmailHtml({ managerName, items, link: `${baseUrl}/manager-respond/${groupToken}` }),
      });
    } catch (err) {
      sendErrors++;
      console.error(`Manager PA/PIP feedback email to ${email} failed:`, err.message);
      continue;
    }
    const now = new Date().toISOString();
    await db.batch(items.map((i) => ({
      sql: `INSERT INTO manager_pip_feedback (employee_id, week, manager_name, manager_email, token, group_token, state, sent_at, q1, q2) VALUES (?, ?, ?, ?, ?, ?, 'Pending', ?, ?, ?)`,
      args: [i.id, week, managerName, email, i.token, groupToken, now, MANAGER_PIP_QUESTIONS.q1, MANAGER_PIP_QUESTIONS.q2],
    })), 'write');
    managersSent++; peopleSent += items.length;
  }

  return { message: `Manager PA/PIP feedback for ${week}: ${managersSent} manager emails covering ${peopleSent} people (${skippedSent} already sent, ${skippedLapsed} PA/PIP window lapsed, ${skippedFirstWeek} in their first week (skipped), ${skippedMaternity} on maternity leave, ${skippedExcluded} excluded by HR, ${noManager} with no manager email${sendErrors ? `, ${sendErrors} send errors — will retry next run` : ''}).` };
}

const VERDICT_TO_RATING = { improving: 'above average', partly: 'average', 'not improving': 'below average' };
export const verdictToRating = (v) => VERDICT_TO_RATING[v] || null;

// Received weekly answers as Koenig-shaped manager-feedback entries, newest first, keyed by employee id.
// aiRating is what feedbackRating() reads (source 'weekly-pip' makes it authoritative, see lib/data.js).
export async function getWeeklyManagerEntries(db) {
  await ensureManagerPipTable(db);
  const rows = (await db.execute("SELECT * FROM manager_pip_feedback WHERE state = 'Received' ORDER BY received_at DESC")).rows;
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.employee_id)) out.set(r.employee_id, []);
    out.get(r.employee_id).push({
      source: 'weekly-pip',
      date: String(r.received_at || '').slice(0, 10),
      week: r.week,
      managerName: r.manager_name,
      strength: `Working harder? ${r.a1 || ''}`,
      improvement: `Results expected by: ${r.a2 || ''}`,
      other: '',
      aiRating: r.ai_rating || null,
      aiRatingReason: r.ai_rating_reason || null,
    });
  }
  return out;
}

// PA/PIP people with at least one weekly answer use ONLY their weekly answers (newest first); everyone
// else keeps the Koenig entries unchanged.
export function mergeWeeklyIntoFeedback(koenigEntries, weeklyEntries, onPaPip) {
  // An answer the AI could not rate yet (aiRating null) never replaces anything.
  const usable = (weeklyEntries || []).filter((w) => w.aiRating);
  if (!onPaPip || !usable.length) return koenigEntries;
  return usable;
}

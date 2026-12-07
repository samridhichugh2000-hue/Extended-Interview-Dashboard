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
}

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

export const REQUEST_SUBJECT = 'Action needed: Weekly PA/PIP feedback submission';

export function requestEmailHtml({ managerName, items, week }) {
  const rows = items.map((i) => `<li style="margin-bottom:10px;"><b>${esc(i.name)}</b> (${esc(i.type)})<br/><a href="${i.link}" style="color:#4f46e5;">Give feedback on ${esc(i.name)}</a></li>`).join('');
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">
      <p>Hi ${esc(managerName || 'there')},</p>
      <p>The following ${reporteeNoun(items)} in your team are currently on a PA/PIP. Please share a short update on each (it takes about two minutes per person):</p>
      <ul style="padding-left:18px;">${rows}</ul>
      <p>Each link asks two short questions:</p>
      <ol style="padding-left:18px;">
        <li>${MANAGER_PIP_QUESTIONS.q1}</li>
        <li>${MANAGER_PIP_QUESTIONS.q2}</li>
      </ol>
      <p><b>Strictly submit your feedback via the links above.</b></p>
      <p>Best regards,<br/>EI Dashboard</p>
    </div>`;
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
    "SELECT id, name, team, manager, status FROM employees WHERE team IN ('Sales', 'Trainer', 'PT Team', 'FM Team', 'Recruitment Team') AND active = 1 AND dor IS NULL AND status IN ('PA Issued', 'PIP Issued')"
  )).rows;
  const ids = candidates.map((e) => e.id);
  const pipRows = ids.length ? (await db.execute({ sql: `SELECT * FROM pip_status WHERE employee_id IN (${ids.map(() => '?').join(',')})`, args: ids })).rows : [];
  const pipBy = new Map();
  for (const p of pipRows) { if (!pipBy.has(p.employee_id)) pipBy.set(p.employee_id, []); pipBy.get(p.employee_id).push(p); }

  const onMaternity = await onMaternityIds(db);
  const already = new Set((await db.execute({ sql: 'SELECT employee_id FROM manager_pip_feedback WHERE week = ?', args: [week] })).rows.map((r) => r.employee_id));

  let skippedLapsed = 0, skippedFirstWeek = 0, skippedMaternity = 0, skippedSent = 0, noManager = 0;
  const byManager = new Map();
  for (const e of candidates) {
    const type = e.status === 'PIP Issued' ? 'PIP' : 'PA';
    if (!hasOngoingPipWindow(pipBy.get(e.id) || [], type, today)) { skippedLapsed++; continue; }
    if (onMaternity.has(e.id)) { skippedMaternity++; continue; }
    const start = pipCaseStart(pipBy.get(e.id) || [], today);
    if (start && !firstRequestDue(start, today)) { skippedFirstWeek++; continue; }
    if (already.has(e.id)) { skippedSent++; continue; }
    const email = getManagerEmail(e.manager, e.team);
    if (!email) { noManager++; continue; }
    if (!byManager.has(email)) byManager.set(email, { managerName: e.manager, items: [] });
    byManager.get(email).items.push({ id: e.id, name: e.name, team: e.team, type, token: genToken() });
  }

  let managersSent = 0, peopleSent = 0, sendErrors = 0;
  for (const [email, { managerName, items }] of byManager) {
    try {
      await sendMail({
        to: email,
        subject: REQUEST_SUBJECT,
        html: requestEmailHtml({ managerName, week, items: items.map((i) => ({ ...i, link: `${baseUrl}/manager-respond/${i.token}` })) }),
      });
    } catch (err) {
      sendErrors++;
      console.error(`Manager PA/PIP feedback email to ${email} failed:`, err.message);
      continue;
    }
    const now = new Date().toISOString();
    await db.batch(items.map((i) => ({
      sql: `INSERT INTO manager_pip_feedback (employee_id, week, manager_name, manager_email, token, state, sent_at, q1, q2) VALUES (?, ?, ?, ?, ?, 'Pending', ?, ?, ?)`,
      args: [i.id, week, managerName, email, i.token, now, MANAGER_PIP_QUESTIONS.q1, MANAGER_PIP_QUESTIONS.q2],
    })), 'write');
    managersSent++; peopleSent += items.length;
  }

  return { message: `Manager PA/PIP feedback for ${week}: ${managersSent} manager emails covering ${peopleSent} people (${skippedSent} already sent, ${skippedLapsed} PA/PIP window lapsed, ${skippedFirstWeek} in their first week (skipped), ${skippedMaternity} on maternity leave, ${noManager} with no manager email${sendErrors ? `, ${sendErrors} send errors — will retry next run` : ''}).` };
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

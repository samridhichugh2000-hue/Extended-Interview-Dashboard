import { getDb } from './db.js';

// The list of people marked goes to HR; Samridhi stays on cc as before.
const RECIPIENT = 'HR@koenig-solutions.com';
const RECIPIENT_CC = 'Samridhi.chugh@koenig-solutions.com';
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function shoddyMarkedEmailHtml({ name, week }) {
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">
      <p>Hi ${name}</p>
      <p>This is for your information.</p>
      <p>Remark : Missed the weekly Check-In for ${week}. Please note that submitting the response through the provided link is mandatory.</p>
      <p>You are receiving this email because a Shoddy has been marked for you.</p>
      <p>Marked by: HR Team</p>
      <p>Regards,<br/>Team HR</p>
    </div>`;
}

// People HR has asked to leave out of auto shoddy-marking (2026-12-04), whatever their reply status.
const SHODDY_EXEMPT_IDS = [
  'EMP4890', // Ashna Ahluwalia
  'EMP3195', // Raahil Aggarwal
  'EMP1931', // Vardaan Aggarwal
  'EMP4894', // Mahak Sharma — resignation date already marked (not yet on the dashboard's dor column)
];

// Friday evening (IST): everyone who was sent this ISO week's weekly check-in (a weekly_responses row exists — NJs, people on
// PA/PIP, the extra list and their reportees, i.e. exactly who the Monday sends cover) and has not replied gets a shoddy
// marked in Koenig RMS, plus an email to them with their manager on cc and a summary to HR.
// Not due a check-in, so never marked: anyone with no row for the week (e.g. trainers on 40+ SC hours are not sent one).
// Anyone on maternity leave, or on approved leave for all of Monday-Friday, is skipped (lib/leaveSync.js).
// Anyone with a resignation date (dor) or last working day (lwd) on file is excluded too.
// shoddy_marked_at guards against marking the same person twice for a week if this job is re-run.
export async function markWeeklyShoddy() {
  const db = getDb();
  const { getIsoWeek, istDateKey } = await import('./weekUtils.js');
  const { markIncident } = await import('./koenigMarkIncidentApi.js');
  const { sendMail } = await import('./graphMailer.js');
  const { getManagerEmail } = await import('./managerDirectory.js');

  const week = getIsoWeek(new Date());
  const todayIst = istDateKey(new Date());
  const rows = (await db.execute({
    sql: `SELECT r.id AS rid, r.sent_at, e.id, e.name, e.email, e.team, e.manager, e.rc_fully_booked_week, e.rc_fully_booked_sc_hours
          FROM weekly_responses r JOIN employees e ON e.id = r.employee_id
          WHERE r.week = ? AND r.state != 'Received' AND r.shoddy_marked_at IS NULL AND e.active = 1
            AND (e.dor IS NULL OR e.dor = '') AND (e.lwd IS NULL OR e.lwd = '')
            AND e.id NOT IN (${SHODDY_EXEMPT_IDS.map(() => '?').join(',')})
          ORDER BY e.team, e.name`,
    args: [week, ...SHODDY_EXEMPT_IDS],
  })).rows;

  // Leave: anyone on maternity leave today, or on approved leave for every day Monday-Friday of this week, is not marked.
  // Leave is read live for the people about to be marked; the daily sync's copy is the fallback if that call fails.
  const { onMaternityIds } = await import('./maternityLeave.js');
  const { leaveApiToken, fetchLeaves, storedLeaves, weekdaysOf, onLeaveAllWeek, maternityOf } = await import('./leaveSync.js');
  const onMaternity = await onMaternityIds(db);
  const weekDays = weekdaysOf(todayIst);
  const stored = await storedLeaves(db, rows.map((r) => r.id));
  let leaveToken = null;
  try { leaveToken = await leaveApiToken(); } catch (err) { console.error('Leave API login failed, using stored leave:', err.message); }
  const leaveOf = new Map();
  let li = 0;
  await Promise.all(Array.from({ length: 6 }, async () => {
    while (li < rows.length) {
      const id = rows[li++].id;
      let leaves = stored.get(id) || [];
      if (leaveToken) { try { leaves = await fetchLeaves(id, leaveToken); } catch (err) { console.error(`Live leave lookup failed for ${id}, using stored:`, err.message); } }
      leaveOf.set(id, leaves);
    }
  }));

  const marked = [];
  const markedRows = [];
  const failed = [];
  const skipped = [];
  for (const emp of rows) {
    const leaves = leaveOf.get(emp.id) || [];
    if (onMaternity.has(emp.id) || maternityOf(leaves).some((m) => m.from <= todayIst && todayIst <= m.to)) { skipped.push(`${emp.name} (on maternity leave)`); continue; }
    if (onLeaveAllWeek(leaves, weekDays)) { skipped.push(`${emp.name} (on leave all week)`); continue; }
    // A check-in sent today (late-added person) has had no time to be answered.
    if (emp.sent_at && istDateKey(new Date(emp.sent_at)) === todayIst) { skipped.push(`${emp.name} (sent today)`); continue; }
    // Trainers on 40+ SC hours are deliberately not given a check-in; if a row exists anyway, do not penalise.
    if (emp.team === 'Trainer' && emp.rc_fully_booked_week === week && (emp.rc_fully_booked_sc_hours || 0) >= 40) { skipped.push(`${emp.name} (${emp.rc_fully_booked_sc_hours} SC hrs)`); continue; }
    try {
      const incident = await markIncident({
        empId: String(emp.id).replace('EMP', ''),
        reportedDate: new Date().toISOString().slice(0, 10),
        reason: `No response to weekly check-in for ${week}`,
      });
      await db.execute({
        sql: 'UPDATE weekly_responses SET shoddy_marked_at = ?, shoddy_incident_id = ? WHERE id = ?',
        args: [new Date().toISOString(), incident?.IncidentId ?? null, emp.rid],
      });
      marked.push(emp.name);
      markedRows.push(emp);
      // Best effort: the incident is already filed, so a mail failure is not a marking failure.
      if (emp.email) {
        try {
          await sendMail({ to: emp.email, cc: getManagerEmail(emp.manager, emp.team), subject: 'Shoddy incident notification', html: shoddyMarkedEmailHtml({ name: emp.name, week }) });
        } catch (err) { console.error(`Shoddy notification email failed for ${emp.id}:`, err.message); }
      }
    } catch (err) {
      console.error(`markIncident failed for ${emp.id}:`, err.message);
      failed.push(emp.name);
    }
  }

  try {
    await sendMail({
      to: RECIPIENT,
      cc: RECIPIENT_CC,
      subject: `Weekly check-in shoddy marking - ${week}`,
      html: `<div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.6;">
        <p>Shoddy marking for the weekly check-in, ${week}: <b>${marked.length}</b> marked of ${rows.length} who had not replied.</p>
        ${markedRows.length ? `<p><b>Marked shoddy (${markedRows.length}):</b></p>
        <table style="border-collapse:collapse;"><thead><tr>${['#', 'Employee', 'Team', 'Manager'].map((h) => `<th style="text-align:left;padding:5px 10px;border:1px solid #ddd;background:#f3f4f6;">${h}</th>`).join('')}</tr></thead><tbody>${markedRows.map((e, i) => `<tr>${[i + 1, e.name, e.team, e.manager].map((v) => `<td style="padding:5px 10px;border:1px solid #ddd;">${esc(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>` : '<p>Nobody was marked this week.</p>'}
        ${failed.length ? `<p style="color:#B91C1C"><b>Marking FAILED (${failed.length}) — needs manual follow-up:</b> ${failed.join(', ')}</p>` : ''}
        ${skipped.length ? `<p><b>Skipped (${skipped.length}):</b> ${skipped.join(', ')}</p>` : ''}
      </div>`,
    });
  } catch (err) { console.error('Shoddy summary email failed:', err.message); }

  return { message: `Week ${week}: marked shoddy for ${marked.length} of ${rows.length} non-responders (${failed.length} failed, ${skipped.length} skipped).` };
}

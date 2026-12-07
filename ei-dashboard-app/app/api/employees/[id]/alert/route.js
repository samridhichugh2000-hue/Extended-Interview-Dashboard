import { NextResponse } from 'next/server';
import { sendMailInThread } from '../../../../../lib/graphMailer';
import { getDb } from '../../../../../lib/db';
import { draftToHtml } from '../../../../../lib/emailDraft';
import { buildInsertPipRequest, insertPipRecord } from '../../../../../lib/koenigPipInsertApi';

export const dynamic = 'force-dynamic';

const HR_CC = 'HR@koenig-solutions.com';
// PA/PIP emails show HR@ as the sender. Graph can't open HR@ as a mailbox ("user is invalid"), so they go
// out of the app's mailbox (GRAPH_SENDER_EMAIL) with HR@ as the From address, which that mailbox is
// allowed to Send As — checked 2026-11-02: delivered with From and Sender = HR@koenig-solutions.com.
const HR_FROM = 'HR@koenig-solutions.com';
const PIP_STATUS = { PA: 'PA Issued', PIP: 'PIP Issued' };
// Employee name is appended at call time (pipSubject below) — must match
// pipSubject/PIP_SUBJECT_LABEL in app/DashboardClient.js.
const PIP_SUBJECT_LABEL = { PA: 'Performance Alert', PIP: 'Performance Improvement Plan' };
function pipSubject(pipType, name) {
  return `${PIP_SUBJECT_LABEL[pipType]} - ${name}`;
}

// pip_status holds issued_on / review_by as display strings like "2 Nov 2026" — the same shape Koenig's
// feed is stored in, which is what the PA/PIP tracking screen, the weekly check-in and the PA/PIP
// progress badges all read.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function displayDate(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  return m ? `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]} ${m[1]}` : null;
}
function todayIstDisplay() {
  const t = new Date(Date.now() + 5.5 * 60 * 60 * 1000);
  return `${t.getUTCDate()} ${MONTHS[t.getUTCMonth()]} ${t.getUTCFullYear()}`;
}
function todayIstIso() {
  return new Date(Date.now() + 5.5 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
// Must match TEST_RECIPIENTS in app/DashboardClient.js. The first address is also the
// one earlier [TEST] threads are looked up by.
const TEST_RECIPIENTS = ['samridhi.chugh@koenig-solutions.com', 'Rashi.oberoi@koenig-solutions.com'];

// `draft` is the ENTIRE email body HR edited directly in AlertPreviewModal's
// textarea (greeting through sign-off) — plain text (auto-generated from
// the checked parameters and deadline, then freely editable). draftToHtml
// (lib/emailDraft.js, shared with the client-side live preview so what HR
// previews is exactly what gets sent) turns it into real paragraphs/lists/
// a table rather than one long <br/>-separated blob.
function alertEmailHtml({ draft }) {
  return `<div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">${draftToHtml(draft)}</div>`;
}

// Posts an issued PA/PIP to RMS (Koenig's own system of record) — the API
// endpoint for this hasn't been provided yet. No-op stub until then; once
// it exists, replace the body with the real call using this exact payload
// (employee id/name, pipType, deadline, the parameters HR chose to cite,
// and the final edited draft) — everything RMS would need is already
// assembled right here. Called for every PA/PIP issued from this route,
// which is the single path both the Worry Index "Send feedback alert" flow
// and the PA Algo screen's "Issue PA/PIP" button go through (both open the
// same AlertPreviewModal), so wiring it here covers both entry points at
// once. Deliberately best-effort/non-fatal — a future RMS outage or bug
// here should never block the email + local status update from succeeding.
async function postPaPipToRms({ employeeId, pipType, deadline, draft }) {
  const request = buildInsertPipRequest({
    employeeId,
    pipType,
    issuedOn: todayIstIso(),
    deadline,
    comment: draft,
  });
  return insertPipRecord(request);
}

// Fired from the "Alert" action on the Dept table row, the EmployeeModal's
// "Send feedback alert" chip (shown once an NJ's Worry Index hits the
// Critical band — score <= -4, see lib/data.js band()), and the
// EmployeeModal's "Issue PA/PIP" chip (any active employee, not gated on
// Worry Index band — this is how PA Algo candidates get issued in
// practice). All three open the same preview (AlertPreviewModal in
// DashboardClient.js) where HR picks a PA or PIP, a deadline, which tracked
// parameters/month-wise metric to cite, and edits the resulting draft
// directly before saving — `signals`/`metric` are the checked parameters
// (kept for the RMS payload below; no longer used to render the email
// itself), `draft` is the actual body text HR ends up with.
// Sent from the app's default sender mailbox (GRAPH_SENDER_EMAIL, currently
// samridhi.chugh@koenig-solutions.com), CC'd to HR@koenig-solutions.com and
// the employee's manager (resolved client-side via lib/managerDirectory.js,
// passed through as managerEmail — silently dropped from the CC if
// unresolved, same as sendMail already treats a falsy cc). Sending as
// HR@koenig-solutions.com directly was attempted (lib/graphMailer.js's
// `from` override supports it) but Graph 404s on that address —
// "HR@koenig-solutions.com" doesn't resolve as a mail-enabled object via
// /users at all (confirmed independent of sendMail), so it's likely a
// distribution list/M365 Group rather than a shared mailbox, or the address
// on file is wrong. Revisit once that's sorted — swap back to
// `from: 'HR@koenig-solutions.com'` and drop the cc. Saving also flips
// employees.status to match (PA Issued / PIP Issued), same status field the
// Dept/Overview screens already key off (see close/route.js), and posts to
// RMS via postPaPipToRms above (currently a no-op stub — see its comment).
//
// testMode (AlertPreviewModal's "Test mode" checkbox) lets HR verify the
// actual send — real subject/body, real Graph delivery — before ever
// issuing for real: redirects to/cc entirely to TEST_RECIPIENTS (no
// employee, no HR, no manager touched) and skips both the employees.status
// update and the RMS post, so nothing about the target employee's real
// record changes.
export async function POST(request, { params }) {
  const { id } = params;
  const body = await request.json().catch(() => null);
  const { name, email, managerEmail, signals, metric, pipType, deadline, draft, testMode } = body || {};
  if (!email) {
    return NextResponse.json({ ok: false, error: 'No email on file for this employee.' }, { status: 400 });
  }
  if (!PIP_STATUS[pipType]) {
    return NextResponse.json({ ok: false, error: 'Select PA or PIP before saving.' }, { status: 400 });
  }
  if (!deadline) {
    return NextResponse.json({ ok: false, error: 'Select a deadline date before saving.' }, { status: 400 });
  }
  try {
    // Nobody on approved maternity leave is issued a PA/PIP (test sends are unaffected).
    if (!testMode) {
      const { isOnMaternity } = await import('../../../../../lib/maternityLeave');
      if (await isOnMaternity(getDb(), id)) {
        return NextResponse.json({ ok: false, error: 'This employee is on approved maternity leave, so a PA/PIP cannot be issued until she is back.' }, { status: 409 });
      }
    }
    // A re-issued or extended PA/PIP goes out as a reply inside the employee's
    // previous PA/PIP email thread (either type — a PA followed by a PIP stays
    // in one thread); with no earlier one it is a fresh email. Test mode only
    // ever threads onto earlier [TEST] emails to the test recipient.
    const prefix = testMode ? '[TEST] ' : '';
    const mail = await sendMailInThread({
      to: testMode ? TEST_RECIPIENTS : email,
      cc: testMode ? [] : [HR_CC, managerEmail].filter(Boolean),
      subject: prefix + pipSubject(pipType, name),
      html: alertEmailHtml({ draft }),
      subjectNeedles: Object.keys(PIP_STATUS).map((t) => prefix + pipSubject(t, name)),
      recipient: testMode ? TEST_RECIPIENTS[0] : email,
      sendAs: HR_FROM,
    });

    if (testMode) {
      return NextResponse.json({ ok: true, test: true, threaded: mail.threaded });
    }

    const db = getDb();
    // Status plus the PA/PIP record itself (issued today, review by the chosen deadline), in one batch, so the
    // case shows up in PA/PIP tracking straight away. source_id stays NULL: that marks it as issued here, which
    // keeps syncPip from wiping it before Koenig has the record (see syncPip in lib/syncRunners.js). Any earlier
    // dashboard-issued case for this person is closed so only the new one counts as running.
    const [, ins, upd] = await db.batch([
      { sql: 'UPDATE pip_status SET is_active = 0 WHERE employee_id = ? AND source_id IS NULL AND is_active = 1', args: [id] },
      {
        sql: `INSERT INTO pip_status (employee_id, type, issued_on, review_by, breaches, comment, is_active, source_id)
              SELECT ?, ?, ?, ?, ?, ?, 1, NULL WHERE EXISTS (SELECT 1 FROM employees WHERE id = ?)`,
        args: [id, pipType, todayIstDisplay(), displayDate(deadline), JSON.stringify((signals || []).map((s) => s.label).filter(Boolean)), String(draft || ''), id],
      },
      // hr_note is what the "HR notes" box in the employee popup shows; syncPip only fills it for people Koenig already
      // lists, so a case issued here sets it straight away (same text as the PA/PIP comment).
      { sql: 'UPDATE employees SET status = ?, hr_note = ? WHERE id = ?', args: [PIP_STATUS[pipType], String(draft || '') || null, id] },
    ], 'write');
    if (upd.rowsAffected === 0) {
      return NextResponse.json({ ok: false, error: `Email sent, but no employee found with id ${id} to update status.` }, { status: 404 });
    }
    // Best-effort — see postPaPipToRms's own comment. Never let this fail
    // the request; the email's already sent and status already updated.
    // The outcome is reported back so HR knows if RMS still needs the record.
    let rms = { ok: true };
    try {
      await postPaPipToRms({ employeeId: id, name, pipType, deadline, signals, metric, draft });
    } catch (err) {
      console.error(`postPaPipToRms(${id}) failed:`, err.message);
      rms = { ok: false, error: err.message };
    }
    // Remember the outcome on the row, so a failed post can be found and retried later
    // (the "RMS not updated" badge on the PA/PIP tracking screen reads this).
    try {
      if (ins.rowsAffected > 0 && ins.lastInsertRowid != null) {
        await db.execute({
          sql: 'UPDATE pip_status SET rms_status = ?, rms_error = ?, rms_posted_at = ? WHERE id = ?',
          args: [rms.ok ? 'posted' : 'failed', rms.ok ? null : String(rms.error).slice(0, 500), new Date().toISOString(), Number(ins.lastInsertRowid)],
        });
      }
    } catch (err) {
      console.error(`could not store RMS outcome for ${id}:`, err.message);
    }
    return NextResponse.json({ ok: true, threaded: mail.threaded, repliedTo: mail.repliedTo || null, rms });
  } catch (err) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}

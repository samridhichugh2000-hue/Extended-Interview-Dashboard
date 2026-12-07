import { NextResponse } from 'next/server';
import { getDb } from '../../../../lib/db';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Always answers with JSON so the manager sees a real message and can retry (same as the NJ check-in route).
export async function POST(request, ctx) {
  try {
    return await handlePost(request, ctx);
  } catch (err) {
    console.error('Manager PA/PIP feedback submit failed:', err.message);
    return NextResponse.json(
      { ok: false, error: 'We could not save your feedback just now. Nothing was lost on your side — please try again in a few minutes.' },
      { status: 503 },
    );
  }
}

// The token is the manager's ONE link for the week. The body is { answers: [{ employeeId, a1, a2 }] }: every person
// answered in this submission is saved, rated, and confirmed in a single email. People left out stay pending.
async function handlePost(request, { params }) {
  const { token } = params;
  const body = await request.json().catch(() => null);
  const answers = Array.isArray(body?.answers) ? body.answers : [];
  const clean = answers.map((x) => ({ employeeId: String(x?.employeeId || ''), a1: String(x?.a1 || '').trim(), a2: String(x?.a2 || '').trim() }));
  if (!clean.length || clean.some((x) => !x.employeeId || !x.a1 || !x.a2)) {
    return NextResponse.json({ ok: false, error: 'Both answers are required for each person you submit.' }, { status: 400 });
  }

  const { ensureManagerPipTable } = await import('../../../../lib/managerPipFeedback');
  const db = getDb();
  await ensureManagerPipTable(db);
  const rows = (await db.execute({
    sql: `SELECT m.*, e.name, e.team, e.status FROM manager_pip_feedback m JOIN employees e ON e.id = m.employee_id WHERE m.group_token = ?`,
    args: [token],
  })).rows;
  if (!rows.length) return NextResponse.json({ ok: false, error: 'Link not found.' }, { status: 404 });

  const byEmp = new Map(rows.map((r) => [r.employee_id, r]));
  const toSave = [];
  for (const x of clean) {
    const row = byEmp.get(x.employeeId);
    if (!row) return NextResponse.json({ ok: false, error: 'That person is not on this link.' }, { status: 400 });
    if (row.state === 'Received') continue; // already recorded earlier — never overwritten
    if (!toSave.some((s) => s.row.employee_id === x.employeeId)) toSave.push({ row, ...x });
  }
  if (!toSave.length) return NextResponse.json({ ok: false, error: 'This feedback has already been submitted.' }, { status: 409 });

  // Recorded first; a rating or email failure must never lose a manager's answer.
  const now = new Date().toISOString();
  await db.batch(toSave.map((s) => ({
    sql: `UPDATE manager_pip_feedback SET a1 = ?, a2 = ?, received_at = ?, state = 'Received' WHERE id = ? AND state <> 'Received'`,
    args: [s.a1, s.a2, now, s.row.id],
  })), 'write');

  try {
    const { rateManagerPipFeedback } = await import('../../../../lib/rateManagerPipFeedback');
    const { verdictToRating } = await import('../../../../lib/managerPipFeedback');
    const rated = await Promise.allSettled(toSave.map((s) => rateManagerPipFeedback({ q1: s.row.q1, a1: s.a1, q2: s.row.q2, a2: s.a2 })));
    const upd = [];
    rated.forEach((r, i) => {
      if (r.status !== 'fulfilled') { console.error('Manager PA/PIP feedback AI rating failed:', r.reason?.message); return; }
      upd.push({ sql: 'UPDATE manager_pip_feedback SET ai_rating = ?, ai_rating_reason = ? WHERE id = ?', args: [verdictToRating(r.value.verdict), `${r.value.verdict}: ${r.value.reason}`, toSave[i].row.id] });
    });
    if (upd.length) await db.batch(upd, 'write');
  } catch (err) {
    console.error('Manager PA/PIP feedback AI rating failed:', err.message);
  }

  // ONE confirmation to the manager (HR in copy) covering everyone answered in this submission.
  const managerEmail = toSave[0].row.manager_email;
  if (managerEmail) {
    try {
      const { sendMail } = await import('../../../../lib/graphMailer');
      const { confirmationEmailHtml, confirmationSubject, paPipStatusLine } = await import('../../../../lib/managerPipFeedback');
      const ids = toSave.map((s) => s.row.employee_id);
      const pips = (await db.execute({ sql: `SELECT employee_id, type, issued_on, review_by FROM pip_status WHERE employee_id IN (${ids.map(() => '?').join(',')})`, args: ids })).rows;
      const entries = toSave.map((s) => ({
        employeeName: s.row.name,
        team: s.row.team,
        statusLine: paPipStatusLine(s.row.status, pips.filter((p) => p.employee_id === s.row.employee_id)),
        q1: s.row.q1, a1: s.a1, q2: s.row.q2, a2: s.a2,
      }));
      await sendMail({
        to: managerEmail,
        cc: 'HR@koenig-solutions.com',
        subject: confirmationSubject(entries),
        html: confirmationEmailHtml({ managerName: toSave[0].row.manager_name, entries }),
      });
    } catch (err) {
      console.error('Manager PA/PIP feedback confirmation email failed:', err.message);
    }
  }

  return NextResponse.json({ ok: true, saved: toSave.length });
}

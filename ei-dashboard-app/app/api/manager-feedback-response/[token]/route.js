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

async function handlePost(request, { params }) {
  const { token } = params;
  const body = await request.json().catch(() => null);
  const a1 = body?.a1?.trim(), a2 = body?.a2?.trim();
  if (!a1 || !a2) return NextResponse.json({ ok: false, error: 'Both answers are required.' }, { status: 400 });

  const { ensureManagerPipTable } = await import('../../../../lib/managerPipFeedback');
  const db = getDb();
  await ensureManagerPipTable(db);
  const row = (await db.execute({
    sql: `SELECT m.*, e.name, e.email, e.team FROM manager_pip_feedback m JOIN employees e ON e.id = m.employee_id WHERE m.token = ?`,
    args: [token],
  })).rows[0];
  if (!row) return NextResponse.json({ ok: false, error: 'Link not found.' }, { status: 404 });
  if (row.state === 'Received') return NextResponse.json({ ok: false, error: 'This feedback has already been submitted.' }, { status: 409 });

  // Recorded first; a rating failure must never lose the manager's answer.
  await db.execute({
    sql: `UPDATE manager_pip_feedback SET a1 = ?, a2 = ?, received_at = ?, state = 'Received' WHERE token = ?`,
    args: [a1, a2, new Date().toISOString(), token],
  });

  try {
    const { rateManagerPipFeedback } = await import('../../../../lib/rateManagerPipFeedback');
    const { verdictToRating } = await import('../../../../lib/managerPipFeedback');
    const { verdict, reason } = await rateManagerPipFeedback({ q1: row.q1, a1, q2: row.q2, a2 });
    await db.execute({
      sql: 'UPDATE manager_pip_feedback SET ai_rating = ?, ai_rating_reason = ? WHERE token = ?',
      args: [verdictToRating(verdict), `${verdict}: ${reason}`, token],
    });
  } catch (err) {
    console.error('Manager PA/PIP feedback AI rating failed:', err.message);
  }

  return NextResponse.json({ ok: true });
}

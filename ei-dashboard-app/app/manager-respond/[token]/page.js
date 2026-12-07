import { getDb } from '../../../lib/db';
import { ensureManagerPipTable } from '../../../lib/managerPipFeedback';
import ManagerResponseForm from './ManagerResponseForm';

export const dynamic = 'force-dynamic';
export const metadata = { robots: 'noindex' };

const card = {
  maxWidth: 640, margin: '80px auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20,
  background: '#101422', padding: 32, boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)',
};
const note = { fontSize: 13.5, color: '#8A90A8', marginTop: 10, lineHeight: 1.6 };

// ONE link per manager per week: every reportee of that manager the request covered is on this page.
export default async function ManagerRespondPage({ params }) {
  const db = getDb();
  await ensureManagerPipTable(db);
  const rows = (await db.execute({
    sql: `SELECT m.employee_id, m.state, m.q1, m.q2, m.manager_name, e.name FROM manager_pip_feedback m JOIN employees e ON e.id = m.employee_id WHERE m.group_token = ? ORDER BY e.name`,
    args: [params.token],
  })).rows;

  if (!rows.length) {
    return (
      <div style={{ padding: '0 20px' }}><div style={card}>
        <div className="disp" style={{ fontSize: 20, fontWeight: 600 }}>Link not found</div>
        <div style={note}>This link isn't valid. If you followed a link from an email, please check it was copied in full — or reach out to HR.</div>
      </div></div>
    );
  }

  const pending = rows.filter((r) => r.state !== 'Received');
  const done = rows.filter((r) => r.state === 'Received');
  if (!pending.length) {
    return (
      <div style={{ padding: '0 20px' }}><div style={card}>
        <div className="disp" style={{ fontSize: 20, fontWeight: 600, color: '#5EEAD4' }}>Already submitted</div>
        <div style={note}>Thanks — your feedback for {done.map((r) => r.name).join(', ')} has already been recorded.</div>
      </div></div>
    );
  }
  return (
    <div style={{ padding: '0 20px' }}><div style={card}>
      <div className="disp" style={{ fontSize: 20, fontWeight: 600 }}>Weekly PA/PIP feedback</div>
      <div style={note}>
        Hi {rows[0].manager_name || 'there'} — please answer for each person below.
        {done.length ? ` Already recorded: ${done.map((r) => r.name).join(', ')}.` : ''}
      </div>
      <ManagerResponseForm token={params.token} entries={pending.map((r) => ({ employeeId: r.employee_id, name: r.name, q1: r.q1, q2: r.q2 }))} />
    </div></div>
  );
}

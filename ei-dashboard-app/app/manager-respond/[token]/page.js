import { getDb } from '../../../lib/db';
import { ensureManagerPipTable } from '../../../lib/managerPipFeedback';
import ManagerResponseForm from './ManagerResponseForm';

export const dynamic = 'force-dynamic';
export const metadata = { robots: 'noindex' };

const card = {
  maxWidth: 560, margin: '80px auto', border: '1px solid rgba(255,255,255,0.13)', borderRadius: 20,
  background: '#101422', padding: 32, boxShadow: '0 40px 90px -30px rgba(0,0,0,0.8)',
};
const note = { fontSize: 13.5, color: '#8A90A8', marginTop: 10, lineHeight: 1.6 };

export default async function ManagerRespondPage({ params }) {
  const db = getDb();
  await ensureManagerPipTable(db);
  const r = (await db.execute({
    sql: `SELECT m.*, e.name FROM manager_pip_feedback m JOIN employees e ON e.id = m.employee_id WHERE m.token = ?`,
    args: [params.token],
  })).rows[0];

  if (!r) {
    return (
      <div style={{ padding: '0 20px' }}><div style={card}>
        <div className="disp" style={{ fontSize: 20, fontWeight: 600 }}>Link not found</div>
        <div style={note}>This link isn't valid. If you followed a link from an email, please check it was copied in full — or reach out to HR.</div>
      </div></div>
    );
  }
  if (r.state === 'Received') {
    return (
      <div style={{ padding: '0 20px' }}><div style={card}>
        <div className="disp" style={{ fontSize: 20, fontWeight: 600, color: '#5EEAD4' }}>Already submitted</div>
        <div style={note}>Thanks — your feedback on {r.name} for {r.week} has already been recorded.</div>
      </div></div>
    );
  }
  return (
    <div style={{ padding: '0 20px' }}><div style={card}>
      <div className="disp" style={{ fontSize: 20, fontWeight: 600 }}>Weekly PA/PIP feedback — {r.name}</div>
      <div style={note}>{r.week}. Your latest answer is used as {r.name}'s manager-feedback input in the EI Index.</div>
      <ManagerResponseForm token={params.token} q1={r.q1} q2={r.q2} />
    </div></div>
  );
}

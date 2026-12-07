'use client';
import { useState } from 'react';

const fieldStyle = {
  width: '100%', minHeight: 70, marginTop: 8, background: 'rgba(255,255,255,0.03)',
  border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, padding: '10px 12px',
  color: '#E8EAF2', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.5, resize: 'vertical',
};

// One block per reportee. Submitting sends every person whose block is filled in; a person left completely blank
// stays pending on the same link, so the manager can come back to them.
export default function ManagerResponseForm({ token, entries }) {
  const [a, setA] = useState(() => Object.fromEntries(entries.map((e) => [e.employeeId, { a1: '', a2: '' }])));
  const [state, setState] = useState('idle'); // idle | submitting | done | error
  const [error, setError] = useState('');
  const [count, setCount] = useState(0);
  const set = (id, k, v) => setA((p) => ({ ...p, [id]: { ...p[id], [k]: v } }));

  async function submit() {
    const answers = [];
    for (const e of entries) {
      const x = a[e.employeeId];
      const a1 = x.a1.trim(), a2 = x.a2.trim();
      if (!a1 && !a2) continue;
      if (!a1 || !a2) { setError(`Please answer both questions for ${e.name}, or leave both blank to answer later.`); return; }
      answers.push({ employeeId: e.employeeId, a1, a2 });
    }
    if (!answers.length) { setError('Please answer the questions for at least one person before submitting.'); return; }
    setError('');
    setState('submitting');
    try {
      const res = await fetch(`/api/manager-feedback-response/${token}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answers }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || 'We could not save your feedback just now. Please try again in a few minutes.');
      setCount(answers.length);
      setState('done');
    } catch (err) {
      setError(err.message);
      setState('error');
    }
  }

  if (state === 'done') {
    const left = entries.length - count;
    return (
      <div style={{ marginTop: 20, fontSize: 14, color: '#5EEAD4', lineHeight: 1.6 }}>
        Thanks — your feedback for {count} {count === 1 ? 'person' : 'people'} has been recorded. A confirmation email is on its way.
        {left > 0 ? <div style={{ color: '#8A90A8', marginTop: 8 }}>{left} {left === 1 ? 'person is' : 'people are'} still pending — open the same link again to answer.</div> : null}
      </div>
    );
  }

  return (
    <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 22 }}>
      {entries.map((e) => (
        <div key={e.employeeId} style={{ borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: 16 }}>
          <div className="disp" style={{ fontSize: 16, fontWeight: 600 }}>{e.name}</div>
          {[['a1', e.q1], ['a2', e.q2]].map(([k, q]) => (
            <div key={k} style={{ marginTop: 12 }}>
              <div className="mono" style={{ fontSize: 14, color: '#6366F1' }}>{q}</div>
              <textarea style={fieldStyle} value={a[e.employeeId][k]} onChange={(ev) => set(e.employeeId, k, ev.target.value)} disabled={state === 'submitting'} />
            </div>
          ))}
        </div>
      ))}
      {error && <div style={{ fontSize: 12.5, color: '#F87171' }}>{error}</div>}
      <button type="button" onClick={submit} disabled={state === 'submitting'}
        style={{ alignSelf: 'flex-start', border: 'none', font: 'inherit', cursor: state === 'submitting' ? 'default' : 'pointer', opacity: state === 'submitting' ? 0.6 : 1, background: '#6366F1', color: '#fff', fontWeight: 600, fontSize: 13.5, borderRadius: 8, padding: '10px 20px' }}>
        {state === 'submitting' ? 'Submitting…' : 'Submit feedback'}
      </button>
    </div>
  );
}

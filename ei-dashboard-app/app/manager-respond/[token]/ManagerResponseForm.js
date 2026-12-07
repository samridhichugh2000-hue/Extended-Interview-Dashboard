'use client';
import { useState } from 'react';

const fieldStyle = {
  width: '100%', minHeight: 80, marginTop: 8, background: 'rgba(255,255,255,0.03)',
  border: '1px solid rgba(255,255,255,0.12)', borderRadius: 10, padding: '10px 12px',
  color: '#E8EAF2', fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.5, resize: 'vertical',
};

export default function ManagerResponseForm({ token, q1, q2 }) {
  const [a, setA] = useState({ a1: '', a2: '' });
  const [state, setState] = useState('idle'); // idle | submitting | done | error
  const [error, setError] = useState('');

  async function submit() {
    if (!a.a1.trim() || !a.a2.trim()) { setError('Please answer both questions before submitting.'); return; }
    setError('');
    setState('submitting');
    try {
      const res = await fetch(`/api/manager-feedback-response/${token}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ a1: a.a1.trim(), a2: a.a2.trim() }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.ok) throw new Error(json.error || 'We could not save your feedback just now. Please try again in a few minutes.');
      setState('done');
    } catch (err) {
      setError(err.message);
      setState('error');
    }
  }

  if (state === 'done') {
    return <div style={{ marginTop: 20, fontSize: 14, color: '#5EEAD4' }}>Thanks — your feedback has been recorded.</div>;
  }

  return (
    <div style={{ marginTop: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {[['a1', q1], ['a2', q2]].map(([k, q]) => (
        <div key={k}>
          <div className="mono" style={{ fontSize: 14, color: '#6366F1' }}>{q}</div>
          <textarea style={fieldStyle} value={a[k]} onChange={(e) => setA({ ...a, [k]: e.target.value })} disabled={state === 'submitting'} />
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

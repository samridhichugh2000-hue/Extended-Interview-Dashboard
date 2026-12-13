// Daily leave sync + the "on leave all week" test used by the Friday shoddy run.
//
// Every day (07:30 IST, before the 9 AM weekly check-ins) each active employee of the teams that get weekly check-ins is read from
// Koenig's "Get Employee Leave Details" API (apikey 237). Two things are kept:
//   - maternity_leaves  (lib/maternityLeave.js): approved maternity leave. Anyone on it is left out of the weekly check-ins,
//     the manager PA/PIP requests and the shoddy run.
//   - employee_leaves: that person's recent approved leave, so the shoddy run can fall back on it if the live call fails.
// Only rows that changed are written.
import { getDb } from './db.js';

const BASE_TEAMS = ['Sales', 'Trainer', 'PT Team', 'FM Team', 'Recruitment Team'];
const NOT_LEAVE = /^(Work From Home|Travel|Conference|Out Of Office)$/i;
const ymd = (v) => String(v || '').slice(0, 10);

export function leaveCreds(e = process.env) {
  return { userName: e.KOENIG_LEAVE_API_USERNAME || e.LEAVE_USER, userPassword: e.KOENIG_LEAVE_API_PASSWORD || e.LEAVE_PASS, userRole: e.KOENIG_LEAVE_API_ROLE || 'Get Employee Leave Details' };
}

// Raw API rows -> the compact records we keep: approved, full-day, real leave only (never WFH/travel/half days).
export function compactLeaves(rows) {
  return (rows || [])
    // Maternity leave counts as soon as it is applied for: Koenig can leave it "In Process" for months (Priya Singh, Shipra Jaiswal), so it is kept too.
    .filter((r) => (r.leave_status === 'Approved' || (/in\s*process/i.test(r.leave_status || '') && /matern/i.test(r.leave_type || ''))) && !/half/i.test(r.leave_type || '') && !NOT_LEAVE.test(r.leave_type || ''))
    .map((r) => ({ from: ymd(r.from_date), to: ymd(r.to_date), type: r.leave_type || '' }))
    .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(r.from) && /^\d{4}-\d{2}-\d{2}$/.test(r.to) && r.to >= r.from);
}

export const maternityOf = (leaves) => leaves.filter((l) => /matern/i.test(l.type)).map((l) => ({ from: l.from, to: l.to }));

// The Monday-to-Friday dates (YYYY-MM-DD) of the ISO week that contains `day`.
export function weekdaysOf(day) {
  const d = new Date(`${day}T00:00:00Z`);
  const mon = new Date(d.getTime() - ((d.getUTCDay() + 6) % 7) * 864e5);
  return Array.from({ length: 5 }, (_, i) => new Date(mon.getTime() + i * 864e5).toISOString().slice(0, 10));
}

// True when approved leave covers EVERY day Monday-Friday of that week (several leaves may add up).
export function onLeaveAllWeek(leaves, days) {
  return days.every((d) => leaves.some((l) => l.from <= d && d <= l.to));
}

async function ensureTable(db) {
  await db.execute('CREATE TABLE IF NOT EXISTS employee_leaves (employee_id TEXT PRIMARY KEY, leaves_json TEXT NOT NULL, synced_at TEXT NOT NULL)');
}

export async function fetchLeaves(empId, token) {
  const { koenigCall } = await import('./lowActivity.js');
  return compactLeaves(await koenigCall(237, token, { emp_code: String(empId).replace(/\D/g, '') }, 30000));
}

export async function leaveApiToken() {
  const { leaveToken } = await import('./lowActivity.js');
  return leaveToken(leaveCreds());
}

// Last-known leaves from the daily sync (Map id -> leaves), for when the live call fails.
export async function storedLeaves(db, ids) {
  await ensureTable(db);
  const out = new Map();
  if (!ids.length) return out;
  const rows = (await db.execute({ sql: `SELECT employee_id, leaves_json FROM employee_leaves WHERE employee_id IN (${ids.map(() => '?').join(',')})`, args: ids })).rows;
  for (const r of rows) { try { out.set(r.employee_id, JSON.parse(r.leaves_json)); } catch { /* ignore */ } }
  return out;
}

export async function syncLeaveStatus() {
  const db = getDb();
  await ensureTable(db);
  const emps = (await db.execute({ sql: `SELECT id FROM employees WHERE active = 1 AND (dor IS NULL OR dor = '') AND team IN (${BASE_TEAMS.map(() => '?').join(',')})`, args: BASE_TEAMS })).rows.map((r) => r.id);
  const token = await leaveApiToken();
  const keepFrom = new Date(Date.now() - 120 * 864e5).toISOString().slice(0, 10); // only recent / future leave is kept
  const have = new Map((await db.execute('SELECT employee_id, leaves_json FROM employee_leaves')).rows.map((r) => [r.employee_id, r.leaves_json]));
  const maternityEntries = [], writes = [];
  let ix = 0, failed = 0;
  const now = new Date().toISOString();
  async function worker() {
    while (ix < emps.length) {
      const id = emps[ix++];
      try {
        const all = await fetchLeaves(id, token);
        maternityEntries.push({ id, leaves: maternityOf(all) });
        const json = JSON.stringify(all.filter((l) => l.to >= keepFrom).sort((a, b) => a.from.localeCompare(b.from)));
        if (have.get(id) !== json) writes.push({ sql: 'INSERT OR REPLACE INTO employee_leaves (employee_id, leaves_json, synced_at) VALUES (?, ?, ?)', args: [id, json, now] });
      } catch { failed++; }
    }
  }
  await Promise.all(Array.from({ length: 6 }, worker));
  for (let i = 0; i < writes.length; i += 100) await db.batch(writes.slice(i, i + 100), 'write');
  const { recordMaternity } = await import('./maternityLeave.js');
  const matChanges = await recordMaternity(db, maternityEntries); // only employees whose leave list was read successfully
  if (failed > emps.length / 2) throw new Error(`Leave sync: ${failed} of ${emps.length} leave lookups failed`);
  return { message: `Leave sync: ${emps.length - failed} of ${emps.length} employees read, ${writes.length} leave records changed, ${matChanges} maternity records changed${failed ? `, ${failed} lookups failed (kept last-known)` : ''}.` };
}

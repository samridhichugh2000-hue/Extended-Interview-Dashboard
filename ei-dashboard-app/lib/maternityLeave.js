// Employees on approved maternity leave are left out of the weekly check-ins (new joiners,
// PA/PIP, extra list) and cannot be issued a PA/PIP from the dashboard until they are back.
//
// The leave is recorded once, with its start and end date, in maternity_leaves. Exclusion is then
// a plain date comparison against that record — no Koenig call at check-in time. The record is
// written by the low-activity sync (lib/lowActivity.js), which already reads every employee's
// leave list, so finding it costs no extra API calls and a cancelled or changed leave is
// corrected on the next run.

async function ensureTable(db) {
  await db.execute('CREATE TABLE IF NOT EXISTS maternity_leaves (employee_id TEXT PRIMARY KEY, start_date TEXT NOT NULL, end_date TEXT NOT NULL, recorded_at TEXT NOT NULL)');
}

const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);

// Ids whose maternity leave covers `day` (YYYY-MM-DD, default today IST). Inclusive of both dates.
export async function onMaternityIds(db, day = istToday()) {
  await ensureTable(db);
  const rows = (await db.execute({ sql: 'SELECT employee_id FROM maternity_leaves WHERE start_date <= ? AND end_date >= ?', args: [day, day] })).rows;
  return new Set(rows.map((r) => r.employee_id));
}

export async function isOnMaternity(db, id, day) {
  return (await onMaternityIds(db, day)).has(id);
}

// entries: [{ id, leaves: [{from, to}] }] for employees whose leave list was read successfully.
// One record per employee (the leave that ends last); an employee with none has any old record removed.
export async function recordMaternity(db, entries) {
  await ensureTable(db);
  const now = new Date().toISOString();
  // Write only what changed (a handful of rows), never one statement per employee per run.
  const have = new Map((await db.execute('SELECT employee_id, start_date, end_date FROM maternity_leaves')).rows.map((r) => [r.employee_id, `${r.start_date}|${r.end_date}`]));
  const stmts = [];
  for (const { id, leaves } of entries) {
    if (!leaves?.length) { if (have.has(id)) stmts.push({ sql: 'DELETE FROM maternity_leaves WHERE employee_id = ?', args: [id] }); continue; }
    const last = [...leaves].sort((a, b) => b.to.localeCompare(a.to))[0];
    if (have.get(id) === `${last.from}|${last.to}`) continue;
    stmts.push({ sql: 'INSERT OR REPLACE INTO maternity_leaves (employee_id, start_date, end_date, recorded_at) VALUES (?, ?, ?, ?)', args: [id, last.from, last.to, now] });
  }
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100), 'write');
  return stmts.length;
}

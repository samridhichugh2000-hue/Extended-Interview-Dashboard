// Stores the prediction Worry Index (the score and level the weekly prediction reports use) per Trainer / Sales person,
// so the dashboard can show it without recomputing (the Sales side needs a Koenig CSM-usage call). Written by the
// Monday New PA Algo check and by the weekly prediction report; read by getEmployees (lib/queries.js).
export async function ensurePredictionTable(db) {
  await db.execute(`CREATE TABLE IF NOT EXISTS wi_prediction (
    emp_id TEXT PRIMARY KEY, team TEXT NOT NULL, score REAL NOT NULL, level TEXT NOT NULL, breakdown TEXT, computed_at TEXT NOT NULL)`);
}

export async function loadPredictionMap(db) {
  try {
    const res = await db.execute('SELECT emp_id, team, score, level, breakdown, computed_at FROM wi_prediction');
    return new Map(res.rows.map((r) => [r.emp_id, { team: r.team, score: Number(r.score), level: r.level, breakdown: r.breakdown || '', computedAt: r.computed_at }]));
  } catch { return new Map(); }
}

// rows: from predictionRows(data) in lib/predictionReports.js. prune = drop people no longer in the set (only for the full pool).
export async function savePredictions(db, rows, { prune = false, now = new Date() } = {}) {
  await ensurePredictionTable(db);
  const at = now.toISOString();
  const stmts = rows.map((r) => ({
    sql: 'INSERT OR REPLACE INTO wi_prediction (emp_id, team, score, level, breakdown, computed_at) VALUES (?,?,?,?,?,?)',
    args: [r.id, r.team, r.score, r.level, r.breakdown, at],
  }));
  if (prune) stmts.push({ sql: `DELETE FROM wi_prediction WHERE computed_at <> ?`, args: [at] });
  if (stmts.length) await db.batch(stmts, 'write');
  return { saved: rows.length };
}

// NEW PA ALGO — the PA -> PIP -> ATL ladder (HR goal document). Separate from the old PA Algo (lib/paAlgo.js, pip_status) — own table, own logic.
//
// "Needs Review" is not a stage: it is the total of everyone who should be at PA, PIP or ATL. Each person under review gets a SUGGESTED stage (PA, PIP or ATL).
// A "check" is a weekly run of the New PA Algo conditions. Checks in a row decide the ladder, and the salary line decides how fast (goal document):
//
//                        Suggested PA   Suggested PIP   Suggested ATL
//   under 1.25 lakh      check 1        check 6          check 10
//   1.25 lakh and above  check 1        check 3          check 5
//
// A check where the person is OK clears them (improvement). On top of the ladder, the person's existing PA / PIP records from RMS (pip_status, the Koenig
// API feed) are used — "no improvement after PA means PIP, no improvement after PIP means ATL":
//   active PA + still under review  -> at least Suggested PIP (the PA is shown struck through)
//   active PIP + still under review -> at least Suggested ATL (the PIP is shown struck through)
//   a PIP closed within the last 12 months + under review again -> at least Suggested PIP (declined after removal: straight back to PIP)
//   active PIP + OK now (improving)  -> "suggest PIP -> PA" step back
// Nothing here issues anything: no email, no status in the old PA/PIP tables. It only labels who is at which stage on the New PA Algo tab and reports.
import { newPaAlgoCondition1Rows, newPaAlgoCondition2Rows, newPaAlgoCondition3Rows, newPaAlgoCondition4Rows, newPaAlgoSalesRows, salaryInr, SALARY_LINE } from './newPaAlgo.js';
import { maternityNow, loadMaternityFromDb } from './maternity.js';
import { lowActivityDays } from './data.js';

export const LADDER = { standard: { pa: 1, pip: 6, atl: 10 }, fast: { pa: 1, pip: 3, atl: 5 } };
export const STAGE_LABEL = { pa: 'Suggested PA', pip: 'Suggested PIP', atl: 'Suggested ATL' };
const ORDER = ['pa', 'pip', 'atl'];
const MIN_DAYS_BETWEEN_CHECKS = 6; // running the check twice in one week counts once

export const paceFor = (e) => { const { inr } = salaryInr(e); return inr != null && inr >= SALARY_LINE ? 'fast' : 'standard'; };

// checks = consecutive checks flagged (>=1)
export function stageFor(checks, pace) {
  const L = LADDER[pace] || LADDER.standard;
  const c = Math.max(checks || 0, 1); // under review but no check recorded yet counts as the first check
  return c >= L.atl ? 'atl' : c >= L.pip ? 'pip' : 'pa';
}
export function nextStep(checks, pace) {
  const L = LADDER[pace] || LADDER.standard; const c = Math.max(checks || 0, 1);
  const st = stageFor(c, pace); const nxt = ORDER[ORDER.indexOf(st) + 1];
  if (!nxt) return null;
  return { stage: nxt, label: STAGE_LABEL[nxt], inChecks: Math.max(1, L[nxt] - c) };
}

// Existing PA / PIP records (RMS feed, employee.pipHistory = [{ type, issuedOn, reviewBy, isActive }]).
const parseD = (v) => { const d = v ? new Date(v) : null; return d && !isNaN(d) ? d : null; };
export function recordFloor(history, now = new Date()) {
  // Only records issued in the last 2 years count; older ones are ignored.
  const twoYearsAgo = now.getTime() - 730 * 86400000;
  const h = (history || []).filter((x) => x && (x.type === 'PA' || x.type === 'PIP') && (parseD(x.issuedOn)?.getTime() ?? 0) >= twoYearsAgo);
  const active = h.filter((x) => x.isActive);
  const pip = active.find((x) => x.type === 'PIP'); if (pip) return { stage: 'atl', from: 'PIP', since: pip.issuedOn, active: true };
  const pa = active.find((x) => x.type === 'PA'); if (pa) return { stage: 'pip', from: 'PA', since: pa.issuedOn, active: true };
  const yearAgo = now.getTime() - 365 * 86400000;
  const closed = h.filter((x) => x.type === 'PIP' && !x.isActive && (parseD(x.issuedOn)?.getTime() ?? 0) >= yearAgo)[0];
  if (closed) return { stage: 'pip', from: 'PIP', since: closed.issuedOn, active: false };
  return null;
}
export const hasActivePip = (history) => (history || []).some((x) => x && x.type === 'PIP' && x.isActive && (parseD(x.issuedOn)?.getTime() ?? 0) >= Date.now() - 730 * 86400000);

let tableReady = false;
export async function ensureStageTable(db) {
  if (tableReady) return;
  await db.execute(`CREATE TABLE IF NOT EXISTS new_pa_algo_state (
    track TEXT NOT NULL, emp_id TEXT NOT NULL, checks INTEGER NOT NULL, flagged_since TEXT NOT NULL, last_checked TEXT NOT NULL,
    stage TEXT NOT NULL, stage_since TEXT NOT NULL, PRIMARY KEY (track, emp_id))`);
  // EI Index (the prediction report's Worry Index level) is refreshed by the weekly check — too heavy to compute on every page load.
  for (const col of ['ei_level TEXT', 'ei_score REAL', 'ei_at TEXT']) await db.execute(`ALTER TABLE new_pa_algo_state ADD COLUMN ${col}`).catch(() => {});
  tableReady = true;
}
export async function loadStageState(db) {
  await loadMaternityFromDb(db);
  try { await ensureStageTable(db); } catch { return new Map(); }
  const res = await db.execute('SELECT track, emp_id, checks, flagged_since, last_checked, stage, stage_since, ei_level, ei_score, ei_at FROM new_pa_algo_state');
  return new Map(res.rows.map((r) => [`${r.track}:${r.emp_id}`, { checks: Number(r.checks), since: r.flagged_since, lastChecked: r.last_checked, stage: r.stage, stageSince: r.stage_since, eiLevel: r.ei_level || null, eiScore: r.ei_score == null ? null : Number(r.ei_score), eiAt: r.ei_at || null }]));
}

// ---- Evidence used to judge (HR goal document: mailbox activity of the CSM, EI Index) ----
// Mailbox (Sales only): share of working days in the last 30 days with no email sent (the Worry Index's low-email-activity data).
//   70%+ idle = low activity (supports action) · under 50% idle = healthy · in between = moderate.
// EI Index: the prediction report's level for the person (High concern / Watch / OK), refreshed weekly by the check.
// Judgement: signals for = low mailbox activity, EI High concern; signals against = healthy mailbox, EI OK.
// A ladder escalation beyond Suggested PA (the weekly-checks ladder, NOT an existing PA/PIP record) is held at Suggested PA when BOTH signals are against.
export function mailboxEvidence(emp, now = new Date()) {
  // The email feed was incomplete before 19 Nov 2026 (almost everyone shows as idle), so never look back past it.
  const since = new Date(Math.max(now.getTime() - 30 * 86400000, Date.parse('2026-11-19T00:00:00Z')));
  const r = lowActivityDays(emp, 'email', since, now);
  if (!r || !r.total || r.total < 5) return null;
  const pct = Math.round((r.flagged / r.total) * 100);
  return { flagged: r.flagged, total: r.total, pct, from: r.startDay, level: pct >= 70 ? 'low' : pct < 50 ? 'healthy' : 'moderate' };
}
function judge(mail, ei) {
  const forN = (mail?.level === 'low' ? 1 : 0) + (ei === 'High concern' ? 1 : 0);
  const againstN = (mail?.level === 'healthy' ? 1 : 0) + (ei === 'OK' ? 1 : 0);
  const known = (mail ? 1 : 0) + (ei && ei !== 'No score' ? 1 : 0);
  return { forN, againstN, label: !known ? 'No supporting data' : forN > againstN ? 'Supported by activity / EI Index' : againstN > forN ? 'Not supported by activity / EI Index' : 'Mixed evidence' };
}

// Adds stage fields to the rows of one track (read-only). Under review -> suggested stage; OK with an active PIP -> step-back suggestion.
export function attachStages(rows, state, track, empById, now = new Date()) {
  return rows.map((r) => {
    const emp = empById.get(r.id) || {};
    if (r.status !== 'fired') return hasActivePip(emp.pipHistory) && r.status === 'clear' ? { ...r, stepBack: 'pa' } : r;
    const st = state.get(`${track}:${r.id}`);
    const pace = paceFor(emp);
    const checks = st?.checks || 0;
    const mail = track === 'sales' ? mailboxEvidence(emp, now) : null;
    const ei = st?.eiLevel || null;
    const j = judge(mail, ei);
    let ladder = stageFor(checks, pace);
    const held = track === 'sales' && ladder !== 'pa' && mail?.level === 'healthy' && ei === 'OK';
    const ladderUsed = held ? 'pa' : ladder;
    const floor = recordFloor(emp.pipHistory);
    const stage = floor && ORDER.indexOf(floor.stage) > ORDER.indexOf(ladderUsed) ? floor.stage : ladderUsed;
    return { ...r, stage, stageLabel: STAGE_LABEL[stage], ladderStage: ladder, held, checks, flaggedSince: st?.since || null, stageSince: st?.stageSince || null, pace, nextStep: nextStep(checks, pace),
      record: floor ? { from: floor.from, since: floor.since, active: floor.active } : null,
      evidence: { mailTracked: track === 'sales', mail, ei: ei ? { level: ei, score: st?.eiScore ?? null, at: st?.eiAt || null } : null, judgement: j.label } };
  });
}

// The weekly check. Writes only the rows that change. dryRun: computes and returns the plan without touching the DB.
export async function runNewPaAlgoCheck({ db, employees, leadQuality, today = new Date(Date.now() + 5.5 * 3600000).toISOString().slice(0, 10), dryRun = false, withEi = true }) {
  await loadMaternityFromDb(db);
  const byId = new Map(employees.map((e) => [e.id, e]));
  const trainerFired = new Set(); const trainerSeen = new Set();
  for (const f of [newPaAlgoCondition1Rows, newPaAlgoCondition2Rows, newPaAlgoCondition3Rows, newPaAlgoCondition4Rows]) {
    for (const r of f(employees)) { trainerSeen.add(r.id); if (r.status === 'fired') trainerFired.add(r.id); }
  }
  const salesRows = newPaAlgoSalesRows(employees, leadQuality);
  const salesSeen = new Set(salesRows.map((r) => r.id)); const salesFired = new Set(salesRows.filter((r) => r.status === 'fired').map((r) => r.id));
  const tracks = { trainer: { fired: trainerFired, seen: trainerSeen }, sales: { fired: salesFired, seen: salesSeen } };

  const state = dryRun ? await loadStageState(db).catch(() => new Map()) : await loadStageState(db);
  const plan = { insert: [], update: [], clear: [], skipped: 0, paused: 0 };
  const dayDiff = (a, b) => Math.round((new Date(a) - new Date(b)) / 86400000);
  for (const [track, { fired, seen }] of Object.entries(tracks)) {
    // existing rows: cleared when the person is OK, or no longer assessed (resigned, ATM, ...); kept untouched while on maternity leave
    for (const [key, st] of state) {
      if (!key.startsWith(track + ':')) continue;
      const id = key.slice(track.length + 1);
      if (maternityNow(id)) { plan.paused++; continue; }
      if (!seen.has(id) || !fired.has(id)) plan.clear.push({ track, id, from: st.stage, checks: st.checks });
    }
    for (const id of fired) {
      if (maternityNow(id)) continue;
      const pace = paceFor(byId.get(id) || {});
      const st = state.get(`${track}:${id}`);
      if (!st) { plan.insert.push({ track, id, checks: 1, stage: stageFor(1, pace), since: today }); continue; }
      if (dayDiff(today, st.lastChecked) < MIN_DAYS_BETWEEN_CHECKS) { plan.skipped++; continue; }
      const checks = st.checks + 1, stage = stageFor(checks, pace);
      plan.update.push({ track, id, checks, stage, from: st.stage, stageSince: stage !== st.stage ? today : st.stageSince });
    }
  }
  if (!dryRun) {
    const stmts = [];
    for (const x of plan.insert) stmts.push({ sql: 'INSERT OR REPLACE INTO new_pa_algo_state (track, emp_id, checks, flagged_since, last_checked, stage, stage_since) VALUES (?,?,?,?,?,?,?)', args: [x.track, x.id, x.checks, x.since, today, x.stage, today] });
    for (const x of plan.update) stmts.push({ sql: 'UPDATE new_pa_algo_state SET checks = ?, last_checked = ?, stage = ?, stage_since = ? WHERE track = ? AND emp_id = ?', args: [x.checks, today, x.stage, x.stageSince, x.track, x.id] });
    for (const x of plan.clear) stmts.push({ sql: 'DELETE FROM new_pa_algo_state WHERE track = ? AND emp_id = ?', args: [x.track, x.id] });
    if (stmts.length) await db.batch(stmts, 'write');
  }
  // EI Index refresh for everyone under review (one Koenig CSM-usage call pair for the Sales pool; the rest is local).
  let eiRefreshed = 0;
  if (withEi) {
    try {
      const { buildReportData } = await import('./predictionReports.js');
      const { predictionRows } = await import('./predictionReports.js');
      const data = await buildReportData({ employees, includeMl: true });
      if (!dryRun) { const { savePredictions } = await import('./wiPredictionStore.js'); await savePredictions(db, predictionRows(data), { prune: true }); }
      const lvl = new Map();
      for (const [team, track] of [['Trainer', 'trainer'], ['Sales', 'sales']]) for (const p of data[team]?.people || []) lvl.set(`${track}:${p.e.id}`, { level: p.level, wi: p.sc?.wi ?? null });
      const upd = [];
      for (const [track, { fired }] of Object.entries(tracks)) for (const id of fired) { const v = lvl.get(`${track}:${id}`); if (v && !maternityNow(id)) upd.push({ sql: 'UPDATE new_pa_algo_state SET ei_level = ?, ei_score = ?, ei_at = ? WHERE track = ? AND emp_id = ?', args: [v.level, v.wi, today, track, id] }); }
      eiRefreshed = upd.length;
      if (!dryRun && upd.length) await db.batch(upd, 'write');
    } catch (err) { console.error('New PA Algo EI Index refresh failed:', err.message); }
  }
  const count = (arr, k) => arr.reduce((m, x) => (m[x[k]] = (m[x[k]] || 0) + 1, m), {});
  return { today, dryRun, inserted: plan.insert.length, updated: plan.update.length, cleared: plan.clear.length, skipped: plan.skipped, paused: plan.paused, eiRefreshed, newStages: count([...plan.insert, ...plan.update], 'stage'), message: `New PA Algo check ${today}: ${plan.insert.length} new, ${plan.update.length} advanced, ${plan.cleared || plan.clear.length} cleared, ${plan.skipped} already checked this week, EI Index refreshed for ${eiRefreshed}` };
}

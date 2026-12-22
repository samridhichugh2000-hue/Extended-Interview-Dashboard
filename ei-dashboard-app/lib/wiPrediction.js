// Predicted Worry Index for ONE employee, looked up by email: the suggested (re-weighted) score as it stands today, which the
// prediction reports read forward 30 days, with every parameter checked, the points each gave, and the weight rules behind them.
// Uses the same scoring as the weekly Sales / Trainer prediction reports (lib/predictionReports.js), so the numbers match.
import { getEmployees } from './queries.js';
import { buildReportData, SALES_WEIGHT_ROWS, TRAINER_WEIGHT_ROWS, LEVELS } from './predictionReports.js';

const WEIGHT_ROWS = { Sales: SALES_WEIGHT_ROWS, Trainer: TRAINER_WEIGHT_ROWS };

export async function predictionForEmail(email, { now = new Date() } = {}) {
  const want = String(email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(want)) return { status: 400, body: { error: 'emailID must be a valid email address' } };

  const all = await getEmployees();
  const e = all.find((x) => String(x.email || '').trim().toLowerCase() === want);
  if (!e) return { status: 404, body: { error: 'No employee with this email' } };

  // Only this person is scored (same eligibility, scoring and CSM Dashboard usage lookup as the reports).
  const data = await buildReportData({ now, employees: [e] });
  const team = ['Sales', 'Trainer'].find((t) => [...data[t].fired, ...data[t].notOn].some((p) => p.e.id === e.id));
  if (!team) {
    return { status: 422, body: { error: 'Not covered by the prediction', employeeId: e.id, name: e.name, reason: 'Only active Sales/CSM and Trainer employees (not ASMs/ATMs, not resigned) are scored.' } };
  }
  const p = [...data[team].fired, ...data[team].notOn].find((x) => x.e.id === e.id);
  const sc = p.sc;
  const th = LEVELS[team];
  const base = {
    employeeId: e.id, name: e.name, email: e.email, team, manager: e.manager || null,
    asOf: now.toISOString(),
    onPaAlgoToday: p.algo?.status === 'fired',
    levelThresholds: { highConcernAtOrBelow: th.high, watchAtOrBelow: th.watch, note: 'Score above the Watch line = OK' },
    weights: WEIGHT_ROWS[team].map(([signal, dashboardWeight, suggestedWeight]) => ({ signal, dashboardWeight, suggestedWeight })),
  };
  if (sc.noScore) {
    return { status: 200, body: { ...base, predictedWorryIndex: null, level: 'Not scored yet', note: 'In the first (training) month: not scored.', parameters: [] } };
  }
  const parameters = (sc.allParams || [])
    .filter((r) => r.status !== 'Information')
    .map((r) => ({ parameter: r.name, value: r.value || null, points: r.pts, status: r.status }))
    .sort((a, b) => a.points - b.points);
  return {
    status: 200,
    body: {
      ...base,
      predictedWorryIndex: sc.wi,
      level: p.level,
      worryIndexThirtyDaysAgo: p.sc30.noScore ? null : p.sc30.wi,
      dashboardWorryIndex: (e.oldScore ?? e.score) ?? null,
      parameters,
      notes: [
        'predictedWorryIndex = the suggested score today, read forward 30 days (the prediction reports use it the same way).',
        'points = the weight applied to this person for that parameter; status "Set aside" means a credit that was not counted because the hard factors are negative.',
        'weights = the rule behind each signal (dashboard weight vs the weight used in the prediction).',
      ],
    },
  };
}

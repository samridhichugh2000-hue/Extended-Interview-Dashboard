import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { buildReportData } from '../../../lib/predictionReports';
import { getIsoWeek, isPastWednesdayCheckIn } from '../../../lib/weekUtils';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Read-only API for sharing: per Sales / Trainer employee, the last 4 weekly progress emails (received / not received),
// the count of each, and the suggested Worry Index (score, level, and the points the weekly email costs).
// Auth: header `x-api-key` (or ?key=) must equal WEEKLY_STATUS_API_SECRET — a separate secret that can only read this, never trigger syncs.
//   GET /api/wi-weekly-status            all teams
//   GET /api/wi-weekly-status?team=Sales (or Trainer)
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && timingSafeEqual(x, y); };

export async function GET(request) {
  const secret = process.env.WEEKLY_STATUS_API_SECRET;
  const url = new URL(request.url);
  const provided = request.headers.get('x-api-key') || url.searchParams.get('key');
  if (!secret || !same(provided, secret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const teamFilter = (url.searchParams.get('team') || '').toLowerCase();
  const data = await buildReportData({ now: new Date() });
  const fourWeeksAgo = getIsoWeek(new Date(Date.now() - 21 * 86400000)); // this ISO week + the 3 before it
  const currentWeek = getIsoWeek(new Date());

  const rows = [];
  for (const team of ['Sales', 'Trainer']) {
    if (teamFilter && teamFilter !== team.toLowerCase()) continue;
    const seen = new Set();
    for (const p of [...data[team].fired, ...data[team].notOn]) {
      if (seen.has(p.e.id)) continue;
      seen.add(p.e.id);
      const weeks = (p.e.weeks || [])
        .filter((w) => w.week && w.week >= fourWeeksAgo)
        .sort((a, b) => (a.week < b.week ? -1 : 1))
        .map((w) => {
          if (w.state === 'Received') return { week: w.week, status: 'Received', receivedAt: w.receivedAt || null };
          if (w.week === currentWeek && !isPastWednesdayCheckIn(w.week)) return { week: w.week, status: 'Pending', receivedAt: null };
          return { week: w.week, status: 'Not received', receivedAt: null };
        });
      const emailPart = p.sc.noScore ? null : (p.sc.display || []).find((x) => /Weekly email not received/.test(x.label));
      rows.push({
        employeeId: p.e.id,
        name: p.e.name,
        team,
        manager: p.e.manager || null,
        weeksLast4: weeks,
        receivedCount: weeks.filter((w) => w.status === 'Received').length,
        notReceivedCount: weeks.filter((w) => w.status === 'Not received').length,
        suggestedWi: p.sc.noScore ? null : p.sc.wi,
        suggestedLevel: p.level,
        weeklyEmailPoints: emailPart ? emailPart.pts : 0,
        scoreBreakdown: p.sc.noScore ? null : (p.sc.display || []).map((x) => ({ signal: x.label, points: x.pts })),
      });
    }
  }
  return NextResponse.json({ generatedAt: new Date().toISOString(), note: 'Suggested Worry Index (re-weighted). Weekly email: -10 per calendar month with a missed weekly report in the last 4 weeks. Levels: Sales High concern <= -9, Watch <= -6; Trainer High concern <= -9, Watch <= -4.', count: rows.length, employees: rows });
}

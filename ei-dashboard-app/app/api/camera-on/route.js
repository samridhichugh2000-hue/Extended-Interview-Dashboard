import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { getDb } from '../../../lib/db';
import { VIDEO_MIN_ATTEND_SECONDS, videoWindowStart } from '../../../lib/videoRules';

export const dynamic = 'force-dynamic';

// Read-only API for sharing: % of Teams meetings with the camera on, per employee.
// Same rules as the dashboard's camera-on column: Teams group meetings in the trailing
// 6 calendar months, attended for at least 2 minutes (lib/videoRules.js).
// Auth: header `x-api-key` (or ?key=) must equal CAMERA_ON_API_SECRET — a separate
// secret that can only read this.
//   GET /api/camera-on?empCode=4882          employee code
//   GET /api/camera-on?employeeId=EMP4882    employee ID (either param takes either form)
//   GET /api/camera-on?empCode=4882,EMP4883  several at once (comma-separated)
//   GET /api/camera-on?all=1                 every active employee (summary). Page with &limit=N&offset=M (default limit 5000;
//                                            with detail=calls default 200). The reply carries total and nextOffset.
//   Every reply carries `sync` (status and time of the last daily camera-on sync) and, per employee,
//   lastSyncedAt / lastMeetingAt.
//   add &detail=calls to also get each qualifying meeting: callRecordId, title, organizer, start, end,
//   attendedSeconds, cameraOn (yes/no only: how long the camera was on is not recorded).
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && timingSafeEqual(x, y); };

// "4882", "emp4882", "EMP4882" -> "EMP4882"
const toEmployeeId = (raw) => {
  const s = String(raw).trim().toUpperCase();
  if (!s) return null;
  return /^\d+$/.test(s) ? `EMP${s}` : s;
};

export async function GET(request) {
  const secret = process.env.CAMERA_ON_API_SECRET;
  const url = new URL(request.url);
  const provided = request.headers.get('x-api-key') || url.searchParams.get('key');
  if (!secret || !same(provided, secret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const db = getDb();
  const withCalls = url.searchParams.get('detail') === 'calls';
  const all = url.searchParams.get('all') === '1';
  let ids, paging = null;
  if (all) {
    const limit = Math.min(5000, Math.max(1, parseInt(url.searchParams.get('limit'), 10) || (withCalls ? 200 : 5000)));
    const offset = Math.max(0, parseInt(url.searchParams.get('offset'), 10) || 0);
    const [tot, page] = await Promise.all([
      db.execute('SELECT COUNT(*) AS n FROM employees WHERE active = 1'),
      db.execute({ sql: 'SELECT id FROM employees WHERE active = 1 ORDER BY id LIMIT ? OFFSET ?', args: [limit, offset] }),
    ]);
    ids = page.rows.map((r) => r.id);
    const total = Number(tot.rows[0].n);
    paging = { total, limit, offset, nextOffset: offset + ids.length < total ? offset + ids.length : null };
  } else {
    const raw = [url.searchParams.get('empCode'), url.searchParams.get('employeeId'), url.searchParams.get('id')]
      .filter(Boolean).join(',');
    ids = [...new Set(raw.split(',').map(toEmployeeId).filter(Boolean))];
    if (!ids.length) return NextResponse.json({ error: 'empCode or employeeId required (or all=1)' }, { status: 400 });
    if (ids.length > 500) return NextResponse.json({ error: 'At most 500 employees per call' }, { status: 400 });
  }
  if (!ids.length) return NextResponse.json({ windowStart: videoWindowStart(), minAttendMinutes: VIDEO_MIN_ATTEND_SECONDS / 60, ...paging, results: [] });

  const placeholders = ids.map(() => '?').join(',');
  const windowStart = videoWindowStart();
  const [emps, video, synced, feed] = await Promise.all([
    db.execute({ sql: `SELECT id, name, team FROM employees WHERE id IN (${placeholders})`, args: ids }),
    db.execute({
      sql: `SELECT employee_id, COUNT(*) AS meetings, SUM(camera_on) AS camera_on FROM video_meetings
            WHERE employee_id IN (${placeholders}) AND started_at >= ? AND attended_seconds >= ?
            GROUP BY employee_id`,
      args: [...ids, windowStart, VIDEO_MIN_ATTEND_SECONDS],
    }),
    db.execute({
      sql: `SELECT employee_id, MAX(synced_at) AS last_synced, MAX(started_at) AS last_meeting FROM video_meetings
            WHERE employee_id IN (${placeholders}) GROUP BY employee_id`,
      args: ids,
    }),
    db.execute({ sql: 'SELECT status, message, ran_at, last_ok_at FROM feed_runs WHERE feed = ?', args: ['video'] }).catch(() => ({ rows: [] })),
  ]);
  const syncById = new Map(synced.rows.map((r) => [r.employee_id, r]));
  const f = feed.rows[0];
  const sync = f ? { status: f.status, lastRunAt: f.ran_at, lastSuccessfulRunAt: f.last_ok_at || null, message: f.message || null } : null;
  const callsById = new Map();
  if (withCalls) {
    const calls = await db.execute({
      sql: `SELECT v.employee_id, v.call_record_id, v.started_at, v.ended_at, v.attended_seconds, v.camera_on, i.subject, i.organizer_name
            FROM video_meetings v LEFT JOIN video_meeting_info i ON i.call_record_id = v.call_record_id
            WHERE v.employee_id IN (${placeholders}) AND v.started_at >= ? AND v.attended_seconds >= ?
            ORDER BY v.started_at DESC`,
      args: [...ids, windowStart, VIDEO_MIN_ATTEND_SECONDS],
    });
    for (const c of calls.rows) {
      if (!callsById.has(c.employee_id)) callsById.set(c.employee_id, []);
      callsById.get(c.employee_id).push({
        callRecordId: c.call_record_id, title: c.subject || null, organizer: c.organizer_name || null,
        startedAt: c.started_at, endedAt: c.ended_at || null, attendedSeconds: Number(c.attended_seconds), cameraOn: !!c.camera_on,
      });
    }
  }
  const empById = new Map(emps.rows.map((r) => [r.id, r]));
  const videoById = new Map(video.rows.map((r) => [r.employee_id, r]));

  const results = ids.map((id) => {
    const emp = empById.get(id);
    if (!emp) return { employeeId: id, empCode: id.replace(/^EMP/, ''), found: false, error: 'Employee not found' };
    const v = videoById.get(id);
    const meetings = Number(v?.meetings || 0);
    const cameraOn = Number(v?.camera_on || 0);
    return {
      employeeId: id,
      empCode: id.replace(/^EMP/, ''),
      found: true,
      name: emp.name,
      team: emp.team,
      meetings,
      cameraOnMeetings: cameraOn,
      cameraOnPercent: meetings ? Math.round((cameraOn / meetings) * 1000) / 10 : null, // null = no meetings tracked
      lastSyncedAt: syncById.get(id)?.last_synced || null, // when this person's meetings were last written by the sync (null = none stored yet)
      lastMeetingAt: syncById.get(id)?.last_meeting || null,
      ...(withCalls ? { calls: callsById.get(id) || [] } : {}),
    };
  });

  const meta = { windowStart, minAttendMinutes: VIDEO_MIN_ATTEND_SECONDS / 60, sync }; // sync = status of the daily camera-on feed overall
  // One employee asked for -> a single object; several -> a list.
  if (results.length === 1 && !all) {
    const r = results[0];
    return NextResponse.json({ ...r, ...meta }, { status: r.found ? 200 : 404 });
  }
  return NextResponse.json({ ...meta, ...(paging || {}), results });
}

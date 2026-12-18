// Friday 1 PM IST: report of the manager PA/PIP feedback received this week (requests go out on Monday, see
// lib/managerPipFeedback.js). Lists everyone whose manager answered, with the answers, then
// everyone still pending. Goes to HR@ and EA@ (or `to` for a test).
const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const br = (s) => esc(s).split('\n').join('<br/>');

// WorryIndex = the prediction level (High concern / Watch / OK). "Including Mgr Feedback" never softens it: manager feedback can only
// confirm or worsen the level. Satisfactory = average or above. history = the manager's rated answers for this person, oldest first
// ({ week, rating }), the latest being this week's when answered.
//   High concern + below satisfactory  -> High concern, immediate action (expedite the next stage)
//   High concern + satisfactory        -> High concern, "manager feedback does not support the performance numbers"
//   Watch        + below satisfactory  -> High concern (one step worse)
//   OK           + below satisfactory  -> Watch ("numbers support, manager feedback below satisfactory")
//   anything else                      -> unchanged
const STEPS = ['OK', 'Watch', 'High concern'];
const LV_FILL = { 'High concern': '#F8CBAD', Watch: '#FFE699', OK: '#C6E0B4' };
const RANK = { 'below average': 0, average: 1, 'above average': 2 };
const SHORT = { 'below average': 'below', average: 'average', 'above average': 'above' };
const wk = (w) => String(w || '').replace(/^\d{4}-/, '');
export function suggestionFor(level, history = [], { week, answered = false, status = '', resignedOn = null } = {}) {
  const hist = history.filter((h) => h.rating in RANK).slice(-4);
  const histText = hist.length ? `Manager feedback: ${hist.map((h) => `${wk(h.week)} ${SHORT[h.rating]}`).join(' → ')}` : 'Manager feedback: none rated yet';
  const i = STEPS.indexOf(level);
  if (i < 0) return { level: level || '—', note: resignedOn ? `Resigned on ${resignedOn} — not scored by the prediction` : 'not scored by the prediction', histText };
  const latest = hist.length && hist[hist.length - 1].week === week ? hist[hist.length - 1] : null;
  if (!latest) return { level, note: answered ? 'manager answered, not rated yet — unchanged' : 'no manager answer this week — unchanged', histText };
  const below = latest.rating === 'below average';
  let streak = 0; for (let k = hist.length - 1; k >= 0 && hist[k].rating === 'below average'; k--) streak++;
  const prev = hist.length > 1 ? hist[hist.length - 2] : null;
  const trend = !prev ? '' : RANK[latest.rating] < RANK[prev.rating] ? ' Feedback is declining.' : RANK[latest.rating] > RANK[prev.rating] ? ' Feedback is improving.' : '';
  const nxt = /PIP/i.test(status) ? 'ATL review' : 'PIP';
  if (level === 'High concern') {
    if (below) return { level, note: `Performance numbers and manager feedback are both below satisfactory${streak > 1 ? ` (${streak} weeks in a row)` : ''}. Immediate action suggested — expedite ${nxt}.${trend}`, histText };
    return { level, note: `Manager feedback (${latest.rating}) does not support the performance numbers — kept High concern.${trend}`, histText };
  }
  if (level === 'Watch') {
    if (below) return { level: 'High concern', note: `Performance numbers say Watch and manager feedback is below satisfactory${streak > 1 ? ` (${streak} weeks in a row)` : ''} — moved to High concern.${trend}`, histText };
    return { level, note: `Manager feedback (${latest.rating}) — unchanged.${trend}`, histText };
  }
  if (below) return { level: 'Watch', note: `Performance numbers support, but manager feedback is below satisfactory${streak > 1 ? ` (${streak} weeks in a row)` : ''} — moved to Watch.${trend}`, histText };
  return { level, note: `Numbers and manager feedback (${latest.rating}) agree.${trend}`, histText };
}
const lvTd = (td, lv) => `<td style="${td}${LV_FILL[lv] ? `background:${LV_FILL[lv]};` : ''}"><b>${esc(lv)}</b>`;

export function feedbackReportHtml({ week, received, pending }) {
  const th = 'text-align:left;padding:6px 8px;border:1px solid #ddd;background:#f3f4f6;font-size:12.5px;';
  const td = 'padding:6px 8px;border:1px solid #ddd;vertical-align:top;font-size:13px;';
  const rows = received.map((r) => `<tr>
      <td style="${td}"><b>${esc(r.name)}</b><br/><span style="color:#666;">${esc(r.team)}</span></td>
      <td style="${td}">${esc(r.paPip)}</td>
      <td style="${td}">${esc(r.manager_name)}</td>
      <td style="${td}">${br(r.a1)}</td>
      <td style="${td}">${br(r.a2)}</td>
      ${lvTd(td, r.likely)}</td>
      ${lvTd(td, r.sugg.level)}<br/><span style="font-size:11px;color:#555;">${esc(r.sugg.note)}</span><br/><span style="font-size:11px;color:#777;">${esc(r.sugg.histText)}</span></td>
    </tr>`).join('');
  const pend = pending.length
    ? `<p style="margin-top:18px;"><b>Not yet responded (${pending.length}):</b></p><ul style="padding-left:18px;">${pending.map((r) => `<li>${esc(r.name)} — manager ${esc(r.manager_name)}</li>`).join('')}</ul>`
    : '<p style="margin-top:18px;">Everyone asked this week has responded.</p>';
  return `
    <div style="font-family:system-ui,Segoe UI,Roboto,sans-serif;font-size:14px;color:#1a1a1a;line-height:1.6;">
      <p>Hi,</p>
      ${received.length ? `<table style="border-collapse:collapse;width:100%;"><thead><tr>
        <th style="${th}">Employee</th><th style="${th}">PA/PIP</th><th style="${th}">Manager</th><th style="${th}">Working harder?</th><th style="${th}">Results expected by when?</th><th style="${th}">WorryIndex (Source: Prediction report)</th><th style="${th}">WorryIndex including Mgr Feedback (Source: Prediction report&amp;Feedback)</th>
      </tr></thead><tbody>${rows}</tbody></table>` : '<p>No manager feedback received yet this week.</p>'}
      ${pend}
      <p style="margin-top:18px;">Best Regards,<br/>Team HR</p>
    </div>`;
}

// One tab, same columns as the email table (received first, then pending).
async function feedbackReportXlsx(week, received, pending) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Manager PA-PIP feedback');
  ws.columns = [
    { header: 'Employee', key: 'name', width: 28 }, { header: 'Team', key: 'team', width: 14 },
    { header: 'PA/PIP', key: 'paPip', width: 34 }, { header: 'Manager', key: 'manager', width: 24 },
    { header: 'Working harder?', key: 'a1', width: 50 }, { header: 'Results expected by when?', key: 'a2', width: 50 },
    { header: 'Response', key: 'state', width: 14 },
    { header: 'WorryIndex (Source: Prediction report)', key: 'likely', width: 26 }, { header: 'WorryIndex including Mgr Feedback (Source: Prediction report&Feedback)', key: 'sugg', width: 60 },
  ];
  for (const r of [...received, ...pending]) ws.addRow({ name: r.name, team: r.team, paPip: r.paPip, manager: r.manager_name, a1: r.a1 || '', a2: r.a2 || '', state: r.state === 'Received' ? 'Received' : 'Pending', likely: r.likely, sugg: `${r.sugg.level}\n${r.sugg.note}\n${r.sugg.histText}` });
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3F4F6' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.eachRow((row) => row.eachCell((c) => { c.alignment = { vertical: 'top', wrapText: true }; }));
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export async function sendManagerPipFeedbackReport({ to = process.env.MANAGER_FEEDBACK_REPORT_TO || ['HR@koenig-solutions.com', 'EA@koenig-solutions.com'], subjectPrefix = '' } = {}) {
  const { getDb } = await import('./db.js');
  const { sendMail } = await import('./graphMailer.js');
  const { getIsoWeek } = await import('./weekUtils.js');
  const { ensureManagerPipTable } = await import('./managerPipFeedback.js');
  const db = getDb();
  await ensureManagerPipTable(db);
  const week = getIsoWeek(new Date());
  const rows = (await db.execute({
    sql: `SELECT m.*, e.name, e.team, e.status, e.dor FROM manager_pip_feedback m JOIN employees e ON e.id = m.employee_id
          WHERE m.week = ? AND m.sent_at IS NOT NULL ORDER BY e.name ASC`,
    args: [week],
  })).rows;
  // Resigned people (a resignation date on the dashboard) are left out of this report.
  for (let k = rows.length - 1; k >= 0; k--) if (rows[k].dor) rows.splice(k, 1);
  const ids = [...new Set(rows.map((r) => r.employee_id))];
  const pips = ids.length ? (await db.execute({ sql: `SELECT employee_id, type, issued_on, review_by FROM pip_status WHERE employee_id IN (${ids.map(() => '?').join(',')})`, args: ids })).rows : [];
  const { paPipStatusLine } = await import('./managerPipFeedback.js');
  for (const r of rows) r.paPip = paPipStatusLine(r.status, pips.filter((p) => p.employee_id === r.employee_id)).replace(/^On /, '');
  // Prediction level per person (Trainer / Sales only; others are not covered by the prediction).
  const lvById = new Map();
  try {
    const { buildReportData } = await import('./predictionReports.js');
    const data = await buildReportData({ includeMl: true }); // include the past-case people the prediction reports leave out
    for (const team of ['Trainer', 'Sales']) for (const p of data[team].people) lvById.set(p.e.id, p.level);
  } catch (err) { console.error('Manager feedback report: prediction levels unavailable:', err.message); }
  const histRows = ids.length ? (await db.execute({ sql: `SELECT employee_id, week, ai_rating FROM manager_pip_feedback WHERE state = 'Received' AND ai_rating IS NOT NULL AND employee_id IN (${ids.map(() => '?').join(',')}) ORDER BY week ASC`, args: ids })).rows : [];
  for (const r of rows) {
    r.likely = lvById.get(r.employee_id) || '—';
    r.sugg = suggestionFor(r.likely, histRows.filter((h) => h.employee_id === r.employee_id).map((h) => ({ week: h.week, rating: h.ai_rating })), { week, answered: r.state === 'Received', status: r.status, resignedOn: r.dor || null });
  }
  const received = rows.filter((r) => r.state === 'Received');
  const pending = rows.filter((r) => r.state !== 'Received');
  if (!rows.length) return { message: `No manager PA/PIP feedback requests were sent for ${week}; report skipped.` };
  await sendMail({ to, subject: `${subjectPrefix}Manager PA/PIP feedback report - ${week}`, html: feedbackReportHtml({ week, received, pending }),
    attachments: [{ name: `Manager_PA_PIP_Feedback_${week}.xlsx`, contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', content: (await feedbackReportXlsx(week, received, pending)).toString('base64') }] });
  return { message: `Manager PA/PIP feedback report for ${week} sent to ${to}: ${received.length} received, ${pending.length} pending.` };
}

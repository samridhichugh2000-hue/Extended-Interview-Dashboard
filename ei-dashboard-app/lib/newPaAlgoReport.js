// NEW PA ALGO — Trainer report (email + Excel). Separate from the old PA Algo and the prediction reports; reads only lib/newPaAlgo.js.
import ExcelJS from 'exceljs';
import { newPaAlgoCondition1Rows, newPaAlgoCondition2Rows, newPaAlgoCondition3Rows, newPaAlgoCondition4Rows, SALARY_LINE, USD_TO_INR } from './newPaAlgo.js';
import { maternityNow } from './maternity.js';
import { attachStages, STAGE_LABEL } from './newPaAlgoStages.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tenureTxt = (d) => (d == null ? '—' : d < 60 ? `${d} days` : `${Math.floor(d / 30.4)}m ${Math.round(d % 30.4)}d`);

export const CONDITIONS = [
  { key: 'c1', tab: 'Condition 1', title: 'Condition 1 — No main-trainer assignment in the first weeks',
    rule: 'Zero assignments as main trainer (an assignment with negative feedback does not count). Applies up to 90 days of tenure for salary under ₹1.25 lakh, and up to 45 days of tenure for salary of ₹1.25 lakh and above.',
    measure: 'Main-trainer assignments counted', get: newPaAlgoCondition1Rows },
  { key: 'c2', tab: 'Condition 2', title: 'Condition 2 — Utilization below 15%',
    rule: 'Average utilization below 15% over the last 180 days (6 months). Salary under ₹1.25 lakh: tenure 3–6 months. Salary ₹1.25 lakh and above: tenure 45 days–3 months.',
    measure: 'Avg utilization, last 6 months', get: newPaAlgoCondition2Rows },
  { key: 'c3', tab: 'Condition 3', title: 'Condition 3 — Utilization below 25%',
    rule: 'Average utilization below 25% over the last 180 days (6 months). Salary under ₹1.25 lakh: tenure 6–12 months. Salary ₹1.25 lakh and above: tenure 3–5 months.',
    measure: 'Avg utilization, last 6 months', get: newPaAlgoCondition3Rows },
  { key: 'c4', tab: 'Condition 4', title: 'Condition 4 — Utilization below 60% (all other trainers)',
    rule: 'Trainers beyond the bands above: average utilization below 60% over the last 360 days (12 months, or fewer if less data). Salary under ₹1.25 lakh: tenure 12 months and above. Salary ₹1.25 lakh and above: tenure 5 months and above.',
    measure: 'Avg utilization, last 12 months', get: newPaAlgoCondition4Rows },
];

function describe(c, r) {
  const mat = maternityNow(r.id);
  const status = mat ? 'On maternity leave — not assessed' : r.status === 'fired' ? 'Under review' : r.status === 'clear' ? 'OK' : 'No data';
  const measure = c.key === 'c1' ? `${r.clean} of ${r.total} assignments counted${r.excluded ? ` (${r.excluded} excluded: negative feedback)` : ''}` : r.avg == null ? '—' : `${r.avg}% (${r.monthsUsed} month${r.monthsUsed === 1 ? '' : 's'} of data)`;
  const window = c.key === 'c1' ? `${r.window} days (${r.daysLeft} days left)` : r.bandLabel;
  return { mat: !!mat, status, measure, window, review: !mat && r.status === 'fired', stage: !mat && r.status === 'fired' ? STAGE_LABEL[r.stage || 'pa'] : '' };
}
const STAGE_RANK = { 'Suggested ATL': 0, 'Suggested PIP': 1, 'Suggested PA': 2 };
const recText = (r) => (r.record ? `${r.record.from} since ${r.record.since} (${r.record.active ? 'active' : 'closed'})` : '');
const rank = (d) => (d.mat ? 9 : d.status === 'Under review' ? (STAGE_RANK[d.stage] ?? 3) / 10 : d.status === 'OK' ? 5 : 6);

export function buildNewPaAlgoTrainerReport(employees, { asOf = new Date(), test = false, stageState = new Map() } = {}) {
  const dateTxt = asOf.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const sections = CONDITIONS.map((c) => {
    const empById = new Map(employees.map((e) => [e.id, e]));
    const rows = attachStages(c.get(employees), stageState, 'trainer', empById).map((r) => ({ r, d: describe(c, r) })).sort((a, b) => rank(a.d) - rank(b.d) || (b.r.tenure ?? 0) - (a.r.tenure ?? 0) || a.r.name.localeCompare(b.r.name));
    return { c, rows, review: rows.filter((x) => x.d.review), ok: rows.filter((x) => x.d.status === 'OK').length, nodata: rows.filter((x) => x.d.status === 'No data').length, mat: rows.filter((x) => x.d.mat).length };
  });
  const uniqueReview = new Set(sections.flatMap((s) => s.review.map((x) => x.r.id))).size;

  const th = 'text-align:left;padding:6px 10px;background:#EEF0F6;border-bottom:1px solid #D5D9E6;font-size:12px;color:#444';
  const td = 'padding:6px 10px;border-bottom:1px solid #EEF0F6;font-size:13px;color:#222';
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:900px">
<h2 style="margin:0 0 4px">New PA Algo — Trainer report</h2>
<div style="color:#666;font-size:13px;margin-bottom:14px">${esc(dateTxt)}${test ? ' · <b>TEST report</b> — preview only, nothing has been issued to anyone.' : ' · No PA / PIP has been issued from this report.'}</div>
<p style="font-size:13px;color:#333">${test ? '' : 'Hi,<br><br>'}${uniqueReview} trainer(s) are under review across the four conditions. Each section states the condition and lists the trainers under review for it, with their stage (Needs Review → PA → PIP → ATL, by how many weekly checks in a row they have been under review and by the salary line); the attached Excel has one tab per condition with <b>every</b> trainer in that condition (under review and OK). Trainers on maternity leave are not assessed. Overseas salaries are converted from USD at ₹${USD_TO_INR}.</p>
${sections.map((s) => `<h3 style="margin:22px 0 4px;color:#1B2A5C">${esc(s.c.title)}</h3>
<div style="font-size:13px;color:#333;background:#F5F6FA;border-left:3px solid #6C6FE4;padding:8px 12px;margin-bottom:8px">${esc(s.c.rule)}</div>
<div style="font-size:12.5px;color:#555;margin-bottom:6px"><b>${s.review.length}</b> under review · ${s.ok} OK${s.nodata ? ` · ${s.nodata} no data` : ''}${s.mat ? ` · ${s.mat} on maternity leave (not assessed)` : ''} · ${s.rows.length} trainer(s) in this condition</div>
${s.review.length ? `<table style="border-collapse:collapse;width:100%"><tr>${['Trainer', 'Suggested stage', 'Manager', 'Tenure', 'Salary side', 'Tenure band', s.c.measure, 'EI Index'].map((h) => `<th style="${th}">${h}</th>`).join('')}</tr>
${s.review.map(({ r, d }) => `<tr><td style="${td}"><b>${esc(r.name)}</b> <span style="color:#888;font-size:11px">${esc(r.id)}</span></td><td style="${td}"><b>${esc(d.stage)}</b>${r.record?.active ? `<br><s style="color:#888;font-size:11px">${esc(r.record.from)}</s> <span style="color:#888;font-size:11px">since ${esc(r.record.since)}</span>` : r.record ? `<br><span style="color:#888;font-size:11px">${esc(r.record.from)} closed, dipped again</span>` : ''}</td><td style="${td}">${esc(r.manager)}</td><td style="${td}">${tenureTxt(r.tenure ?? r.daysLeft)}</td><td style="${td}">${esc(r.salaryLabel)}</td><td style="${td}">${esc(d.window)}</td><td style="${td};color:#B42318"><b>${esc(d.measure)}</b></td><td style="${td};font-size:12px">${esc(r.evidence?.ei?.level || '—')}</td></tr>`).join('')}</table>` : '<div style="font-size:13px;color:#2E7D32">No trainer is under review for this condition.</div>'}`).join('\n')}
<p style="font-size:11.5px;color:#888;margin-top:22px">Source: New PA Algo tab on the EI Dashboard. Salary line ₹${SALARY_LINE.toLocaleString('en-IN')} per month.</p></div>`;
  return { sections, html, uniqueReview, subject: `${test ? '[TEST] ' : ''}New PA Algo — Trainer report (${dateTxt})` };
}

export async function buildNewPaAlgoTrainerWorkbook(report) {
  const wb = new ExcelJS.Workbook();
  for (const s of report.sections) {
    const ws = wb.addWorksheet(s.c.tab);
    ws.addRow([s.c.title]).font = { bold: true, size: 13 };
    ws.addRow([s.c.rule]);
    ws.addRow([`${s.review.length} under review · ${s.ok} OK · ${s.nodata} no data · ${s.mat} on maternity leave · ${s.rows.length} trainers in this condition`]).font = { italic: true };
    ws.addRow([]);
    const head = ws.addRow(['Trainer', 'Employee ID', 'Manager', 'Joined', 'Tenure (days)', 'Tenure', 'Salary side', 'Salary (₹/month)', 'Salary note', 'Tenure band', s.c.measure, 'Status', 'Suggested stage', 'Existing PA/PIP (RMS)', 'EI Index', 'Judgement']);
    head.font = { bold: true }; head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF0F6' } }; });
    for (const { r, d } of s.rows) {
      const row = ws.addRow([r.name, r.id, r.manager, r.doj, r.tenure ?? '', tenureTxt(r.tenure), r.salaryLabel, r.salaryInr ?? '', r.salaryNote || '', d.window, d.measure, d.status, d.stage, recText(r), r.evidence?.ei?.level || '', r.evidence?.judgement || '']);
      const fill = d.review ? 'FFFDE7E7' : d.mat ? 'FFFBE4F1' : d.status === 'OK' ? 'FFE8F6EC' : 'FFFFF4DC';
      row.getCell(12).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } }; row.getCell(12).font = { bold: true };
    }
    ws.columns = [26, 12, 20, 13, 13, 12, 18, 16, 34, 20, 38, 32, 16, 30, 14, 32].map((width) => ({ width }));
    ws.views = [{ state: 'frozen', ySplit: 5 }];
    ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + s.rows.length, column: 16 } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

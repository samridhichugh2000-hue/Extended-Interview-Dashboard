// NEW PA ALGO — Sales report (email + Excel). Separate from the old PA Algo; reads only lib/newPaAlgo.js.
import ExcelJS from 'exceljs';
import { newPaAlgoSalesRows } from './newPaAlgo.js';
import { maternityNow } from './maternity.js';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const L = (n) => (n == null ? '—' : `₹${(n / 100000).toFixed(2)}L`);
const pct = (v) => (v == null ? 'n/a' : `${v > 0 ? '+' : ''}${v}%`);
const tenureTxt = (d) => (d == null ? '—' : d < 60 ? `${d} days` : d < 730 ? `${Math.floor(d / 30.4)}m ${Math.round(d % 30.4)}d` : `${Math.floor(d / 365)}y ${Math.floor((d % 365) / 30.4)}m`);

export const SALES_SECTIONS = [
  { key: 's2', tab: 'Up to 2 years', title: 'Condition 1 — Tenure up to 2 years: NR growing quarter on quarter',
    rule: 'Acceptable performance is growing NR quarter on quarter: the latest quarter must have higher NR than the quarter before it. The current quarter counts as the latest quarter, using NR to date, once it is almost over (as in this report); otherwise the latest completed quarter is used. Needs review if it does not. Earlier quarters are shown for context. People with fewer than two full quarters since joining are shown as "not enough data". (People up to 6 months of tenure are covered separately at the end of this report.)',
    pick: (r) => !r.monthly && !r.yoy, period: 'Quarter' },
  { key: 'o2', tab: 'More than 2 years', title: 'Condition 2 — Tenure more than 2 years: NR growing year on year',
    rule: 'Acceptable performance is NR growing year on year for the same quarter: the latest quarter (the current quarter to date, once it is almost over) must be higher than the same quarter a year earlier. Needs review if it is not.',
    pick: (r) => !r.monthly && r.yoy, period: 'Quarter' },
  { key: 'm6', tab: 'Up to 6 months', title: 'New joiners — CSMs / salespeople with tenure up to 6 months: NR growing month on month',
    rule: 'For people with up to 6 months of tenure the same growth principle is applied month on month: every completed full calendar month since joining must have higher NR than the month before it. The month in progress is shown but not judged. Needs review if any month did not grow; fewer than two full months since joining is "not enough data".',
    pick: (r) => r.monthly, period: 'Month' },
];

function describe(r) {
  const mat = !!maternityNow(r.id);
  const status = mat ? 'On maternity leave — not assessed' : r.status === 'fired' ? 'Under review' : r.status === 'clear' ? 'OK' : 'Not enough data';
  return { mat, status, review: !mat && r.status === 'fired', ok: !mat && r.status === 'clear', nodata: !mat && r.status === 'no-data' };
}
const rank = (d) => (d.mat ? 3 : d.review ? 0 : d.ok ? 1 : 2);

export function buildNewPaAlgoSalesReport(employees, leadQuality, { asOf = new Date(), test = false } = {}) {
  const dateTxt = asOf.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const all = newPaAlgoSalesRows(employees, leadQuality).filter((r) => !r.isAsm); // Assistant Sales Managers are not part of this report
  const sections = SALES_SECTIONS.map((c) => {
    const rows = all.filter(c.pick).map((r) => ({ r, d: describe(r) })).sort((a, b) => rank(a.d) - rank(b.d) || (b.r.tenure ?? 0) - (a.r.tenure ?? 0) || a.r.name.localeCompare(b.r.name));
    return { c, rows, review: rows.filter((x) => x.d.review), ok: rows.filter((x) => x.d.ok).length, nodata: rows.filter((x) => x.d.nodata).length, mat: rows.filter((x) => x.d.mat).length };
  });
  const th = 'text-align:left;padding:6px 10px;background:#EEF0F6;border-bottom:1px solid #D5D9E6;font-size:12px;color:#444';
  const td = 'padding:6px 10px;border-bottom:1px solid #EEF0F6;font-size:13px;color:#222';
  const uniqueReview = sections.reduce((t, s) => t + s.review.length, 0);
  const html = `<div style="font-family:Segoe UI,Arial,sans-serif;max-width:920px">
<h2 style="margin:0 0 4px">New PA Algo — Sales report</h2>
<div style="color:#666;font-size:13px;margin-bottom:14px">${esc(dateTxt)}${test ? ' · <b>TEST report</b> — preview only, nothing has been issued to anyone.' : ''}</div>
<p style="font-size:13px;color:#333">Hi,<br><br>${uniqueReview} salesperson(s) are under review across the three sections. Each section states its condition and lists the people under review; the attached Excel has one tab per section with <b>every</b> person (under review, OK and not enough data) and their NR period by period. People on maternity leave are not assessed. Assistant Sales Managers are not part of this report.</p>
${sections.map((s) => `<h3 style="margin:22px 0 4px;color:#1B2A5C">${esc(s.c.title)}</h3>
<div style="font-size:13px;color:#333;background:#F5F6FA;border-left:3px solid #6C6FE4;padding:8px 12px;margin-bottom:8px">${esc(s.c.rule)}</div>
<div style="font-size:12.5px;color:#555;margin-bottom:6px"><b>${s.review.length}</b> under review · ${s.ok} OK · ${s.nodata} not enough data${s.mat ? ` · ${s.mat} on maternity leave (not assessed)` : ''} · ${s.rows.length} people in this section</div>
${s.review.length ? `<table style="border-collapse:collapse;width:100%"><tr>${['Employee', 'Manager', 'Tenure', `Latest ${s.c.period.toLowerCase()} NR`, 'Compared with', 'Change', `${s.c.period}s grew${s.c.key === 's2' ? ' (context)' : ''}`, 'Did not grow'].map((h) => `<th style="${th}">${h}</th>`).join('')}</tr>
${s.review.map(({ r }) => `<tr><td style="${td}"><b>${esc(r.name)}</b> <span style="color:#888;font-size:11px">${esc(r.id)}</span></td><td style="${td}">${esc(r.manager)}</td><td style="${td}">${tenureTxt(r.tenure)}</td><td style="${td}">${L(r.latestNr)} <span style="color:#888;font-size:11px">${esc(r.latestLabel)}</span></td><td style="${td}">${L(r.compareNr)} <span style="color:#888;font-size:11px">${esc(r.compareLabel)}</span></td><td style="${td};color:#B42318"><b>${pct(r.change)}</b></td><td style="${td}">${r.grewCount} of ${r.stepCount}</td><td style="${td};font-size:12px;color:#B42318">${esc((r.failed || []).join('; ') || '—')}</td></tr>`).join('')}</table>` : '<div style="font-size:13px;color:#2E7D32">Nobody is under review in this section.</div>'}`).join('\n')}
<p style="font-size:11.5px;color:#888;margin-top:22px">Source: New PA Algo tab on the EI Dashboard. NR is the Koenig NR feed (before salary and marketing cost); the NR history starts in July 2025.</p></div>`;
  return { sections, html, uniqueReview, subject: `${test ? '[TEST] ' : ''}New PA Algo — Sales report (${dateTxt})` };
}

export async function buildNewPaAlgoSalesWorkbook(report) {
  const wb = new ExcelJS.Workbook();
  for (const s of report.sections) {
    const ws = wb.addWorksheet(s.c.tab);
    ws.addRow([s.c.title]).font = { bold: true, size: 13 };
    ws.addRow([s.c.rule]);
    ws.addRow([`${s.review.length} under review · ${s.ok} OK · ${s.nodata} not enough data · ${s.mat} on maternity leave · ${s.rows.length} people in this section`]).font = { italic: true };
    ws.addRow([]);
    const periods = []; // union of period labels, oldest first
    for (const { r } of s.rows) for (const q of r.quarters || []) if (!q.noData && !periods.some((p) => p.idx === q.idx)) periods.push({ idx: q.idx, label: q.quarter + (q.inProgress ? ' (in progress)' : '') });
    periods.sort((a, b) => a.idx - b.idx);
    const fixed = ['Employee', 'Employee ID', 'Manager', 'Designation', 'Joined', 'Tenure (days)', 'Tenure', 'Compared as', `Latest ${s.c.period.toLowerCase()} NR`, 'Compared with', 'Change', `${s.c.period}s grew`, 'Did not grow', 'Status'];
    const head = ws.addRow([...fixed, ...periods.map((p) => `NR ${p.label}`)]);
    head.font = { bold: true }; head.eachCell((c) => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF0F6' } }; });
    for (const { r, d } of s.rows) {
      const nrBy = new Map((r.quarters || []).filter((q) => !q.noData).map((q) => [q.idx, q.nr]));
      const row = ws.addRow([r.name, r.id, r.manager, r.designation, r.doj, r.tenure ?? '', tenureTxt(r.tenure), r.rule, r.latestNr ?? '', r.compareNr ?? '', r.change == null ? 'n/a' : `${r.change}%`, r.stepCount ? `${r.grewCount} of ${r.stepCount}` : '', (r.failed || []).join('; '), d.status, ...periods.map((p) => nrBy.get(p.idx) ?? '')]);
      const fill = d.review ? 'FFFDE7E7' : d.mat ? 'FFFBE4F1' : d.ok ? 'FFE8F6EC' : 'FFFFF4DC';
      row.getCell(14).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } }; row.getCell(14).font = { bold: true };
      [9, 10, ...periods.map((_, i) => 15 + i)].forEach((c) => { row.getCell(c).numFmt = '#,##0'; });
    }
    ws.columns = [...[26, 12, 20, 26, 13, 13, 12, 18, 16, 16, 10, 12, 30, 32], ...periods.map(() => 16)].map((width) => ({ width }));
    ws.views = [{ state: 'frozen', ySplit: 5 }];
    ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: 5 + s.rows.length, column: fixed.length + periods.length } };
  }
  return Buffer.from(await wb.xlsx.writeBuffer());
}

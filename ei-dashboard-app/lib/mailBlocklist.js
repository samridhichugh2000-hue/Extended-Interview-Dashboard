// Addresses the dashboard must never email (as To or Cc), whatever job or button triggers the mail. Enforced inside
// lib/graphMailer.js so every sender (weekly check-ins, performance summary, PA/PIP alerts, shoddy notices, reports, replies) obeys it.
export const MAIL_BLOCKLIST = new Set([
  'ashna.ahluwalia@koenig-solutions.com', // Ashna Ahluwalia (EMP4890) — HR asked for no email from the dashboard, 2026-12-04
]);

const asArray = (v) => (v ? (Array.isArray(v) ? v : [v]) : []);
const isBlocked = (a) => MAIL_BLOCKLIST.has(String(a || '').trim().toLowerCase());

// Removes blocked addresses from To and Cc. Throws if nobody is left in To, so a caller treats the mail as NOT sent
// (the check-in runner then records no "sent" row for that person).
export function applyMailBlocklist({ to, cc }) {
  const toAll = asArray(to);
  const toKept = toAll.filter((a) => !isBlocked(a));
  if (toAll.length && !toKept.length) {
    const err = new Error(`Email blocked: ${toAll.join(', ')} is on the do-not-email list.`);
    err.blocked = true;
    throw err;
  }
  const ccKept = asArray(cc).filter((a) => !isBlocked(a));
  return { to: toKept, cc: ccKept.length ? ccKept : undefined };
}

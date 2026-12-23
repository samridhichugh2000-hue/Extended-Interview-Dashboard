// Which SCs (student cards) count anywhere on the dashboard: not cancelled, and
// raised on or before now. The Koenig SC list returns cancelled cards too
// (sc_status "Cancel"/"cancel", or quotation_status cancel/cancelled), and a
// card dated after today must not count towards "SCs raised" yet.
export function isCountableSc(s, now = Date.now()) {
  if (!s) return false;
  if (/cancel/i.test(`${s.status ?? ''} ${s.quotationStatus ?? ''}`)) return false;
  const t = new Date(s.createdOn).getTime();
  return Number.isFinite(t) && t <= now;
}
// The Koenig SC list returns one row per line of a card, so a card (sc_id) repeats on several rows; each card counts once.
export const countableScs = (list, now = Date.now()) => {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  return list.filter((s) => {
    if (!isCountableSc(s, now)) return false;
    if (s.scId == null) return true;
    if (seen.has(s.scId)) return false;
    seen.add(s.scId);
    return true;
  });
};

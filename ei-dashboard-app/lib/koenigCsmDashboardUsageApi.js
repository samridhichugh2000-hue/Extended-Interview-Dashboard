// CSM Dashboard Usage API — read-only; one row per EmpId sent, zeros when
// there was no usage. Spec: CsmDashboardUsage_API.md (repo root).
const BASE_URL = process.env.KOENIG_API_BASE_URL;

let tokenCache = null;
let tokenPromise = null;

async function fetchToken() {
  const res = await fetch(`${BASE_URL}/api/Kites/Operator/GetToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userName: process.env.KOENIG_CSMDUSAGE_API_USERNAME,
      userPassword: process.env.KOENIG_CSMDUSAGE_API_PASSWORD,
      userRole: process.env.KOENIG_CSMDUSAGE_API_ROLE,
    }),
  });
  if (!res.ok) throw new Error(`Koenig CSM-D usage GetToken failed: ${res.status} ${res.statusText}`);
  const json = await res.json();
  if (json.statuscode !== 200) throw new Error(`Koenig CSM-D usage GetToken error: ${json.message}`);
  return { accessToken: json.content.accessToken, deviceToken: json.content.deviceToken };
}

// GetToken replaces the earlier deviceToken, so share one in-flight fetch.
async function getToken({ forceRefresh = false } = {}) {
  if (forceRefresh) { tokenCache = null; tokenPromise = null; }
  if (tokenCache) return tokenCache;
  if (!tokenPromise) {
    tokenPromise = fetchToken()
      .then((t) => { tokenCache = t; return t; })
      .finally(() => { tokenPromise = null; });
  }
  return tokenPromise;
}

const MAX_IDS = 500;

async function callBatch(empIds, fromDate, toDate) {
  const call = async (token) => {
    const url = `${BASE_URL}/api/Kites/Operator/common?apikey=${process.env.KOENIG_CSMDUSAGE_API_KEY}&accessToken=${encodeURIComponent(token.accessToken)}&deviceToken=${encodeURIComponent(token.deviceToken)}`;
    const body = { EmpIds: empIds.join(',') };
    if (fromDate && toDate) { body.FromDate = fromDate; body.ToDate = toDate; }
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`Koenig CSM-D usage API failed: ${res.status} ${res.statusText}`);
    return res.json();
  };

  let token = await getToken();
  let json = await call(token);
  // 403 / auth failure -> re-issue the token once.
  if (json.statuscode !== 200) {
    token = await getToken({ forceRefresh: true });
    json = await call(token);
  }
  if (json.statuscode !== 200) throw new Error(`Koenig CSM-D usage API error: ${json.message}`);
  // Blank content with 200 = wrong/disabled apikey (per spec).
  if (!json.content) throw new Error('Koenig CSM-D usage API returned blank content — apikey wrong or switched off');
  const rows = typeof json.content === 'string' ? JSON.parse(json.content) : json.content;
  if (rows.length === 1 && rows[0].Status && rows[0].EmpId === undefined) {
    throw new Error(`Koenig CSM-D usage API rejected the request: ${rows[0].Status}`);
  }
  return rows;
}

// empIds: 'EMPnnnn' strings. fromDate/toDate: 'YYYY-MM-DD' (both or neither;
// neither = previous full calendar month). Batches of 500. Returns the raw rows.
export async function getCsmDashboardUsage(empIds, fromDate, toDate) {
  const out = [];
  for (let i = 0; i < empIds.length; i += MAX_IDS) {
    out.push(...await callBatch(empIds.slice(i, i + MAX_IDS), fromDate, toDate));
  }
  return out;
}

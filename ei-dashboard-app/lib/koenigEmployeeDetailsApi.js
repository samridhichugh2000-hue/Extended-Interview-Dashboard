const BASE_URL = process.env.KOENIG_API_BASE_URL;

// Separate credentials/role from the other Koenig integrations, so cache the
// token under its own module-level variable.
let tokenCache = null;
let tokenPromise = null;

async function fetchToken() {
  const res = await fetch(`${BASE_URL}/api/Kites/Operator/GetToken`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      userName: process.env.KOENIG_EMPDETAILS_API_USERNAME,
      userPassword: process.env.KOENIG_EMPDETAILS_API_PASSWORD,
      userRole: process.env.KOENIG_EMPDETAILS_API_ROLE,
    }),
  });
  if (!res.ok) throw new Error(`Koenig Employee Details GetToken failed: ${res.status} ${res.statusText}`);
  const json = await res.json();
  if (json.statuscode !== 200) throw new Error(`Koenig Employee Details GetToken error: ${json.message}`);
  return { accessToken: json.content.accessToken, deviceToken: json.content.deviceToken };
}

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

// "Get Employee Details (PMS)" for a single emp_code — per-employee only,
// same shape as Net Payable / Common Index. Only country/location and role
// fields are pulled out — the raw response also carries bank account, IFSC,
// UAN, personal phone and home address, none of which this dashboard has
// any use for, so they're deliberately left out rather than stored.
export async function getEmployeeDetails(empCode) {
  const call = async (token) => {
    const url = `${BASE_URL}/api/Kites/Operator/common?apikey=${process.env.KOENIG_EMPDETAILS_API_KEY}&accessToken=${encodeURIComponent(token.accessToken)}&deviceToken=${encodeURIComponent(token.deviceToken)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emp_code: String(empCode) }),
    });
    if (!res.ok) throw new Error(`Koenig Employee Details common API failed: ${res.status} ${res.statusText}`);
    return res.json();
  };

  let token = await getToken();
  let json = await call(token);

  if (json.statuscode !== 200) {
    token = await getToken({ forceRefresh: true });
    json = await call(token);
    if (json.statuscode !== 200) throw new Error(`Koenig Employee Details common API error: ${json.message}`);
  }

  const rows = typeof json.content === 'string' ? JSON.parse(json.content) : json.content;
  const r = rows?.[0];
  if (!r || !r.country_name) return null;
  return {
    countryName: r.country_name,
    cityName: r.city_name || null,
    stateName: r.state_name || null,
    isOverseas: r.Is_oversease === 'true' || r.Is_oversease === true,
    departmentName: r.deparment_name || null,
    designationName: r.designation_name || null,
  };
}

// Whole employee list in one call (emp_code left empty): ~500 rows. The response has no employee code, so rows are matched
// to our employees by email. Only the fields needed for headcount status are returned — no bank, phone or address.
export async function getAllEmployeeStatuses() {
  const call = async (token) => {
    const url = `${BASE_URL}/api/Kites/Operator/common?apikey=${process.env.KOENIG_EMPDETAILS_API_KEY}&accessToken=${encodeURIComponent(token.accessToken)}&deviceToken=${encodeURIComponent(token.deviceToken)}`;
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emp_code: '' }) });
    if (!res.ok) throw new Error(`Koenig Employee Details list failed: ${res.status} ${res.statusText}`);
    return res.json();
  };
  let token = await getToken();
  let json = await call(token);
  if (json.statuscode !== 200) { token = await getToken({ forceRefresh: true }); json = await call(token); }
  if (json.statuscode !== 200) throw new Error(`Koenig Employee Details list error: ${json.message}`);
  const rows = typeof json.content === 'string' ? JSON.parse(json.content) : json.content;
  const day = (v) => (v && !String(v).startsWith('1900-01-01') ? String(v).slice(0, 10) : null);
  return (rows || []).map((r) => ({
    email: r.email_address ? String(r.email_address).trim().toLowerCase() : null,
    name: [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(' '),
    dor: day(r.date_of_resigantion),
    lwd: day(r.last_working_day),
    // roster fields (same meaning as the New Joiners feed's Department / Manager Name / Joining Date)
    department: r.deparment_name || null,
    designation: r.designation_name ? String(r.designation_name).trim() : null,
    manager: r.manager_name ? String(r.manager_name).trim() : null,
    doj: day(r.date_of_joining),
  }));
}

// One employee's resignation date and last working day by employee code (used for people missing from the whole-list call,
// which only holds current employees: someone whose last working day has passed drops out of it).
export async function getEmployeeStatusByCode(empCode) {
  const call = async (token) => {
    const url = `${BASE_URL}/api/Kites/Operator/common?apikey=${process.env.KOENIG_EMPDETAILS_API_KEY}&accessToken=${encodeURIComponent(token.accessToken)}&deviceToken=${encodeURIComponent(token.deviceToken)}`;
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ emp_code: String(empCode) }) });
    if (!res.ok) throw new Error(`Koenig Employee Details failed: ${res.status} ${res.statusText}`);
    return res.json();
  };
  let token = await getToken();
  let json = await call(token);
  if (json.statuscode !== 200) { token = await getToken({ forceRefresh: true }); json = await call(token); }
  if (json.statuscode !== 200) throw new Error(`Koenig Employee Details error: ${json.message}`);
  const rows = typeof json.content === 'string' ? JSON.parse(json.content) : json.content;
  const r = rows?.[0];
  if (!r) return null;
  const day = (v) => (v && !String(v).startsWith('1900-01-01') ? String(v).slice(0, 10) : null);
  return {
    dor: day(r.date_of_resigantion), lwd: day(r.last_working_day),
    email: r.email_address ? String(r.email_address).trim().toLowerCase() : null,
    name: [r.first_name, r.middle_name, r.last_name].filter(Boolean).join(' '),
    department: r.deparment_name || null,
    manager: r.manager_name ? String(r.manager_name).trim() : null,
    doj: day(r.date_of_joining),
  };
}

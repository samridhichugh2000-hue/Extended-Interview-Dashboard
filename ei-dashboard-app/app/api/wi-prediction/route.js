import { NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { predictionForEmail } from '../../../lib/wiPrediction';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

// Read-only API: predicted Worry Index for one employee, with every parameter, its points and the weights.
// Auth: header `x-api-key` must equal WI_PREDICTION_API_SECRET (a separate secret that can only read this). The key is NOT accepted in the URL.
//   GET  /api/wi-prediction?emailID=person@koenig-solutions.com
//   POST /api/wi-prediction   {"emailID": "person@koenig-solutions.com"}
const same = (a, b) => { const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || '')); return x.length === y.length && timingSafeEqual(x, y); };

async function handle(request, email) {
  const secret = process.env.WI_PREDICTION_API_SECRET;
  if (!secret || !same(request.headers.get('x-api-key'), secret)) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const { status, body } = await predictionForEmail(email);
    return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    console.error('wi-prediction failed:', err);
    return NextResponse.json({ error: 'Could not compute the prediction' }, { status: 500 });
  }
}

export async function GET(request) {
  return handle(request, new URL(request.url).searchParams.get('emailID'));
}

export async function POST(request) {
  let email = null;
  try { email = (await request.json())?.emailID; } catch { /* handled as a bad email below */ }
  return handle(request, email);
}

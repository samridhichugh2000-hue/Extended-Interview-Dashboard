// Rates one weekly check-in response against scripts/RATING_RUBRIC.md (follow-through: this week's update vs last week's commitment),
// synchronously, right when the NJ submits — see app/api/weekly-response/
// [token]/route.js. Keep this in sync with the rubric; scripts/list-unrated-
// responses.mjs + scripts/save-ratings.mjs remain as a manual backfill path
// for anything this call fails on (rate limit, timeout, malformed reply).
const PROMPT = ({ q1, a1, q2, a2, priorA1, priorA2 }) => `You are rating one weekly check-in response on a 1-5 scale. The main question is FOLLOW-THROUGH: did this week's "what I did" answer deliver what the same person committed to in their previous check-in ("key priorities for next week")?

${priorA2 ? `Rating rubric (the person made commitments last time):
- 5: Every specific commitment from last time is reported as done (or a clear, credible reason is given for a change), with verifiable detail (numbers, client/course names, deliverables); the new plan is specific and distinct.
- 4: Most commitments are delivered and evidenced; one minor item is unaddressed or thinly evidenced.
- 3: Partly delivered: some commitments are done, others are not mentioned or only vaguely covered; OR the accomplishments are concrete but are about different work than what was committed, with no explanation.
- 2: Most commitments are not addressed, or the answers are generic with nothing verifiable; also use this when the answer mostly repeats last week's accomplishments instead of showing new progress.
- 1: Nothing committed is addressed, the commitments are stated as not done without reason, or an answer is only a few words with no content.
Work done that was NOT committed does not earn a 5. If specific commitments go unmentioned, the score cannot be above 3, and the reason must name what was left out.` : `Rating rubric (there is no earlier commitment to compare against, so rate how specific and verifiable the answers are):
- 5: Both answers are detailed, name specific verifiable things (numbers, client/course names, deliverables) and are distinct from each other.
- 3-4: One side is concrete and the other thinner, or both are substantive but not fully specific.
- 2: Generic answers with nothing verifiable, or "did" and "will do" are near-duplicates.
- 1: An answer is only a handful of words with no real content.`}

Score is about genuine, verifiable progress, not effort or tone.

${priorA2 || priorA1 ? `Previous check-in:\nWhat they said they did: ${priorA1 || '(none)'}\nWhat they COMMITTED to for this week: ${priorA2 || '(none)'}\n\n` : ''}This week:
${q1}
A: ${a1}

${q2}
A: ${a2}

Respond with ONLY a JSON object, no other text: {"rating": 1|2|3|4|5, "reason": "<one terse, analytical sentence: which commitments were delivered or left out, or the concrete observation that drove the score>"}`;

export async function rateWeeklyResponse({ q1, a1, q2, a2, priorA1, priorA2 }) {
  // Same hung-request risk as classifyFeedback.js — explicit timeout since
  // fetch has none by default, and this call sits in the NJ's submit path.
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({
      model: 'gpt-5.4-mini',
      messages: [{ role: 'user', content: PROMPT({ q1, a1, q2, a2, priorA1, priorA2 }) }],
      // gpt-5-mini is a reasoning model: its internal reasoning tokens come
      // out of this same budget before any visible output, and it only
      // supports 'max_completion_tokens' (not 'max_tokens') and the default
      // temperature (1 — passing 0 is a 400). 1500 leaves headroom over the
      // ~150-250 reasoning tokens seen in testing for this prompt.
      max_completion_tokens: 1500,
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`OpenAI rate request failed: ${res.status} ${await res.text().catch(() => '')}`);
  const json = await res.json();
  const content = json.choices?.[0]?.message?.content || '';
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`Could not parse rating response: ${content}`);
  const parsed = JSON.parse(match[0]);
  const rating = Number(parsed.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    throw new Error(`Invalid rating: ${parsed.rating}`);
  }
  return { rating, reason: String(parsed.reason || '').trim() };
}

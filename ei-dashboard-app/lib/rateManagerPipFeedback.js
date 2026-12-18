// Reads one manager's weekly PA/PIP answers into a verdict. Same OpenAI call pattern as
// lib/rateWeeklyResponse.js. verdict: 'improving' | 'partly' | 'not improving'.
const PROMPT = ({ q1, a1, q2, a2 }) => `A manager answered two questions about an employee who is on a performance improvement plan (PA/PIP): whether the employee is working harder, and by when results are expected. Decide whether the manager's answers show the employee is improving.

- "improving": the manager clearly says the employee is working harder / making progress and gives a concrete date or result they expect to be reached.
- "partly": mixed or tentative - some extra effort but no clear results, a vague or distant date, or too vague to call either way.
- "not improving": the manager says there is no extra effort or no improvement, a decline, or that no result can be expected.

Judge the manager's own words; do not guess beyond them.

${q1}
A: ${a1}

${q2}
A: ${a2}

Respond with ONLY a JSON object, no other text: {"verdict": "improving" | "partly" | "not improving", "reason": "<one terse sentence citing what the manager said>"}`;

export async function rateManagerPipFeedback(args) {
  const res = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
    body: JSON.stringify({ model: 'gpt-5.4-mini', messages: [{ role: 'user', content: PROMPT(args) }], max_completion_tokens: 1500 }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) throw new Error(`OpenAI rate request failed: ${res.status} ${await res.text().catch(() => '')}`);
  const content = (await res.json()).choices?.[0]?.message?.content || '';
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) throw new Error(`Could not parse rating response: ${content}`);
  const parsed = JSON.parse(match[0]);
  const verdict = String(parsed.verdict || '').toLowerCase().trim();
  if (!['improving', 'partly', 'not improving'].includes(verdict)) throw new Error(`Invalid verdict: ${parsed.verdict}`);
  return { verdict, reason: String(parsed.reason || '').trim() };
}

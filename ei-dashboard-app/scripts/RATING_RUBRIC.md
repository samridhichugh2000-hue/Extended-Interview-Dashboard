Rating rubric for weekly_responses.ai_rating / ai_rating_reason, 1-5 scale.

Used by: lib/rateWeeklyResponse.js (live, at submit time) and, for backfill,
`node scripts/list-unrated-responses.mjs` (produces the input) -> Claude reads
each response and rates it against this rubric -> `node scripts/save-ratings.mjs <file>`.
Keep lib/rateWeeklyResponse.js's prompt in sync with this file.

Main question: FOLLOW-THROUGH. Did this week's "what I did" answer deliver what
the person committed to last time (priorA2 = last check-in's "priorities for
next week")? Score is about genuine, verifiable progress, not effort or tone.

When the person made commitments last time:
- **5** — Every specific commitment is reported as done (or a clear, credible
  reason for a change is given), with verifiable detail (numbers, client/course
  names, deliverables); the new plan is specific and distinct.
- **4** — Most commitments delivered and evidenced; one minor item unaddressed
  or thinly evidenced.
- **3** — Partly delivered: some commitments done, others unmentioned or vague;
  OR accomplishments are concrete but about different work than committed, with
  no explanation.
- **2** — Most commitments not addressed, or answers generic with nothing
  verifiable; also when the answer mostly repeats last week's accomplishments.
- **1** — Nothing committed is addressed, commitments stated as not done without
  reason, or an answer is only a few words (e.g. "Good" / "yes").

Work done that was NOT committed does not earn a 5. If specific commitments go
unmentioned the score cannot exceed 3, and the reason must name what was left out.

When there is no earlier commitment (first response), rate specificity instead:
5 = both answers detailed, specific and distinct; 3-4 = one side concrete, other
thinner; 2 = generic or near-duplicate; 1 = non-answer.

`reason` is one terse analytical sentence: which commitments were delivered or
left out, not a restatement of the score.

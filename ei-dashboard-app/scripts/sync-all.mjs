// Runs every Koenig sync feed in sequence, in the order that respects data
// dependencies (sync-rosterpms seeds/updates the employee roster that every
// other per-employee feed joins against). One feed failing logs the error
// and continues rather than aborting the whole run, so a single flaky API
// doesn't block the rest of the day's sync.
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import { config } from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(__dirname, '..');
config({ path: path.join(appDir, '.env.local') });
const { recordFeedRun } = await import('../lib/jobStatus.js');

const SCRIPTS = [
  'sync-rosterpms.mjs', // the employee roster (new joiners, resignation, last working day, active, tenure) from the PMS employee list; replaces sync-koenig.mjs (New Joiners API)
  'sync-pip.mjs',
  'sync-pms.mjs',
  'sync-truenr.mjs',
  'sync-video.mjs',
  'sync-appraisals.mjs',
  'sync-audit.mjs',
  'sync-sc.mjs',
  'sync-csm-roster.mjs',
  'sync-util.mjs',
  'sync-exam.mjs',
  'sync-negfeedback.mjs',
  'sync-assignments.mjs',
  'sync-trainerrc.mjs',
  'sync-skills.mjs',
  'sync-inhouse-skills.mjs',
  'sync-techcalls.mjs',
  'sync-techcalls-trainer.mjs',
  'sync-tbt.mjs',
  'sync-shoddy.mjs',
  'sync-polls.mjs',
  'sync-kgt.mjs',
  'sync-fminterviews.mjs',
  'sync-recruiterinterviews.mjs',
  'sync-mgrfeedback.mjs',
  'sync-ideas.mjs',
  'sync-salary.mjs',
  'sync-targetsdata.mjs',
  'sync-empdetails.mjs',
  'sync-commonindex.mjs',
  'sync-csmindex.mjs',
  'sync-trainerindex.mjs',
  'sync-asmindex.mjs',
  'sync-dmindex.mjs',
  'sync-graph-meetings.mjs',
  'sync-graph-subscription.mjs',
  'sync-external-emails.mjs',
  'sync-unreplied-emails.mjs',
  'post-failed-rms.mjs', // PA/PIPs issued from the dashboard whose RMS post failed
  'sync-lowactivity.mjs', // RMS clicks / emails sent / meetings attended per day (feeds the Low RMS / No emails Worry Index signals); before the snapshot so it is scored
  'snapshot-ei.mjs',
];

// The Windows task fires several times a day (see setup-sync-task.ps1) because the
// laptop is often asleep/unplugged at 06:30. State is kept per local day so each
// trigger resumes where the last one was cut off, and does nothing once a day's
// run has completed.
const STEP_TIMEOUT_MS = 40 * 60 * 1000; // a hung feed must not block the rest
const stateFile = path.join(appDir, 'logs', 'sync-state.json');
const today = new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD, local time
let state = { date: today, done: [], finished: false, attempts: {} };
try { const s = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (s.date === today) state = { attempts: {}, ...s }; } catch {}
// A step that fails is NOT marked done, so the next trigger of the day retries it (e.g. after the laptop's network was down
// overnight) — but at most MAX_ATTEMPTS times a day, so a feed that is broken for good cannot loop.
const MAX_ATTEMPTS = 3;
const saveState = () => { try { fs.writeFileSync(stateFile, JSON.stringify(state)); } catch {} };

function run(script) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(__dirname, script)], {
      cwd: appDir,
      stdio: ['ignore', 'pipe', 'pipe'],
      // The unreplied-emails sweep (~500 mailboxes through the thread judge) often outlasts the step timeout. Each mailbox is
      // saved as it finishes, so every retry that day skips mailboxes already synced since local midnight and resumes.
      env: script === 'sync-unreplied-emails.mjs'
        ? { ...process.env, UNREPLIED_SKIP_SYNCED_AFTER: new Date(`${today}T00:00:00`).toISOString() }
        : process.env,
    });
    const timer = setTimeout(() => { console.error(`${script} exceeded ${STEP_TIMEOUT_MS / 60000} min — killing it.`); child.kill(); }, STEP_TIMEOUT_MS);
    // Tee output to the log as before, but keep the tail so a failed feed's
    // reason can be recorded for the dashboard's sync-status panel.
    let tail = '';
    const keep = (stream, sink) => stream.on('data', (d) => { sink.write(d); tail = (tail + d.toString()).slice(-1500); });
    keep(child.stdout, process.stdout);
    keep(child.stderr, process.stderr);
    child.on('close', (code) => { clearTimeout(timer); resolve({ code: code ?? 1, tail }); });
  });
}

if (!process.argv.some((a) => a.startsWith('--from=')) && !process.argv.includes('--force') && state.finished) {
  console.log(`sync-all: ${today} already completed — nothing to do.`);
  process.exit(0);
}
const started = new Date().toISOString();
console.log(`\n=== sync-all starting at ${started} ===`);

// Optional: `node sync-all.mjs --from=sync-trainerrc.mjs` resumes part-way
// (e.g. after killing a stuck run) instead of redoing the feeds already done.
const fromArg = process.argv.find((a) => a.startsWith('--from='))?.slice(7);
const startIdx = fromArg ? Math.max(0, SCRIPTS.indexOf(fromArg)) : 0;
if (process.argv.includes('--force')) state = { date: today, done: [], finished: false };
const results = [];
for (const script of SCRIPTS.slice(startIdx)) {
  if (!fromArg && state.done.includes(script)) { console.log(`
--- ${script} --- (already done today, skipping)`); continue; }
  console.log(`\n--- ${script} ---`);
  const { code, tail } = await run(script);
  results.push({ script, code });
  state.attempts[script] = (state.attempts[script] || 0) + 1;
  if (code === 0 || state.attempts[script] >= MAX_ATTEMPTS) state.done.push(script); // failed steps are retried by the next trigger
  saveState(); // only reached if the step ended on its own; a killed machine re-runs it
  const lines = tail.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !/MODULE_TYPELESS|Reparsing|To eliminate|trace-warnings|injected env|dotenv/i.test(l));
  await recordFeedRun(script, code === 0, code === 0 ? lines.filter((l) => /^Synced|^Updated/i.test(l)).pop() || lines[lines.length - 1] : lines.filter((l) => /fail|error/i.test(l)).slice(-2).join(' | ') || `exit code ${code}`);
  if (code !== 0) console.error(`${script} exited with code ${code} — continuing with remaining syncs.`);
}

const failed = results.filter((r) => r.code !== 0);
state.finished = !SCRIPTS.some((x) => !state.done.includes(x)); saveState(); // not finished while a failed step still has attempts left
console.log(`\n=== sync-all finished at ${new Date().toISOString()} ===`);
console.log(`${results.length - failed.length}/${results.length} feeds synced successfully.`);
if (failed.length) {
  console.log('Failed:', failed.map((f) => f.script).join(', '));
  process.exit(1);
}

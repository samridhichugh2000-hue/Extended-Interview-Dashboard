// Sends the Sales and Trainer prediction reports (two separate emails, each with one merged table) to one address.
// Usage: node scripts/send-prediction-reports-test.mjs you@koenig-solutions.com
import { config } from 'dotenv'; import path from 'path'; import { fileURLToPath } from 'url';
config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env.local') });
const to = process.argv[2];
if (!to) { console.error('Give the recipient address.'); process.exit(1); }
const { sendPredictionReports } = await import('../lib/predictionReports.js');
console.log((await sendPredictionReports({ to: [to], greeting: 'Hi,' })).message);

// Resignation date / last working day / active flag from Koenig "Get Employee Details (PMS)" (whole list, one call).
// Thin wrapper over syncRosterFromPms in lib/syncRunners.js so the Windows task and the Vercel route run the same code.
import { config } from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
config({ path: path.join(__dirname, '..', '.env.local') });

const { syncRosterFromPms } = await import('../lib/syncRunners.js');
console.log((await syncRosterFromPms()).message);

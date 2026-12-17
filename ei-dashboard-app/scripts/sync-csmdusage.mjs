import { config } from 'dotenv'; import path from 'path'; import { fileURLToPath } from 'url';
config({ path: path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env.local') });
const { syncCsmDashboardUsage } = await import('../lib/syncRunners.js');
console.log((await syncCsmDashboardUsage()).message);

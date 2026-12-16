// Plain constants, no server-only imports — safe for both server code
// (lib/jobStatus.js) and client components (app/DashboardClient.js) to import.
export const JOB_LABELS = {
  weeklyreport: 'Weekly NJ Check-In email (daily 9AM IST)',
  weeklyresponsereport: 'Weekly NJ Response Report (discontinued 2026-12-16; no longer scheduled)',
  predictionreports: 'Weekly Trainer + Sales PA Algo / Worry Index prediction reports (Wed 1:30PM IST, after the daily feeds)',
  perfsummaryreminder: 'Quarterly Performance Summary reminder to Rashi (5th of the 2nd month of each quarter)',
  report15: '15-Day Report',
  trainerrc: 'Trainer RC Schedule sync (external cron)',
  rcfullybooked: 'Trainer RC fully-booked check (external cron, ~8AM IST, ahead of the 9AM check-in send)',
};

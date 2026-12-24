import { apiOk, withApiErrorHandling } from "@/lib/api-response";
import { rejectUnauthorizedCron } from "@/lib/cron-auth";
import { runHealthCheck } from "@/lib/health-check";

/** Hard limit set by Vercel. `BUDGET_MS` in lib/health-check.ts must stay well below it. */
export const maxDuration = 60;

/**
 * Cron decision (plan §10): Render's free-tier sleep timeout (~15min) rules out Vercel Cron on
 * the Hobby plan, which only supports daily triggers — a daily ping does nothing to keep a
 * service warm. Resolved by keeping this route scheduler-agnostic: it authenticates via a
 * shared `CRON_SECRET` bearer token, so either a Vercel Cron job (Pro plan, minute-level
 * schedules) or the scheduled GitHub Actions workflow at .github/workflows/health-check-cron.yml
 * (the default for Hobby-tier deployments) can trigger it the same way.
 */
export async function GET(request: Request) {
  return withApiErrorHandling(async () => {
    const rejection = rejectUnauthorizedCron(request);
    if (rejection) return rejection;

    const { report, failed } = await runHealthCheck();
    // A 200 must mean checks were recorded, because the workflow only looks at the status code.
    if (failed) return apiOk({ error: "No backend check could be recorded", ...report }, 500);
    return apiOk(report);
  });
}

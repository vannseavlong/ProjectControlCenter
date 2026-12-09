import { projectsTable } from "@pcc/db";
import type { Project, ProjectStatus } from "@pcc/types";
import { apiError, apiOk, withApiErrorHandling } from "@/lib/api-response";
import { getLatestDeployment } from "@/lib/vercel";
import { recordPingResult } from "@/lib/ping-record";
import { pingHealth } from "@/lib/render";

/** Give the ping loop over every backend project room to run past the default 10s serverless limit (Vercel Pro+; ignored on Hobby). */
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
    const cronSecret = process.env.CRON_SECRET;
    if (cronSecret) {
      const authHeader = request.headers.get("authorization");
      if (authHeader !== `Bearer ${cronSecret}`) {
        return apiError(401, "Unauthorized");
      }
    }

    const backendProjects = await projectsTable().findMany({ where: { type: "backend" } });
    const results: Array<{ project_id: string; status: ProjectStatus }> = [];

    // Sequential, not Promise.all — avoids bursting concurrent writes at Sheets' 60 reads/min
    // quota (plan §11) when the project roster grows past a handful of rows.
    for (const project of backendProjects) {
      const status = await checkProject(project);
      if (status) results.push(status);
    }

    const deploysRecorded = await recordDeployStates();

    return apiOk({ checked: results.length, results, deploysRecorded });
  });
}

async function checkProject(project: Project): Promise<{ project_id: string; status: ProjectStatus } | null> {
  if (!project.url) return null;

  const result = await pingHealth(project.url);
  const { status } = await recordPingResult(project, result);

  return { project_id: project._id, status };
}

/**
 * Stores each Vercel frontend's latest deploy state so GET /api/widget/summary never calls Vercel
 * live. Best-effort: a missing token, a Vercel hiccup, or `deploy_state` columns not yet added to
 * the sheet (`pnpm --filter @pcc/db db:sync`) must never fail the uptime check above.
 */
async function recordDeployStates(): Promise<number> {
  let recorded = 0;
  try {
    const frontends = await projectsTable().findMany({ where: { type: "frontend", platform: "vercel" } });
    for (const project of frontends) {
      if (!project.vercel_project_id) continue;
      try {
        const deployment = await getLatestDeployment(project.vercel_project_id);
        if (!deployment) continue;
        await projectsTable().update({
          where: { _id: project._id },
          data: { deploy_state: deployment.readyState.toLowerCase(), deploy_checked: new Date().toISOString() },
        });
        recorded += 1;
      } catch {
        // skip this project, keep going
      }
    }
  } catch {
    // roster read failed — nothing to record
  }
  return recorded;
}

# Later work, in order

| ID | Task | Why | Start when |
|---|---|---|---|
| PCC-05 | Reliable scheduler (external free service or GitHub schedule) | Statuses go stale without it | PCC-01 verified in production and the owner agrees |
| PCC-06 | Fill in Vercel project IDs | All frontends use a plain URL check, so failed deploys are invisible | Owner has the IDs; `VERCEL_API_TOKEN` confirmed |
| PCC-07 | Money by project: collected, invoiced and estimated kept apart, costs, completeness | Spec 05 section 3 | One project keeps a real ledger |
| PCC-08 | Growth Ops and YouTube numbers, read from their own source | Spec 05 section 3 | Growth Ops stats job runs reliably for 2 weeks |
| PCC-09 | Alert after repeated failures | Spec 05 section 5 | PCC-05 done |
| PCC-10 | Settings page saves Render and Vercel tokens that no code reads | The page implies they work; the code reads environment variables | Next PCC slice |
| PCC-11 | Agent run history with approval state | Spec 05 phase 4. The bridge runs with `bypassPermissions` | Agent features are used weekly |
| PCC-12 | Backup and restore note for the admin sheet | Spec 05 section 6 | Next PCC slice |

import type { LucideIcon } from "lucide-react";
import { CalendarClock, CircleCheck, Eye, OctagonAlert, Scale } from "lucide-react";
import { Card, cn } from "@pcc/ui";
import type { AttentionItem, AttentionKind } from "@/lib/portfolio";

const KINDS: Record<AttentionKind, { label: string; icon: LucideIcon; className: string }> = {
  blocker: { label: "Blocker", icon: OctagonAlert, className: "text-status-down" },
  milestone_overdue: { label: "Milestone overdue", icon: CalendarClock, className: "text-status-down" },
  decision_due: { label: "Decision due", icon: Scale, className: "text-status-sleeping" },
  review_due: { label: "Needs review", icon: Eye, className: "text-muted-foreground" },
};

export function PortfolioAttention({ items }: { items: AttentionItem[] }) {
  return (
    <Card className="space-y-3">
      <h2 className="text-sm font-semibold">Needs attention{items.length > 0 ? ` (${items.length})` : ""}</h2>
      {items.length === 0 ? (
        <p className="flex items-start gap-2 text-sm text-muted-foreground">
          <CircleCheck className="mt-0.5 size-4 shrink-0" aria-hidden />
          No blockers, overdue milestones, due decisions or old reviews in the values entered below.
        </p>
      ) : (
        <ul className="divide-y divide-border">
          {items.map((item) => {
            const { label, icon: Icon, className } = KINDS[item.kind];
            return (
              <li key={`${item.slug}-${item.kind}`} className="flex items-start gap-3 py-2 first:pt-0 last:pb-0">
                <Icon className={cn("mt-0.5 size-4 shrink-0", className)} aria-hidden />
                <div className="min-w-0 flex-1 text-sm">
                  <p>
                    <span className={cn("font-medium", className)}>{label}</span>
                    <span className="text-muted-foreground"> · </span>
                    <a href={`#project-${item.slug}`} className="break-words font-medium hover:text-primary hover:underline">
                      {item.name}
                    </a>
                  </p>
                  <p className="break-words text-muted-foreground">{item.detail}</p>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

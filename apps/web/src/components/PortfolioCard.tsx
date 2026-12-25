import type { ReactNode } from "react";
import { ExternalLink } from "lucide-react";
import { Badge, Card, StatusDot, cn, type StatusDotTone } from "@pcc/ui";
import type { PortfolioHealth, PortfolioItem } from "@pcc/types";
import { PortfolioEditDialog } from "@/components/PortfolioEditDialog";
import { HEALTH_LABELS, NOT_SET, autoUpdateLabel, displayValue, isMilestoneOverdue, reviewedLabel } from "@/lib/portfolio";

const HEALTH_TONES: Record<PortfolioHealth, StatusDotTone> = {
  green: "up",
  amber: "sleeping",
  red: "down",
  unknown: "unknown",
};

interface FieldProps {
  label: string;
  missing: boolean;
  /** Long text takes the full row on a phone. */
  wide?: boolean;
  children: ReactNode;
}

function Field({ label, missing, wide = false, children }: FieldProps) {
  return (
    <div className={cn("min-w-0", wide && "col-span-2 sm:col-span-1")}>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className={cn("break-words text-sm", missing && "italic text-muted-foreground")}>{children}</dd>
    </div>
  );
}

export function PortfolioCard({ item, today }: { item: PortfolioItem; today: string }) {
  const overdue = isMilestoneOverdue(item, today);
  const autoLabel = autoUpdateLabel(item, today);
  const decisionDue = item.decision_due !== null && item.decision_due <= today;

  return (
    <Card id={`project-${item.slug}`} className="min-w-0 scroll-mt-20 space-y-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-2">
          <h3 className="break-words font-semibold">{item.name}</h3>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Badge variant="secondary">{item.priority ? `Priority ${item.priority}` : "Priority not set"}</Badge>
            <Badge variant="outline">{item.status ? displayValue("status", item.status) : "Status not set"}</Badge>
            <StatusDot tone={HEALTH_TONES[item.health]} label={`Health: ${HEALTH_LABELS[item.health]}`} />
          </div>
        </div>
        <PortfolioEditDialog item={item} />
      </div>

      <dl className="grid grid-cols-2 gap-3">
        <Field label="Next milestone" missing={!item.next_milestone} wide>
          {item.next_milestone ?? NOT_SET}
        </Field>
        <Field label="Blocker" missing={!item.blocker} wide>
          {item.blocker ?? NOT_SET}
        </Field>
        <Field label="Milestone due" missing={!item.milestone_due}>
          {displayValue("milestone_due", item.milestone_due)}
          {overdue ? <span className="font-medium text-status-down"> (overdue)</span> : null}
        </Field>
        <Field label="Decision due" missing={!item.decision_due}>
          {displayValue("decision_due", item.decision_due)}
          {decisionDue ? <span className="font-medium text-status-sleeping"> (due)</span> : null}
        </Field>
        <Field label="Decision" missing={false}>
          {displayValue("decision", item.decision)}
        </Field>
        <Field label="Owner" missing={!item.owner}>
          {item.owner ?? NOT_SET}
        </Field>
        <Field label="Source of truth" missing={!item.source_url}>
          {item.source_url ? (
            <a
              href={item.source_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex max-w-full items-center gap-1 text-primary hover:underline"
            >
              <span className="min-w-0 break-words">{item.source_label ?? new URL(item.source_url).hostname}</span>
              <ExternalLink className="size-3 shrink-0" aria-hidden />
            </a>
          ) : (
            (item.source_label ?? NOT_SET)
          )}
        </Field>
        <Field label="Money" missing>
          Not tracked yet
        </Field>
      </dl>

      <div className="space-y-0.5 text-xs text-muted-foreground">
        <p>{reviewedLabel(item, today)}</p>
        {autoLabel ? <p>{autoLabel}</p> : null}
      </div>
    </Card>
  );
}

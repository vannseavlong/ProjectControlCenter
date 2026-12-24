"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Pencil, Plus } from "lucide-react";
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Textarea,
} from "@pcc/ui";
import type { PortfolioItem } from "@pcc/types";
import { useSavePortfolio } from "@/hooks/usePortfolio";
import {
  DECISION_LABELS,
  FIELD_LABELS,
  HEALTH_LABELS,
  NOT_SET,
  PRIORITIES,
  STATUS_LABELS,
  parsePortfolioItems,
  type PortfolioField,
} from "@/lib/portfolio";

/** Radix Select does not allow an empty value. */
const NONE = "none";
const PRIORITY_LABELS = Object.fromEntries(PRIORITIES.map((p) => [String(p), String(p)]));

/** What the server stores when a new project leaves these out. */
const NEW_PROJECT: Partial<PortfolioItem> = { health: "unknown", decision: "undecided" };

type FormValues = Record<PortfolioField | "slug", string>;

function toFormValues(item: Partial<PortfolioItem> = NEW_PROJECT): FormValues {
  const fields = Object.keys(FIELD_LABELS) as PortfolioField[];
  return Object.fromEntries([
    ["slug", item.slug ?? ""],
    ...fields.map((field) => [field, String(item[field] ?? "")]),
  ]) as FormValues;
}

/** Only what the user changed, so a save never overwrites a field edited in the sheet meanwhile. */
function changedFields(values: FormValues, initial: FormValues): Record<string, unknown> {
  const changed = Object.entries(values).filter(([field, value]) => value !== initial[field as PortfolioField]);
  return Object.fromEntries(
    changed.map(([field, value]) => [field, field === "priority" && value !== "" ? Number(value) : value]),
  );
}

/** Import messages name the item and the JSON field. The form shows one item with screen labels. */
function toFormMessage(message: string): string {
  return message
    .replace(/^Item 1[^:]*: /, "")
    .replace(/^slug\b/, "Slug")
    .replace(/^[a-z_]+/, (field) => FIELD_LABELS[field as PortfolioField] ?? field);
}

function FormRow({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

function PortfolioForm({ item, takenSlugs, onDone }: { item?: PortfolioItem; takenSlugs: string[]; onDone: () => void }) {
  const [initial] = useState(() => toFormValues(item));
  const [values, setValues] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const savePortfolio = useSavePortfolio();

  const set = (field: PortfolioField | "slug") => (value: string) =>
    setValues((current) => ({ ...current, [field]: value }));

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    if (!item && takenSlugs.includes(values.slug.trim())) {
      setError("Another project already uses this slug.");
      return;
    }
    const parsed = parsePortfolioItems({ ...changedFields(values, initial), slug: item?.slug ?? values.slug });
    if (!parsed.ok) {
      setError(parsed.errors.map(toFormMessage).join(". "));
      return;
    }
    setError(null);
    savePortfolio.mutate(parsed.items, { onSuccess: onDone, onError: (cause: Error) => setError(cause.message) });
  }

  const text = (field: PortfolioField | "slug", props: Partial<React.ComponentProps<typeof Input>> = {}) => (
    <Input id={`portfolio-${field}`} value={values[field]} onChange={(e) => set(field)(e.target.value)} {...props} />
  );
  const select = (field: PortfolioField, labels: Record<string, string>, clearable: boolean) => (
    <Select value={values[field] || NONE} onValueChange={(value) => set(field)(value === NONE ? "" : value)}>
      <SelectTrigger id={`portfolio-${field}`} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {clearable ? <SelectItem value={NONE}>{NOT_SET}</SelectItem> : null}
        {Object.entries(labels).map(([value, label]) => (
          <SelectItem key={value} value={value}>
            {label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  return (
    <form onSubmit={handleSubmit} className="min-w-0">
      <DialogHeader>
        <DialogTitle className="break-words pr-6">{item ? `Edit ${item.name}` : "Add a project"}</DialogTitle>
        <DialogDescription>Saving also marks the project as reviewed today.</DialogDescription>
      </DialogHeader>

      <div className="grid grid-cols-1 gap-4 py-4 sm:grid-cols-2">
        <FormRow id="portfolio-name" label={FIELD_LABELS.name}>
          {text("name", { required: true, maxLength: 100 })}
        </FormRow>
        {item ? null : (
          <FormRow id="portfolio-slug" label="Slug (cannot be changed later)">
            {text("slug", { required: true, maxLength: 60, placeholder: "my-project", autoCapitalize: "none" })}
          </FormRow>
        )}
        <FormRow id="portfolio-priority" label="Priority (1 is highest)">
          {select("priority", PRIORITY_LABELS, true)}
        </FormRow>
        <FormRow id="portfolio-status" label={FIELD_LABELS.status}>
          {select("status", STATUS_LABELS, true)}
        </FormRow>
        <FormRow id="portfolio-health" label={FIELD_LABELS.health}>
          {select("health", HEALTH_LABELS, false)}
        </FormRow>
        <FormRow id="portfolio-decision" label={FIELD_LABELS.decision}>
          {select("decision", DECISION_LABELS, false)}
        </FormRow>
        <FormRow id="portfolio-decision_due" label={FIELD_LABELS.decision_due}>
          {text("decision_due", { type: "date" })}
        </FormRow>
        <FormRow id="portfolio-next_milestone" label={FIELD_LABELS.next_milestone}>
          {text("next_milestone", { maxLength: 300 })}
        </FormRow>
        <FormRow id="portfolio-milestone_due" label={FIELD_LABELS.milestone_due}>
          {text("milestone_due", { type: "date" })}
        </FormRow>
        <div className="sm:col-span-2">
          <FormRow id="portfolio-blocker" label={FIELD_LABELS.blocker}>
            <Textarea
              id="portfolio-blocker"
              maxLength={500}
              value={values.blocker}
              onChange={(e) => set("blocker")(e.target.value)}
            />
          </FormRow>
        </div>
        <FormRow id="portfolio-owner" label={FIELD_LABELS.owner}>
          {text("owner", { maxLength: 80 })}
        </FormRow>
        <FormRow id="portfolio-source_label" label={FIELD_LABELS.source_label}>
          {text("source_label", { maxLength: 80 })}
        </FormRow>
        <div className="sm:col-span-2">
          <FormRow id="portfolio-source_url" label={FIELD_LABELS.source_url}>
            {text("source_url", { type: "url", maxLength: 500, placeholder: "https://…" })}
          </FormRow>
        </div>
      </div>

      {error ? (
        <p role="alert" className="break-words pb-4 text-sm text-destructive">
          {error}
        </p>
      ) : null}

      <DialogFooter>
        <Button type="submit" disabled={savePortfolio.isPending}>
          {savePortfolio.isPending ? "Saving…" : item ? "Save and mark reviewed" : "Add project"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Edits `item`, or adds a new project when it is left out. The form mounts fresh on every open. */
export function PortfolioEditDialog({ item, takenSlugs = [] }: { item?: PortfolioItem; takenSlugs?: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {item ? (
          <Button variant="secondary" className="shrink-0 gap-1.5" aria-label={`Edit ${item.name}`}>
            <Pencil className="size-3.5" aria-hidden />
            Edit
          </Button>
        ) : (
          <Button className="gap-1.5">
            <Plus className="size-4" aria-hidden />
            Add project
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <PortfolioForm item={item} takenSlugs={takenSlugs} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

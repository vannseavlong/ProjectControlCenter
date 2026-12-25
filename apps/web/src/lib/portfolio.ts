import type {
  PortfolioDecision,
  PortfolioHealth,
  PortfolioItem,
  PortfolioItemInput,
  PortfolioRow,
  PortfolioStatus,
} from "@pcc/types";

/** Portfolio rules: validation, reading sheet rows, and what needs attention. No I/O, no JSX. */

export const STATUS_LABELS: Record<PortfolioStatus, string> = {
  BACKLOG: "Backlog",
  READY: "Ready",
  IN_PROGRESS: "In progress",
  BLOCKED: "Blocked",
  IN_REVIEW: "In review",
  DONE: "Done",
  PAUSED: "Paused",
  CANCELLED: "Cancelled",
};
export const HEALTH_LABELS: Record<PortfolioHealth, string> = {
  green: "Green",
  amber: "Amber",
  red: "Red",
  unknown: "Unknown",
};
export const DECISION_LABELS: Record<PortfolioDecision, string> = {
  continue: "Continue",
  improve: "Improve",
  pause: "Pause",
  stop: "Stop",
  undecided: "Undecided",
};
export const PRIORITIES = [1, 2, 3, 4, 5, 6, 7];
export const NOT_SET = "Not set";

export const MAX_ITEMS = 50;
/** A project not saved for this many days asks for a review. */
export const REVIEW_AFTER_DAYS = 14;
/** The owner's calendar. "Overdue" must not depend on where the server or browser runs. */
const OWNER_TIME_ZONE = "Asia/Phnom_Penh";

const SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TEXT_LIMITS = {
  next_milestone: 300,
  blocker: 500,
  owner: 80,
  source_label: 80,
} as const;
const SLUG_LIMIT = 60;
const NAME_LIMIT = 100;
const URL_LIMIT = 500;

/** Every field an item can carry, with the word used for it on screen. */
export const FIELD_LABELS = {
  name: "Name",
  priority: "Priority",
  status: "Status",
  health: "Health",
  decision: "Decision",
  next_milestone: "Next milestone",
  milestone_due: "Milestone due",
  blocker: "Blocker",
  decision_due: "Decision due",
  owner: "Owner",
  source_url: "Source link",
  source_label: "Source name",
} satisfies Record<Exclude<keyof PortfolioItemInput, "slug">, string>;

export type PortfolioField = keyof typeof FIELD_LABELS;
const FIELDS = Object.keys(FIELD_LABELS) as PortfolioField[];
/** Set by the server or the sheet. Accepted and ignored, so an exported item can be imported again. */
const SERVER_FIELDS = new Set(["reviewed_at", "auto_updated_at", "_id", "_created_at", "_updated_at"]);

// ---- Values ------------------------------------------------------------------------------------

function isKeyOf<T extends string>(labels: Record<T, string>, value: unknown): value is T {
  return typeof value === "string" && Object.hasOwn(labels, value);
}

/** A real calendar day written `YYYY-MM-DD` (so not 2027-02-30). */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^2\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** https only, no embedded login. This value becomes an `href`, so `javascript:` must never pass. */
export function isSafeLink(value: unknown): value is string {
  if (typeof value !== "string" || !/^https:\/\//i.test(value) || /\s/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.username === "" && url.password === "";
  } catch {
    return false;
  }
}

function isPriority(value: unknown): value is number {
  return typeof value === "number" && PRIORITIES.includes(value);
}

// ---- Reading the sheet -------------------------------------------------------------------------

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

function timestampOrNull(value: unknown): string | null {
  const moment = typeof value === "string" ? new Date(value) : null;
  return moment && !Number.isNaN(moment.getTime()) ? moment.toISOString() : null;
}

/**
 * Cells can be edited by hand. A value that breaks a rule is read as missing, so the page says
 * "Not set" rather than showing a wrong date, an unknown status or an unsafe link.
 */
export function rowsToItems(rows: PortfolioRow[]): PortfolioItem[] {
  const bySlug = new Map<string, PortfolioItem>();
  for (const row of rows) {
    const slug = textOrNull(row.slug);
    if (!slug || bySlug.has(slug)) continue;
    bySlug.set(slug, {
      slug,
      name: textOrNull(row.name) ?? slug,
      priority: isPriority(Number(row.priority)) ? Number(row.priority) : null,
      status: isKeyOf(STATUS_LABELS, row.status) ? row.status : null,
      health: isKeyOf(HEALTH_LABELS, row.health) ? row.health : "unknown",
      decision: isKeyOf(DECISION_LABELS, row.decision) ? row.decision : "undecided",
      next_milestone: textOrNull(row.next_milestone),
      milestone_due: isCalendarDate(row.milestone_due) ? row.milestone_due : null,
      blocker: textOrNull(row.blocker),
      decision_due: isCalendarDate(row.decision_due) ? row.decision_due : null,
      owner: textOrNull(row.owner),
      source_url: isSafeLink(row.source_url) ? row.source_url : null,
      source_label: textOrNull(row.source_label),
      reviewed_at: timestampOrNull(row.reviewed_at),
      auto_updated_at: timestampOrNull(row.auto_updated_at),
    });
  }
  return sortByPriority([...bySlug.values()]);
}

/** Priority 1 first, projects without a priority last, then by name. */
export function sortByPriority(items: PortfolioItem[]): PortfolioItem[] {
  return [...items].sort(
    (a, b) => (a.priority ?? Infinity) - (b.priority ?? Infinity) || a.name.localeCompare(b.name) || 0,
  );
}

// ---- Validating input --------------------------------------------------------------------------

export type ParseResult = { ok: true; items: PortfolioItemInput[] } | { ok: false; errors: string[] };

function checkField(field: PortfolioField, value: unknown): { value: unknown } | { error: string } {
  const trimmed = typeof value === "string" ? value.trim() : value;
  if (trimmed === null || trimmed === "") {
    return field === "name" ? { error: "name cannot be empty" } : { value: null };
  }
  const oneOf = (labels: Record<string, string>) =>
    isKeyOf(labels, trimmed) ? { value: trimmed } : { error: `${field} must be one of: ${Object.keys(labels).join(", ")}` };

  switch (field) {
    case "priority":
      return isPriority(trimmed) ? { value: trimmed } : { error: "priority must be a whole number from 1 to 7" };
    case "status":
      return oneOf(STATUS_LABELS);
    case "health":
      return oneOf(HEALTH_LABELS);
    case "decision":
      return oneOf(DECISION_LABELS);
    case "milestone_due":
    case "decision_due":
      return isCalendarDate(trimmed) ? { value: trimmed } : { error: `${field} must be a real date written YYYY-MM-DD` };
    case "source_url":
      if (!isSafeLink(trimmed)) return { error: "source_url must be a link that starts with https://" };
      return trimmed.length <= URL_LIMIT
        ? { value: trimmed }
        : { error: `source_url must be ${URL_LIMIT} characters or fewer` };
    default: {
      const limit = field === "name" ? NAME_LIMIT : TEXT_LIMITS[field];
      if (typeof trimmed !== "string") return { error: `${field} must be text` };
      return trimmed.length <= limit ? { value: trimmed } : { error: `${field} must be ${limit} characters or fewer` };
    }
  }
}

function parseItem(raw: unknown, label: string): { item: PortfolioItemInput } | { errors: string[] } {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { errors: [`${label}: must be an object`] };
  const { slug: rawSlug, ...fields } = raw as Record<string, unknown>;
  const slug = typeof rawSlug === "string" ? rawSlug.trim() : "";
  if (!SLUG_PATTERN.test(slug) || slug.length > SLUG_LIMIT) {
    return {
      errors: [`${label}: slug must be lower-case letters, digits and hyphens, ${SLUG_LIMIT} characters or fewer`],
    };
  }

  const errors: string[] = [];
  const values: Record<string, unknown> = { slug };
  for (const [key, value] of Object.entries(fields)) {
    if (SERVER_FIELDS.has(key)) continue;
    if (!isKeyOf(FIELD_LABELS, key)) {
      errors.push(`${label} (${slug}): unknown field "${key.slice(0, 40)}"`);
      continue;
    }
    const checked = checkField(key, value);
    if ("error" in checked) errors.push(`${label} (${slug}): ${checked.error}`);
    else values[key] = checked.value;
  }
  // Every key was checked against FIELD_LABELS and every value by checkField.
  return errors.length > 0 ? { errors } : { item: values as unknown as PortfolioItemInput };
}

/**
 * Accepts one item, an array of items, or `{ "items": [...] }`. Reports every problem at once and
 * returns items only when all of them are valid. Used by the API and by the import preview.
 */
export function parsePortfolioItems(body: unknown): ParseResult {
  let list: unknown[];
  if (Array.isArray(body)) {
    list = body;
  } else if (typeof body === "object" && body !== null && "items" in body) {
    if (!Array.isArray(body.items)) return { ok: false, errors: ['"items" must be a list'] };
    list = body.items;
  } else {
    list = [body];
  }
  if (list.length === 0) return { ok: false, errors: ["There are no projects in the list"] };
  if (list.length > MAX_ITEMS) return { ok: false, errors: [`At most ${MAX_ITEMS} projects can be saved at once`] };

  const items: PortfolioItemInput[] = [];
  const errors: string[] = [];
  const seen = new Set<string>();
  list.forEach((raw, index) => {
    const label = `Item ${index + 1}`;
    const parsed = parseItem(raw, label);
    if ("errors" in parsed) {
      errors.push(...parsed.errors);
    } else if (seen.has(parsed.item.slug)) {
      errors.push(`${label} (${parsed.item.slug}): the same slug is in the list twice`);
    } else {
      seen.add(parsed.item.slug);
      items.push(parsed.item);
    }
  });
  return errors.length > 0 ? { ok: false, errors } : { ok: true, items };
}

/**
 * What the daily update may change. Priority, decision, owner and names stay with the owner. A list
 * of what is allowed, so a field added later is closed to the update until someone adds it here.
 */
const AUTO_UPDATE_FIELDS: ReadonlySet<string> = new Set<PortfolioField>([
  "status",
  "health",
  "next_milestone",
  "milestone_due",
  "blocker",
]);

/** The body of the daily update: the import rules, limited to `AUTO_UPDATE_FIELDS`. */
export function parseAutoUpdate(body: unknown): ParseResult {
  const parsed = parsePortfolioItems(body);
  if (!parsed.ok) return parsed;
  const errors = parsed.items.flatMap(({ slug, ...fields }) =>
    Object.keys(fields)
      .filter((field) => !AUTO_UPDATE_FIELDS.has(field))
      .map((field) => `${slug}: ${field} can only be changed on the Portfolio page`),
  );
  return errors.length > 0 ? { ok: false, errors } : parsed;
}

export interface SavePlan {
  creates: PortfolioItemInput[];
  updates: PortfolioItemInput[];
  errors: string[];
}

/** Splits valid input into new and existing projects. A new project needs a name. */
export function planSave(items: PortfolioItemInput[], existingSlugs: Iterable<string>): SavePlan {
  const known = new Set(existingSlugs);
  const creates = items.filter((item) => !known.has(item.slug));
  return {
    creates,
    updates: items.filter((item) => known.has(item.slug)),
    errors: creates.filter((item) => !item.name).map((item) => `${item.slug}: a new project needs a name`),
  };
}

// ---- Showing values ----------------------------------------------------------------------------

/** A stored value in plain words, or "Not set". */
export function displayValue(field: PortfolioField, value: unknown): string {
  if (value === null || value === undefined || value === "") {
    if (field === "health") return HEALTH_LABELS.unknown;
    if (field === "decision") return DECISION_LABELS.undecided;
    return NOT_SET;
  }
  if (field === "status" && isKeyOf(STATUS_LABELS, value)) return STATUS_LABELS[value];
  if (field === "health" && isKeyOf(HEALTH_LABELS, value)) return HEALTH_LABELS[value];
  if (field === "decision" && isKeyOf(DECISION_LABELS, value)) return DECISION_LABELS[value];
  if ((field === "milestone_due" || field === "decision_due") && isCalendarDate(value)) return formatDate(value);
  return String(value);
}

export interface FieldChange {
  field: PortfolioField;
  from: string;
  to: string;
}

/** What saving `input` would change on `current`, in plain words. For the import preview. */
export function listChanges(input: PortfolioItemInput, current: PortfolioItem): FieldChange[] {
  return FIELDS.filter((field) => field in input)
    .map((field) => ({
      field,
      from: displayValue(field, current[field]),
      to: displayValue(field, input[field]),
    }))
    .filter((change) => change.from !== change.to);
}

/** `2027-01-05` as "5 Jan 2027". Formatted in UTC so the day never shifts. */
export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

// ---- Dates and attention -----------------------------------------------------------------------

/** The calendar date in the owner's time zone at a moment in time. */
export function ownerDate(moment: Date | string = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: OWNER_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(moment));
}

/** Whole calendar days from one `YYYY-MM-DD` to another. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export type AttentionKind = "blocker" | "milestone_overdue" | "decision_due" | "review_due";

export interface AttentionItem {
  kind: AttentionKind;
  slug: string;
  name: string;
  detail: string;
}

/** Also the display order: what stops work comes first. */
const ATTENTION_ORDER: AttentionKind[] = ["blocker", "milestone_overdue", "decision_due", "review_due"];
/** Work is not moving on purpose, so a passed milestone or an old review is not a problem. */
const INACTIVE_STATUSES: ReadonlySet<PortfolioStatus | null> = new Set(["PAUSED", "DONE", "CANCELLED"] as const);

export function daysLabel(days: number): string {
  return `${days} day${days === 1 ? "" : "s"}`;
}

export function isMilestoneOverdue(item: PortfolioItem, today: string): boolean {
  return item.milestone_due !== null && item.milestone_due < today && !INACTIVE_STATUSES.has(item.status);
}

export function reviewedLabel(item: PortfolioItem, today: string): string {
  if (!item.reviewed_at) return "Never reviewed by you";
  const days = daysBetween(ownerDate(item.reviewed_at), today);
  return days <= 0 ? "Reviewed by you today" : `Reviewed by you ${daysLabel(days)} ago`;
}

/** The update runs daily, so from this age on a run was missed. */
const AUTO_UPDATE_LATE_DAYS = 2;

/** When the daily update last confirmed this project, or null if it never has. */
export function autoUpdateLabel(item: PortfolioItem, today: string): string | null {
  if (!item.auto_updated_at) return null;
  const days = daysBetween(ownerDate(item.auto_updated_at), today);
  if (days <= 0) return "Updated automatically today";
  const label = `Updated automatically ${daysLabel(days)} ago`;
  return days >= AUTO_UPDATE_LATE_DAYS ? `${label}, may be out of date` : label;
}

function attentionFor(item: PortfolioItem, today: string): AttentionItem[] {
  const found: AttentionItem[] = [];
  const add = (kind: AttentionKind, detail: string) => found.push({ kind, slug: item.slug, name: item.name, detail });

  if (item.blocker) add("blocker", item.blocker);
  else if (item.status === "BLOCKED") add("blocker", "Blocked, but the reason is not set");

  if (item.milestone_due && isMilestoneOverdue(item, today)) {
    const late = daysLabel(daysBetween(item.milestone_due, today));
    add("milestone_overdue", `${item.next_milestone ?? "Milestone not named"}, ${late} late`);
  }

  if (item.decision_due && item.decision_due <= today) {
    const late = daysBetween(item.decision_due, today);
    add("decision_due", late === 0 ? "Due today" : `${daysLabel(late)} late`);
  }

  if (!INACTIVE_STATUSES.has(item.status)) {
    if (!item.reviewed_at) add("review_due", "Never reviewed");
    else {
      const days = daysBetween(ownerDate(item.reviewed_at), today);
      if (days >= REVIEW_AFTER_DAYS) add("review_due", `Last reviewed ${daysLabel(days)} ago`);
    }
  }
  return found;
}

/** Everything that needs the owner, most urgent kind first, then by project priority. */
export function listAttention(items: PortfolioItem[], today: string): AttentionItem[] {
  return sortByPriority(items)
    .flatMap((item) => attentionFor(item, today))
    .sort((a, b) => ATTENTION_ORDER.indexOf(a.kind) - ATTENTION_ORDER.indexOf(b.kind));
}

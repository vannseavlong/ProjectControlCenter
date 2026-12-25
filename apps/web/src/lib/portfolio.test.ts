import { describe, expect, it } from "vitest";
import type { PortfolioItem, PortfolioRow } from "@pcc/types";
import {
  MAX_ITEMS,
  autoUpdateLabel,
  daysBetween,
  displayValue,
  formatDate,
  isCalendarDate,
  isSafeLink,
  listAttention,
  listChanges,
  ownerDate,
  parsePortfolioItems,
  planSave,
  reviewedLabel,
  rowsToItems,
} from "./portfolio";

const TODAY = "2027-03-15";

function item(overrides: Partial<PortfolioItem> = {}): PortfolioItem {
  return {
    slug: "lemonade-stand",
    name: "Lemonade Stand",
    priority: 1,
    status: "IN_PROGRESS",
    health: "green",
    decision: "continue",
    next_milestone: "Open the second stand",
    milestone_due: null,
    blocker: null,
    decision_due: null,
    owner: "Sam Example",
    source_url: null,
    source_label: null,
    reviewed_at: "2027-03-14T03:00:00.000Z",
    auto_updated_at: null,
    ...overrides,
  };
}

function errorsFor(fields: Record<string, unknown>): string {
  const result = parsePortfolioItems({ slug: "kite-shop", ...fields });
  return result.ok ? "" : result.errors.join("; ");
}

const kinds = (items: PortfolioItem[]) => listAttention(items, TODAY).map((entry) => entry.kind);

describe("parsePortfolioItems", () => {
  it("accepts one item, an array, or { items }", () => {
    const expected = { ok: true, items: [{ slug: "kite-shop", name: "Kite Shop" }] };
    const raw = { slug: "kite-shop", name: " Kite Shop " };
    expect(parsePortfolioItems(raw)).toEqual(expected);
    expect(parsePortfolioItems([raw])).toEqual(expected);
    expect(parsePortfolioItems({ items: [raw] })).toEqual(expected);
  });

  it("keeps only the fields that are present, and turns blank into null", () => {
    expect(parsePortfolioItems({ slug: "kite-shop", blocker: "", owner: "  ", priority: null })).toEqual({
      ok: true,
      items: [{ slug: "kite-shop", blocker: null, owner: null, priority: null }],
    });
  });

  it.each(["", "Kite", "kite shop", "-kite", "kite--shop", "kite_shop", "a".repeat(61), 7, null, undefined])(
    "rejects slug %j",
    (slug) => expect(parsePortfolioItems({ slug, name: "Kite" }).ok).toBe(false),
  );

  it("rejects bad values with the field name", () => {
    expect(errorsFor({ name: "" })).toContain("name cannot be empty");
    expect(errorsFor({ name: 5 })).toContain("name must be text");
    for (const priority of [0, 8, 1.5, "3", true]) expect(errorsFor({ priority })).toContain("priority");
    expect(errorsFor({ status: "in_progress" })).toContain("status must be one of: BACKLOG");
    expect(errorsFor({ health: "toString" })).toContain("health");
    expect(errorsFor({ decision: ["stop"] })).toContain("decision");
    expect(errorsFor({ milestone_due: "2027-02-30" })).toContain("milestone_due");
    expect(errorsFor({ decision_due: "15/03/2027" })).toContain("decision_due");
    expect(errorsFor({ blocker: "x".repeat(501) })).toContain("500 characters");
    expect(errorsFor({ milstone: "typo" })).toContain('unknown field "milstone"');
  });

  it("ignores fields the server owns", () => {
    expect(parsePortfolioItems({ slug: "kite-shop", reviewed_at: "2020-01-01", _id: "x" })).toEqual({
      ok: true,
      items: [{ slug: "kite-shop" }],
    });
  });

  it("rejects an empty list, a long list, a repeated slug and values that are not items", () => {
    expect(parsePortfolioItems([]).ok).toBe(false);
    expect(parsePortfolioItems({ items: "no" }).ok).toBe(false);
    expect(parsePortfolioItems(null).ok).toBe(false);
    expect(parsePortfolioItems([["nested"]]).ok).toBe(false);
    const many = (count: number) => Array.from({ length: count }, (_, i) => ({ slug: `item-${i}` }));
    expect(parsePortfolioItems(many(MAX_ITEMS)).ok).toBe(true);
    expect(parsePortfolioItems(many(MAX_ITEMS + 1)).ok).toBe(false);
    expect(parsePortfolioItems([{ slug: "a" }, { slug: "a" }])).toMatchObject({
      ok: false,
      errors: ["Item 2 (a): the same slug is in the list twice"],
    });
  });

  it("reports every problem at once", () => {
    const result = parsePortfolioItems([{ slug: "a", priority: 9, health: "blue" }, { slug: "B" }, { slug: "c" }]);
    expect(result.ok ? 0 : result.errors.length).toBe(3);
  });
});

describe("isSafeLink", () => {
  it.each(["https://example.com/a?b=1", "HTTPS://example.com"])("allows %s", (url) => expect(isSafeLink(url)).toBe(true));
  it.each([
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    " https://example.com",
    "java\nscript:alert(1)",
    "data:text/html,x",
    "http://example.com",
    "//example.com",
    "https://user:pass@example.com",
    "https://",
    "https:example.com",
    42,
  ])("refuses %j", (url) => expect(isSafeLink(url)).toBe(false));
});

describe("planSave", () => {
  it("splits new and known slugs, and needs a name for new ones", () => {
    const plan = planSave([{ slug: "old" }, { slug: "new", name: "New" }, { slug: "nameless" }], ["old"]);
    expect(plan.updates).toEqual([{ slug: "old" }]);
    expect(plan.creates.map((entry) => entry.slug)).toEqual(["new", "nameless"]);
    expect(plan.errors).toEqual(["nameless: a new project needs a name"]);
  });
});

describe("rowsToItems", () => {
  const row = (values: Record<string, unknown>) => values as unknown as PortfolioRow;

  it("reads blank and broken cells as missing", () => {
    const [read] = rowsToItems([
      row({
        slug: "kite-shop",
        name: null,
        priority: Number.NaN,
        status: "Doing",
        health: null,
        decision: null,
        milestone_due: "3/15/2027",
        source_url: "javascript:alert(1)",
        reviewed_at: "soon",
        auto_updated_at: "later",
      }),
    ]);
    expect(read).toEqual({
      slug: "kite-shop",
      name: "kite-shop",
      priority: null,
      status: null,
      health: "unknown",
      decision: "undecided",
      next_milestone: null,
      milestone_due: null,
      blocker: null,
      decision_due: null,
      owner: null,
      source_url: null,
      source_label: null,
      reviewed_at: null,
      auto_updated_at: null,
    });
  });

  it("skips rows without a slug and repeated slugs, and sorts by priority", () => {
    const items = rowsToItems([
      row({ slug: "none", name: "None" }),
      row({ slug: "two", name: "Two", priority: 2 }),
      row({ slug: null, name: "Blank" }),
      row({ slug: "one", name: "One", priority: 1 }),
      row({ slug: "one", name: "Copy", priority: 3 }),
    ]);
    expect(items.map((entry) => entry.name)).toEqual(["One", "Two", "None"]);
  });
});

describe("dates", () => {
  it("checks real calendar days", () => {
    expect(isCalendarDate("2028-02-29")).toBe(true);
    expect(isCalendarDate("2027-02-29")).toBe(false);
    expect(isCalendarDate("2027-3-1")).toBe(false);
    expect(isCalendarDate("2027-03-01T00:00:00Z")).toBe(false);
  });

  it("uses the owner's day, which starts at 17:00 UTC", () => {
    expect(ownerDate("2027-03-14T16:59:59Z")).toBe("2027-03-14");
    expect(ownerDate("2027-03-14T17:00:00Z")).toBe("2027-03-15");
  });

  it("formats and counts days without shifting", () => {
    expect(formatDate("2027-01-05")).toBe("5 Jan 2027");
    expect(daysBetween("2027-02-28", "2027-03-01")).toBe(1);
  });

  it("labels the last review", () => {
    expect(reviewedLabel(item({ reviewed_at: null }), TODAY)).toBe("Never reviewed by you");
    expect(reviewedLabel(item({ reviewed_at: "2027-03-14T17:00:00Z" }), TODAY)).toBe("Reviewed by you today");
    expect(reviewedLabel(item({ reviewed_at: "2027-03-14T16:59:00Z" }), TODAY)).toBe("Reviewed by you 1 day ago");
  });

  it("labels the last automatic update, and says when a daily run was missed", () => {
    const label = (auto_updated_at: string | null) => autoUpdateLabel(item({ auto_updated_at }), TODAY);
    expect(label(null)).toBeNull();
    expect(label("2027-03-14T17:00:00Z")).toBe("Updated automatically today");
    expect(label("2027-03-14T16:59:00Z")).toBe("Updated automatically 1 day ago");
    expect(label("2027-03-12T17:00:00Z")).toBe("Updated automatically 2 days ago, may be out of date");
  });
});

describe("listAttention", () => {
  it("is empty for a healthy project", () => expect(kinds([item()])).toEqual([]));

  it("raises a milestone only after its due day", () => {
    expect(kinds([item({ milestone_due: "2027-03-15" })])).toEqual([]);
    expect(listAttention([item({ milestone_due: "2027-03-14" })], TODAY)).toMatchObject([
      { kind: "milestone_overdue", detail: "Open the second stand, 1 day late" },
    ]);
  });

  it("raises a decision on its due day", () => {
    expect(kinds([item({ decision_due: "2027-03-16" })])).toEqual([]);
    expect(listAttention([item({ decision_due: "2027-03-15" })], TODAY)).toMatchObject([{ detail: "Due today" }]);
    expect(listAttention([item({ decision_due: "2027-03-13" })], TODAY)).toMatchObject([{ detail: "2 days late" }]);
  });

  it("asks for a review after 14 days, or when there never was one", () => {
    expect(kinds([item({ reviewed_at: "2027-03-02T03:00:00Z" })])).toEqual([]);
    expect(kinds([item({ reviewed_at: "2027-03-01T03:00:00Z" })])).toEqual(["review_due"]);
    expect(kinds([item({ reviewed_at: null })])).toEqual(["review_due"]);
  });

  it("raises a blocker, also when BLOCKED has no reason", () => {
    expect(kinds([item({ blocker: "Waiting for lemons" })])).toEqual(["blocker"]);
    expect(kinds([item({ status: "BLOCKED" })])).toEqual(["blocker"]);
  });

  it.each(["PAUSED", "DONE", "CANCELLED"] as const)("%s keeps only the due decision", (status) => {
    const inactive = item({ status, milestone_due: "2027-01-01", reviewed_at: null, decision_due: "2027-03-01" });
    expect(kinds([inactive])).toEqual(["decision_due"]);
  });

  it("orders by kind, then by priority", () => {
    const late = { milestone_due: "2027-03-01" };
    const entries = listAttention(
      [
        item({ slug: "c", priority: null, ...late }),
        item({ slug: "b", priority: 2, ...late }),
        item({ slug: "a", priority: 5, blocker: "Rain" }),
      ],
      TODAY,
    );
    expect(entries.map((entry) => `${entry.kind}:${entry.slug}`)).toEqual([
      "blocker:a",
      "milestone_overdue:b",
      "milestone_overdue:c",
    ]);
  });
});

describe("listChanges", () => {
  it("shows changed fields in words, including cleared ones", () => {
    const changes = listChanges(
      { slug: "lemonade-stand", name: "Lemonade Stand", status: "PAUSED", owner: null, decision_due: "2027-04-01" },
      item(),
    );
    expect(changes).toEqual([
      { field: "status", from: "In progress", to: "Paused" },
      { field: "decision_due", from: "Not set", to: "1 Apr 2027" },
      { field: "owner", from: "Sam Example", to: "Not set" },
    ]);
  });

  it("says Not set, never zero, for missing values", () => {
    expect(displayValue("priority", null)).toBe("Not set");
    expect(displayValue("health", null)).toBe("Unknown");
  });
});

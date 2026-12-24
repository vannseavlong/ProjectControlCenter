"use client";

import { Briefcase, RefreshCw, Table2, TriangleAlert } from "lucide-react";
import { Button, Card, EmptyState, Skeleton } from "@pcc/ui";
import type { PortfolioItem } from "@pcc/types";
import { PortfolioAttention } from "@/components/PortfolioAttention";
import { PortfolioCard } from "@/components/PortfolioCard";
import { PortfolioEditDialog } from "@/components/PortfolioEditDialog";
import { PortfolioImportDialog } from "@/components/PortfolioImportDialog";
import { useCreatePortfolioTab, usePortfolio } from "@/hooks/usePortfolio";
import { listAttention, ownerDate } from "@/lib/portfolio";

function LoadingState() {
  return (
    <div className="space-y-4" role="status" aria-label="Loading portfolio">
      <Skeleton className="h-28 w-full" />
      <div className="grid gap-4 xl:grid-cols-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-64 w-full" />
        ))}
      </div>
    </div>
  );
}

function SetupState() {
  const createTab = useCreatePortfolioTab();
  return (
    <Card>
      <EmptyState
        icon={Table2}
        title="Set up the portfolio"
        description="This adds one tab named “portfolio” to your admin sheet and changes no other tab."
        action={
          <div className="space-y-2">
            <Button onClick={() => createTab.mutate()} disabled={createTab.isPending}>
              {createTab.isPending ? "Creating…" : "Create portfolio tab"}
            </Button>
            {createTab.isError ? (
              <p role="alert" className="break-words text-sm text-destructive">
                {createTab.error.message}
              </p>
            ) : null}
          </div>
        }
      />
    </Card>
  );
}

function RetryButton({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <Button variant="secondary" className="shrink-0 gap-1.5" onClick={onRetry} disabled={busy}>
      <RefreshCw className="size-4" aria-hidden />
      {busy ? "Trying…" : "Try again"}
    </Button>
  );
}

function PortfolioList({ items }: { items: PortfolioItem[] }) {
  const today = ownerDate();
  return (
    <>
      <PortfolioAttention items={listAttention(items, today)} />
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Projects by priority</h2>
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
          {items.map((item) => (
            <PortfolioCard key={item.slug} item={item} today={today} />
          ))}
        </div>
      </section>
    </>
  );
}

export default function PortfolioPage() {
  const { data, error, isFetching, fetchStatus, refetch } = usePortfolio();
  const offline = fetchStatus === "paused";
  const problem = error?.message ?? (offline ? "You are offline." : null);
  const items = data?.items ?? [];

  let content;
  if (!data) {
    content = problem ? (
      <Card>
        <EmptyState
          icon={TriangleAlert}
          title="The portfolio could not be loaded"
          description={problem}
          action={<RetryButton onRetry={() => void refetch()} busy={isFetching} />}
        />
      </Card>
    ) : (
      <LoadingState />
    );
  } else if (!data.ready) {
    content = <SetupState />;
  } else if (items.length === 0) {
    content = (
      <Card>
        <EmptyState
          icon={Briefcase}
          title="No projects yet"
          description="Import your project list, or add projects one at a time."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              <PortfolioImportDialog existing={items} />
              <PortfolioEditDialog />
            </div>
          }
        />
      </Card>
    );
  } else {
    content = <PortfolioList items={items} />;
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold">Portfolio</h1>
        {items.length > 0 ? (
          <div className="flex items-center gap-2">
            <PortfolioImportDialog existing={items} />
            <PortfolioEditDialog takenSlugs={items.map((item) => item.slug)} />
          </div>
        ) : null}
      </div>

      {data && problem ? (
        <Card role="alert" className="flex flex-wrap items-center justify-between gap-3 border-status-sleeping/40">
          <p className="min-w-0 flex-1 break-words text-sm">
            <span className="font-medium">Could not refresh. This may be out of date.</span>{" "}
            <span className="text-muted-foreground">{problem}</span>
          </p>
          <RetryButton onRetry={() => void refetch()} busy={isFetching} />
        </Card>
      ) : null}

      {content}
    </div>
  );
}

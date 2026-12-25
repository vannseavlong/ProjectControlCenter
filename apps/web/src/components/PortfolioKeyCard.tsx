"use client";

import { useState } from "react";
import { Badge, Button, Card, Input, Label, Skeleton, toast } from "@pcc/ui";
import { useCreatePortfolioKey, usePortfolioKeyStatus, useRevokePortfolioKey } from "@/hooks/usePortfolioKey";

export function PortfolioKeyCard() {
  const { data: status, isLoading, error } = usePortfolioKeyStatus();
  const create = useCreatePortfolioKey();
  const revoke = useRevokePortfolioKey();
  // Held only in component state: the server keeps just a hash, so this is the one chance to copy it.
  const [freshKey, setFreshKey] = useState<string | null>(null);

  function handleCreate() {
    if (status?.configured && !window.confirm("Replace the key? The daily update stops until the new key is saved.")) {
      return;
    }
    create.mutate(undefined, { onSuccess: ({ token }) => setFreshKey(token) });
  }

  function handleRevoke() {
    if (!window.confirm("Revoke the key? The daily update of the Portfolio page stops.")) return;
    revoke.mutate(undefined, { onSuccess: () => setFreshKey(null) });
  }

  async function handleCopy(key: string) {
    try {
      await navigator.clipboard.writeText(key);
      toast.success("Key copied");
    } catch {
      toast.error("Could not copy. Select the key and copy it by hand.");
    }
  }

  let content;
  if (isLoading) {
    content = <Skeleton className="h-9 w-full" />;
  } else if (!status) {
    content = (
      <p role="alert" className="break-words text-sm text-destructive">
        The key status could not be loaded. {error?.message}
      </p>
    );
  } else {
    content = (
      <>
        {status.createdAt ? (
          <p className="text-xs text-muted-foreground">Created {new Date(status.createdAt).toLocaleString()}</p>
        ) : null}
        {freshKey ? (
          <div className="space-y-1.5 rounded-md border border-primary/40 bg-primary/5 p-3">
            <Label htmlFor="portfolio_key">Copy this now. It will not be shown again.</Label>
            <div className="flex gap-2">
              <Input
                id="portfolio_key"
                readOnly
                value={freshKey}
                className="min-w-0 font-mono text-xs"
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button type="button" variant="secondary" onClick={() => void handleCopy(freshKey)}>
                Copy
              </Button>
            </div>
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={handleCreate} disabled={create.isPending || revoke.isPending}>
            {create.isPending ? "Creating…" : status.configured ? "Replace key" : "Create key"}
          </Button>
          {status.configured ? (
            <Button
              type="button"
              variant="secondary"
              onClick={handleRevoke}
              disabled={create.isPending || revoke.isPending}
            >
              {revoke.isPending ? "Revoking…" : "Revoke"}
            </Button>
          ) : null}
        </div>
      </>
    );
  }

  return (
    <Card className="space-y-4">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold text-foreground">Portfolio update key</h2>
        {status ? <Badge variant="outline">{status.configured ? "Active" : "Not set"}</Badge> : null}
      </div>
      <p className="text-sm text-muted-foreground">
        Lets the daily update change status, health, milestone and blocker of projects already on the Portfolio page.
        It cannot read your data, add projects, or change priority or decision. Creating it also prepares the portfolio
        tab in your sheet.
      </p>
      {content}
    </Card>
  );
}

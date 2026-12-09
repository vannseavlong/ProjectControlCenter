"use client";

import { useState } from "react";
import { Badge, Button, Card, Input, Skeleton, toast } from "@pcc/ui";
import { useCreateWidgetToken, useRevokeWidgetToken, useWidgetTokenStatus } from "@/hooks/useWidgetToken";

/** `pcc1.<base64url({url,token})>` — pasted once into the iOS/Android host app's setup screen. */
function buildSetupString(url: string, token: string): string {
  const json = JSON.stringify({ url, token });
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(json)));
  return `pcc1.${b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")}`;
}

async function copy(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${label} copied`);
  } catch {
    toast.error("Couldn't copy — select and copy it manually");
  }
}

export function WidgetAccessCard() {
  const { data: status, isLoading } = useWidgetTokenStatus();
  const create = useCreateWidgetToken();
  const revoke = useRevokeWidgetToken();
  // Held only in component state: the server keeps just a hash, so this is the one chance to copy it.
  const [fresh, setFresh] = useState<{ token: string; setup: string } | null>(null);

  async function handleCreate() {
    if (status?.configured && !window.confirm("Rotate the token? Widgets using the old one stop working until updated.")) {
      return;
    }
    const { token } = await create.mutateAsync();
    setFresh({ token, setup: buildSetupString(window.location.origin, token) });
  }

  async function handleRevoke() {
    if (!window.confirm("Revoke the widget token? All widgets stop updating.")) return;
    await revoke.mutateAsync();
    setFresh(null);
  }

  return (
    <Card className="space-y-4">
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold text-foreground">Widget access</h2>
        {!isLoading && <Badge variant="outline">{status?.configured ? "Active" : "Not set"}</Badge>}
      </div>
      <p className="text-sm text-muted-foreground">
        A token for the iOS and Android home-screen widgets. It can read project names and statuses and
        trigger &quot;Wake all&quot; for your Render backends, nothing else. Only a hash is stored, so the token is
        shown once.
      </p>

      {isLoading ? (
        <Skeleton className="h-9 w-full" />
      ) : (
        <>
          {status?.createdAt && (
            <p className="font-mono text-xs text-muted-foreground">
              CREATED {new Date(status.createdAt).toLocaleString()}
            </p>
          )}
          {fresh && (
            <div className="space-y-3 rounded-md border border-primary/40 bg-primary/5 p-3">
              <p className="text-xs text-muted-foreground">Copy this now — it won&apos;t be shown again.</p>
              <div className="space-y-1.5">
                <span className="font-mono text-xs uppercase text-muted-foreground">Setup string (paste into the app)</span>
                <div className="flex gap-2">
                  <Input readOnly value={fresh.setup} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                  <Button type="button" variant="secondary" onClick={() => copy(fresh.setup, "Setup string")}>Copy</Button>
                </div>
              </div>
              <div className="space-y-1.5">
                <span className="font-mono text-xs uppercase text-muted-foreground">Raw token</span>
                <div className="flex gap-2">
                  <Input readOnly value={fresh.token} className="font-mono text-xs" onFocus={(e) => e.currentTarget.select()} />
                  <Button type="button" variant="secondary" onClick={() => copy(fresh.token, "Token")}>Copy</Button>
                </div>
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <Button type="button" onClick={handleCreate} disabled={create.isPending}>
              {status?.configured ? "Rotate token" : "Create token"}
            </Button>
            {status?.configured && (
              <Button type="button" variant="secondary" onClick={handleRevoke} disabled={revoke.isPending}>
                Revoke
              </Button>
            )}
          </div>
        </>
      )}
    </Card>
  );
}

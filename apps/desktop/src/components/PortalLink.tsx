import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label } from "@pcc/ui";
import { ExternalLink } from "lucide-react";
import { useState, type FormEvent } from "react";
import { errorText } from "../lib/format";
import { shell } from "../lib/shell";

const KEY = "pcc.portal";

/** Opens the portal, where agents and projects are edited. Asks for its address the first time. */
export function PortalLink() {
  const [asking, setAsking] = useState(false);
  const [address, setAddress] = useState(() => localStorage.getItem(KEY) ?? "");
  const [error, setError] = useState<string | null>(null);

  async function open(url: string) {
    try {
      await shell.openUrl(new URL("/agents", url).href);
      localStorage.setItem(KEY, url);
      setAsking(false);
      setError(null);
    } catch (err) {
      setError(errorText(err));
      setAsking(true);
    }
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    const url = address.trim();
    void open(url.includes("://") ? url : `https://${url}`);
  }

  return (
    <>
      <Button
        variant="ghost"
        className="h-8 text-xs"
        onClick={() => {
          const saved = localStorage.getItem(KEY);
          if (saved) void open(saved);
          else setAsking(true);
        }}
      >
        Manage agents <ExternalLink className="ml-1.5 size-3.5" aria-hidden />
      </Button>
      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent>
          <form onSubmit={submit} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Where is your portal?</DialogTitle>
              <DialogDescription>Agents and projects are edited there. The address is remembered on this computer.</DialogDescription>
            </DialogHeader>
            <div className="space-y-2">
              <Label htmlFor="portal">Address</Label>
              <Input id="portal" value={address} onChange={(event) => setAddress(event.target.value)} placeholder="your-portal.vercel.app" required />
              {error ? (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button type="submit">Open</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

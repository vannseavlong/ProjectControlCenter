import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label } from "@pcc/ui";
import { useState, type FormEvent } from "react";
import { errorText } from "../lib/format";
import { PORTAL_KEY, shell } from "../lib/shell";

/** Opens the portal's list of agents. Its address can be changed here at any time. */
export function PortalDialog({ onClose }: { onClose: () => void }) {
  const [address, setAddress] = useState(() => localStorage.getItem(PORTAL_KEY) ?? "");
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const typed = address.trim();
    try {
      const { origin } = new URL(typed.includes("://") ? typed : `https://${typed}`);
      await shell.openUrl(`${origin}/agents`);
      localStorage.setItem(PORTAL_KEY, origin);
      onClose();
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Open the web portal</DialogTitle>
            <DialogDescription>Check the address before you open it. If the page shows an error, come back here and correct it.</DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="portal">Address of your portal</Label>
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
  );
}

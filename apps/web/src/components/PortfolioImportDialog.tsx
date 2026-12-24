"use client";

import { useMemo, useState, type ChangeEvent } from "react";
import { Upload } from "lucide-react";
import {
  Badge,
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
  Textarea,
} from "@pcc/ui";
import type { PortfolioItem, PortfolioItemInput } from "@pcc/types";
import { useSavePortfolio } from "@/hooks/usePortfolio";
import { FIELD_LABELS, listChanges, parsePortfolioItems, planSave, type SavePlan } from "@/lib/portfolio";

/** Far above 50 full projects. Stops a wrong file from freezing the page. */
const MAX_FILE_BYTES = 500_000;

type Preview = { state: "empty" } | { state: "invalid"; errors: string[] } | ({ state: "valid" } & SavePlan);

function readImport(text: string, existing: PortfolioItem[]): Preview {
  if (text.trim() === "") return { state: "empty" };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { state: "invalid", errors: ["This is not valid JSON."] };
  }
  const parsed = parsePortfolioItems(body);
  if (!parsed.ok) return { state: "invalid", errors: parsed.errors };
  const plan = planSave(parsed.items, existing.map((item) => item.slug));
  return plan.errors.length > 0 ? { state: "invalid", errors: plan.errors } : { state: "valid", ...plan };
}

function UpdatePreview({ input, current }: { input: PortfolioItemInput; current: PortfolioItem }) {
  const changes = listChanges(input, current);
  if (changes.length === 0) return <p className="text-muted-foreground">No changes. Marked as reviewed today.</p>;
  return (
    <ul className="text-muted-foreground">
      {changes.map(({ field, from, to }) => (
        <li key={field} className="break-words">
          {FIELD_LABELS[field]}: {from} → <span className="text-foreground">{to}</span>
        </li>
      ))}
    </ul>
  );
}

function ImportForm({ existing, onDone }: { existing: PortfolioItem[]; onDone: () => void }) {
  const [text, setText] = useState("");
  const [fileError, setFileError] = useState<string | null>(null);
  const savePortfolio = useSavePortfolio();
  const preview = useMemo(() => readImport(text, existing), [text, existing]);
  const currentBySlug = new Map(existing.map((item) => [item.slug, item]));

  async function handleFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      setFileError("This file is too large to be a project list.");
      return;
    }
    try {
      // Blob.text() drops a byte-order mark, which JSON.parse would refuse.
      setText(await file.text());
      setFileError(null);
    } catch {
      setFileError("The file could not be read.");
    }
  }

  function handleSave() {
    if (preview.state !== "valid") return;
    savePortfolio.mutate([...preview.creates, ...preview.updates], { onSuccess: onDone });
  }

  const count = preview.state === "valid" ? preview.creates.length + preview.updates.length : 0;

  return (
    <div className="min-w-0">
      <DialogHeader>
        <DialogTitle>Import projects</DialogTitle>
        <DialogDescription>
          Choose a JSON file or paste its text. Nothing is saved until you press Save.
        </DialogDescription>
      </DialogHeader>

      <div className="space-y-4 py-4">
        <div className="space-y-1.5">
          <Label htmlFor="portfolio-file">JSON file</Label>
          <Input id="portfolio-file" type="file" accept=".json,application/json" onChange={handleFile} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="portfolio-json">Or paste the JSON</Label>
          <Textarea
            id="portfolio-json"
            className="h-32 font-mono text-xs"
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder='[{ "slug": "my-project", "name": "My project" }]'
          />
        </div>

        {fileError || preview.state === "invalid" ? (
          <div role="alert" className="space-y-1 text-sm text-destructive">
            <p className="font-medium">Nothing can be saved yet:</p>
            <ul className="list-disc space-y-1 pl-5">
              {(fileError ? [fileError] : preview.state === "invalid" ? preview.errors : []).map((message) => (
                <li key={message} className="break-words">
                  {message}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {!fileError && preview.state === "valid" ? (
          <div className="space-y-2 text-sm">
            <p className="font-medium">
              {preview.creates.length} to add, {preview.updates.length} to update
            </p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {[...preview.creates, ...preview.updates].map((input) => {
                const current = currentBySlug.get(input.slug);
                return (
                  <li key={input.slug} className="space-y-1 p-3">
                    <p className="flex flex-wrap items-center gap-2">
                      <Badge variant={current ? "outline" : "default"}>{current ? "Update" : "New"}</Badge>
                      <span className="min-w-0 break-words font-medium">{current?.name ?? input.name}</span>
                    </p>
                    {current ? <UpdatePreview input={input} current={current} /> : null}
                  </li>
                );
              })}
            </ul>
            <p className="text-muted-foreground">
              Fields that are not in the file stay as they are. Saved projects count as reviewed today.
            </p>
          </div>
        ) : null}

        {savePortfolio.isError ? (
          <p role="alert" className="break-words text-sm text-destructive">
            {savePortfolio.error.message}
          </p>
        ) : null}
      </div>

      <DialogFooter>
        <Button onClick={handleSave} disabled={count === 0 || fileError !== null || savePortfolio.isPending}>
          {savePortfolio.isPending ? "Saving…" : count > 0 ? `Save ${count} project${count === 1 ? "" : "s"}` : "Save"}
        </Button>
      </DialogFooter>
    </div>
  );
}

export function PortfolioImportDialog({ existing }: { existing: PortfolioItem[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="secondary" className="gap-1.5">
          <Upload className="size-4" aria-hidden />
          Import
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <ImportForm existing={existing} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

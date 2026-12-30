import { Button } from "@pcc/ui";

export function Confirm({ text, action, onYes, onNo }: { text: string; action: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="min-w-0 flex-1 break-words text-xs">{text}</p>
      <Button className="h-8 text-xs" onClick={onYes}>
        {action}
      </Button>
      <Button variant="ghost" className="h-8 text-xs" onClick={onNo}>
        Cancel
      </Button>
    </div>
  );
}

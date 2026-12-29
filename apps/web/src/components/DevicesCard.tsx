"use client";

import { Card, Skeleton, StatusDot } from "@pcc/ui";
import { useDevices } from "@/hooks/useDevices";
import { useNow } from "@/hooks/useNow";
import { devicePlatformLabel, isOnline } from "@/lib/devices";
import { formatRelativeTime } from "@/lib/format";

export function DevicesCard() {
  const { data: devices, error } = useDevices();
  const now = useNow();

  let content;
  if (!devices) {
    content = error ? (
      <p role="alert" className="break-words text-sm text-destructive">
        Computers could not be loaded. {error.message}
      </p>
    ) : (
      <Skeleton className="h-9 w-full" />
    );
  } else if (devices.length === 0) {
    content = <p className="text-sm text-muted-foreground">None yet. Start agent-bridge on a computer to connect it.</p>;
  } else {
    content = (
      <ul className="divide-y divide-border">
        {devices.map((device) => {
          const online = isOnline(device, now);
          return (
            <li key={device.device_id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <p className="truncate font-medium">{device.name}</p>
                <p className="text-xs text-muted-foreground">{devicePlatformLabel(device.platform)}</p>
              </div>
              <StatusDot
                tone={online ? "up" : "unknown"}
                label={online ? "Online" : `Offline, seen ${formatRelativeTime(device.last_seen, now)}`}
              />
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <Card className="space-y-3">
      <h2 className="text-sm font-semibold text-foreground">Computers</h2>
      <p className="text-sm text-muted-foreground">
        Every computer running agent-bridge with this sheet. An agent runs only on the computer you choose for it.
      </p>
      {content}
    </Card>
  );
}

"use client";

import { Checkbox, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pcc/ui";
import { useDevices } from "@/hooks/useDevices";
import { useNow } from "@/hooks/useNow";
import { isOnline } from "@/lib/devices";

interface AgentPlacementFieldsProps {
  idPrefix: string;
  deviceId: string;
  onDeviceChange: (deviceId: string) => void;
  fullAccess: boolean;
  onFullAccessChange: (fullAccess: boolean) => void;
}

/** Where the agent runs and what it may do there. Shared by the hire and edit dialogs. */
export function AgentPlacementFields(props: AgentPlacementFieldsProps) {
  const { idPrefix, deviceId, onDeviceChange, fullAccess, onFullAccessChange } = props;
  const { data: devices, error } = useDevices();
  const now = useNow();

  return (
    <>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}_device`}>Computer</Label>
        <Select value={deviceId} onValueChange={onDeviceChange}>
          <SelectTrigger id={`${idPrefix}_device`} className="w-full">
            <SelectValue placeholder="Select the computer with this project" />
          </SelectTrigger>
          <SelectContent>
            {(devices ?? []).map((device) => (
              <SelectItem key={device.device_id} value={device.device_id}>
                {device.name} ({isOnline(device, now) ? "online" : "offline"})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            Computers could not be loaded. {error.message}
          </p>
        ) : devices?.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            No computer is connected yet. Start agent-bridge on one and it appears here.
          </p>
        ) : null}
      </div>
      <div className="flex items-start gap-2">
        <Checkbox
          id={`${idPrefix}_full_access`}
          className="mt-0.5"
          checked={fullAccess}
          onChange={(event) => onFullAccessChange(event.target.checked)}
          aria-describedby={`${idPrefix}_full_access_help`}
        />
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}_full_access`}>Full access</Label>
          <p id={`${idPrefix}_full_access_help`} className="text-xs text-muted-foreground">
            Runs any command on that computer without approval. When off, the agent can edit project files, and
            anything that needs approval is blocked and reported to you.
          </p>
        </div>
      </div>
    </>
  );
}

"use client";

import { Suspense, useEffect, useRef, useState, type FormEvent } from "react";
import { useSearchParams } from "next/navigation";
import { Mic, MicOff, Send } from "lucide-react";
import ReactMarkdown from "react-markdown";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  StatusDot,
} from "@pcc/ui";
import type { Agent } from "@pcc/types";
import { useAgents } from "@/hooks/useAgents";
import { useDevices } from "@/hooks/useDevices";
import { useNow } from "@/hooks/useNow";
import { useCommandPoll, type CommandOutcome } from "@/hooks/useCommandPoll";
import { useSpeechRecognition } from "@/hooks/useSpeechRecognition";
import { agentWorkState } from "@/lib/devices";
import { api } from "@/lib/api-client";
import { playSynthesizedSpeech } from "@/lib/tts-client";
import { AgentRunCard } from "@/components/AgentRunCard";

const QUICK_COMMANDS = ["Give me a status report", "What's blocking you?", "Assign a new task"];

/**
 * Minimal, scoped spacing reset for markdown rendered inside a chat bubble — this repo has no
 * `@tailwindcss/typography` plugin (Tailwind v3, deliberately not pulled in for this one use
 * case), and Tailwind's preflight zeroes out `p`/`ul`/`ol` margins by default, so without this the
 * block-level elements `ReactMarkdown` renders (lists, code blocks, paragraphs) would all
 * collapse onto each other. `space-y-2` handles spacing between top-level blocks; the `[&_x]`
 * descendant selectors handle the handful of inline/nested elements likely to show up in an
 * agent's reply.
 */
const AGENT_MARKDOWN_CLASS =
  "space-y-2 [&_ul]:ml-4 [&_ul]:list-disc [&_ol]:ml-4 [&_ol]:list-decimal [&_li]:leading-relaxed [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-2 [&_pre]:text-xs [&_code]:font-mono [&_code]:text-xs [&_a]:underline [&_a]:underline-offset-2 [&_strong]:font-semibold [&_blockquote]:border-l-2 [&_blockquote]:border-current/30 [&_blockquote]:pl-2 [&_blockquote]:italic";

interface LogEntry {
  id: string;
  role: "user" | "agent" | "system";
  text: string;
  at: string;
}

/** Browser-native fallback used only when Google TTS fails (no API key configured yet, quota, network) — no attempt to match `agent.voice_uri`, since that's now a Google voice id, not a `SpeechSynthesisVoice.voiceURI`. Just the platform default voice, so a reply is audible instead of silent. */
function speakWithBrowserFallback(text: string) {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
  window.speechSynthesis.speak(new SpeechSynthesisUtterance(text));
}

/** Synthesizes and plays the agent's reply via Google Cloud TTS, using its configured `voice_uri` (a Google voice id) if set. Fire-and-forget from the caller — falls back to the browser's built-in (robotic) voice on any failure, e.g. `GOOGLE_TTS_API_KEY` unset, so a reply is never silent. */
async function speak(text: string, agent?: Agent) {
  try {
    await playSynthesizedSpeech(text, agent?.voice_uri);
  } catch (error) {
    console.error("Google TTS failed, falling back to browser voice", error);
    speakWithBrowserFallback(text);
  }
}

function VoiceConsole() {
  const searchParams = useSearchParams();
  const { data: agents, isLoading } = useAgents();
  const [agentId, setAgentId] = useState(searchParams.get("agent") ?? "");
  const [inputText, setInputText] = useState("");
  const [log, setLog] = useState<LogEntry[]>([]);
  const [sending, setSending] = useState(false);

  const { supported, listening, start, stop, discard } = useSpeechRecognition((text) => {
    setInputText(text);
  });
  const { poll, cancel } = useCommandPoll();
  const selectedAgent = agents?.find((a) => a._id === agentId);
  const { data: devices } = useDevices();
  const now = useNow();
  const work = selectedAgent ? agentWorkState(selectedAgent, devices, now) : null;

  // Tells `sendMessage` that the agent was switched while its request was on the way.
  const currentAgentId = useRef(agentId);
  useEffect(() => {
    currentAgentId.current = agentId;
  }, [agentId]);

  // If the user switches agents mid-poll (or navigates away), don't let a stale reply land in
  // what's now a different agent's transcript.
  useEffect(() => {
    return () => cancel();
  }, [agentId, cancel]);

  async function sendMessage(text: string) {
    if (!agentId || !text.trim() || sending) return;
    const userEntry: LogEntry = { id: crypto.randomUUID(), role: "user", text, at: new Date().toISOString() };
    setLog((prev) => [...prev, userEntry]);
    setInputText("");
    discard(); // Otherwise the next words bring this message back.
    setSending(true);
    try {
      const { command_id } = await api.agents.sendMessage(agentId, text);
      const outcome: CommandOutcome =
        currentAgentId.current === agentId ? await poll(command_id, agentId) : { kind: "cancelled" };
      if (outcome.kind === "cancelled") {
        setLog((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "system",
            text: `You switched agent, so the reply from ${selectedAgent?.agent_name ?? "the last one"} will not show here. Its message was still sent.`,
            at: new Date().toISOString(),
          },
        ]);
      } else if (outcome.kind === "done") {
        const replyText = outcome.command.result ?? "";
        setLog((prev) => [...prev, { id: crypto.randomUUID(), role: "agent", text: replyText, at: new Date().toISOString() }]);
        void speak(replyText, selectedAgent);
      } else if (outcome.kind === "failed") {
        const failureText = outcome.command.result ?? "The agent failed to complete this command.";
        setLog((prev) => [...prev, { id: crypto.randomUUID(), role: "system", text: failureText, at: new Date().toISOString() }]);
      } else if (outcome.kind === "timeout") {
        setLog((prev) => [
          ...prev,
          {
            id: crypto.randomUUID(),
            role: "system",
            text:
              outcome.status === "pending"
                ? "Not started yet, and this page stopped checking. The message stays queued until the agent's computer is online and free."
                : "No reply yet, and the agent's computer does not report that it is working on this. This page stopped checking. A late result will be in the command_queue tab of the sheet.",
            at: new Date().toISOString(),
          },
        ]);
      } else {
        setLog((prev) => [...prev, { id: crypto.randomUUID(), role: "system", text: `Could not check for the reply: ${outcome.message}`, at: new Date().toISOString() }]);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to reach the agent";
      setLog((prev) => [...prev, { id: crypto.randomUUID(), role: "system", text: message, at: new Date().toISOString() }]);
    } finally {
      setSending(false);
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault();
    void sendMessage(inputText);
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">Voice Console</h1>

      <Card className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-sm text-muted-foreground">Agent</span>
          <Select value={agentId} onValueChange={setAgentId}>
            <SelectTrigger className="w-64">
              <SelectValue placeholder={isLoading ? "Loading…" : "Select an agent"} />
            </SelectTrigger>
            <SelectContent>
              {(agents ?? []).map((agent) => (
                <SelectItem key={agent._id} value={agent._id}>
                  {agent.agent_name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {work ? <StatusDot tone={work.tone} label={work.label} /> : null}
        </div>
        {!supported ? <Badge variant="outline">Mic not supported in this browser</Badge> : null}
      </Card>

      {selectedAgent ? <AgentRunCard key={selectedAgent._id} agent={selectedAgent} devices={devices} now={now} /> : null}

      <Card className="flex min-h-80 flex-col gap-2">
        {log.length === 0 ? (
          <EmptyState
            icon={Mic}
            title="No conversation yet"
            description="Pick an agent, then talk or type to start a transcript."
          />
        ) : (
          <ul className="flex-1 space-y-2 overflow-y-auto">
            {log.map((entry) => (
              <li
                key={entry.id}
                className={
                  entry.role === "user"
                    ? "ml-auto max-w-[80%] rounded-lg bg-primary px-3 py-2 text-sm text-primary-foreground"
                    : entry.role === "agent"
                      ? "mr-auto max-w-[80%] rounded-lg bg-accent px-3 py-2 text-sm text-accent-foreground"
                      : "mx-auto max-w-[90%] rounded-md border border-dashed border-border px-3 py-1.5 text-xs text-muted-foreground"
                }
              >
                {entry.role === "agent" ? (
                  <div className={AGENT_MARKDOWN_CLASS}>
                    <ReactMarkdown>{entry.text}</ReactMarkdown>
                  </div>
                ) : (
                  entry.text
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card className="space-y-3">
        <div className="flex flex-wrap gap-2">
          {QUICK_COMMANDS.map((command) => (
            <Button key={command} variant="secondary" className="h-8 text-xs" disabled={!agentId || sending} onClick={() => void sendMessage(command)}>
              {command}
            </Button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="flex items-center gap-2">
          <Button
            type="button"
            variant={listening ? "destructive" : "secondary"}
            className="size-9 shrink-0 px-0"
            disabled={!supported}
            onClick={() => (listening ? stop() : start())}
            aria-label={listening ? "Stop listening" : "Start listening"}
          >
            {listening ? <MicOff className="size-4" /> : <Mic className="size-4" />}
          </Button>
          <Input
            value={inputText}
            onChange={(event) => setInputText(event.target.value)}
            placeholder={agentId ? "Type or speak a message…" : "Select an agent first"}
            disabled={!agentId}
          />
          <Button type="submit" className="shrink-0" disabled={!agentId || !inputText.trim() || sending}>
            <Send className="size-4" />
          </Button>
        </form>
      </Card>
    </div>
  );
}

export default function VoiceConsolePage() {
  return (
    <Suspense fallback={null}>
      <VoiceConsole />
    </Suspense>
  );
}

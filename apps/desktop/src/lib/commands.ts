import type { AgentInfo, Goal } from "@pcc/protocol";
import { GOAL_LABEL } from "./format";
import { agentState, goalIsOpen, goalNeedsOwner, isOver, knownAgents, limitHolds, openApprovals, runsOf, type State } from "./state";

/** What changes something. It names exactly what was on screen, so a later event can't point it elsewhere. */
export type Action =
  | { type: "send"; agentId: string; text: string }
  | { type: "stop"; runIds: string[] }
  | { type: "stop_all" }
  | { type: "pause"; goalId: string }
  | { type: "resume"; goalId: string };

export type Place = { agent: string } | { goal: string } | { newGoal: string } | "accounts" | "center";

export type Command =
  /** Only tells something. */
  | { kind: "answer"; text: string }
  | { kind: "open"; place: Place; text: string }
  /** Shown first, and done after a yes. With `click` a spoken yes is not enough. */
  | { kind: "confirm"; title: string; detail: string; click: boolean; action: Action }
  /** Each option is a whole command, as if it had been said. */
  | { kind: "choose"; question: string; options: { label: string; command: Command }[] }
  | { kind: "unknown" };

/** What is on screen: "it" and messages without a name mean this. */
export interface Context {
  agentId: string | null;
  goalId: string | null;
}

export const EXAMPLES = ["What is running?", "What needs me?", "Tell Ada to fix the tests", "Open Ada", "Stop Ada", "Pause the goal", "New goal: add a dark mode"];

const answer = (text: string): Command => ({ kind: "answer", text });
const count = (value: number, noun: string) => `${value} ${noun}${value === 1 ? "" : "s"}`;
const list = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const short = (text: string, length = 70) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= length ? line : `${line.slice(0, length - 1).trimEnd()}…`;
};
/** Letters and digits only: speech writes "Q A" for "QA" and "front end" for "Front-End". */
const compact = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");

/** A yes or no to what is shown, or null. Only when nothing else was said. */
export function readReply(said: string): "yes" | "no" | null {
  const words = said.toLowerCase().replace(/[^a-z' ]/g, "").replace(/\s+/g, " ").trim();
  if (/^(yes|yeah|yep|yes please|do it|yes do it|confirm|go ahead|send it|yes send it)$/.test(words)) return "yes";
  return /^(no|nope|cancel|never mind|nevermind|forget it|don't|no don't)$/.test(words) ? "no" : null;
}

/** Turns what was said or typed into a command. No model is asked: the same words always do the same. */
export function understand(input: string, state: State, context: Context, now: number): Command {
  const said = input
    .trim()
    .replace(/[’‘]/g, "'")
    .replace(/^(?:(?:please|hey|okay|ok|can you|could you)\b[\s,]*)+/i, "")
    .replace(/^(?:stop[.,!\s]+)+(?=stop\b)/i, "");
  const words = said.replace(/[\s.!?]+$/, "");
  const plain = words.toLowerCase().replace(/,/g, "").replace(/\s+/g, " ").replace(/ please$/, "").replace(/ (?:right now|now|immediately|at once)$/, "").trim();
  if (!plain) return { kind: "unknown" };
  const agents = knownAgents(state);

  if (/^(?:give me (?:a |the |an )?)?(?:status|overview|summary)(?: report| update)?$|^(?:what's|what is) (?:going on|happening|running|the status)$|^(?:who's|who is) working$|^what are (?:my|the) agents doing$/.test(plain)) {
    return answer(describeAll(state, agents, now));
  }
  if (/^(?:what|who)(?:'s| is|) (?:blocked|waiting|stuck|waiting for me|needs me|needs my answer|blocking you)$|^(?:is|does) any(?:thing|one|body) (?:blocked|waiting|needs? me)$/.test(plain)) {
    return answer(describeWaiting(state, now));
  }
  if (/^(?:(?:yes|no|i|go ahead and|and) )*(?:allow|approve|deny|accept|reject|merge)\b/.test(plain)) {
    return answer(`Answer that with a click, so you can read all of it first. ${describeWaiting(state, now)}`);
  }
  if (/^stop (?:all|everything|everyone|everybody|them all|all of (?:it|them)|all (?:of )?(?:the |my )?(?:agents|goals|runs|work))$/.test(plain)) {
    const working = Object.values(state.runs).filter((run) => !isOver(run)).length;
    const goals = state.goals.filter(({ status }) => status === "planning" || status === "running").length;
    if (working + goals === 0) return answer("Nothing is running.");
    return { kind: "confirm", title: "Stop everything", detail: `Ends everything that runs when you click, and pauses the goals. Right now: ${count(working, "run")}, ${count(goals, "goal")}.`, click: true, action: { type: "stop_all" } };
  }

  if (/^pause (?:all|everything|them all)\b/.test(plain)) return answer("Goals are paused one at a time. “Stop everything” ends all runs and pauses all goals.");
  if (/^(?:stop|end|cancel) (?:(?:the|this|my) )?goals?\b/.test(plain)) return answer("Say “pause the goal” so that nothing new starts. To cancel it, open the goal.");

  const newGoal = /^(?:new|create|start|make|add)(?: a| a new| new)? goal\b(?:\s*[:,]\s*|\s+to\s+|\s+|$)([\s\S]*)$/i.exec(words);
  if (newGoal) return { kind: "open", place: { newGoal: newGoal[1]!.trim() }, text: "Choose a manager and press Make a plan." };

  const goalCommand = /^(pause|resume|continue|go on with|open|show|show me)\s+(?:(?:the|this|my)\s+)?goal\b\s*(.*)$/i.exec(plain);
  if (goalCommand) return aboutGoal(goalCommand[1]!, goalCommand[2]!, state, context);

  const open = /^(?:open|show me|show|go to|switch to)\s+(?:the\s+)?(.+)$/.exec(plain);
  if (open) {
    if (/^accounts?$/.test(open[1]!)) return { kind: "open", place: "accounts", text: "" };
    if (/^(?:command cent(?:er|re)|home|overview|agents|all agents)$/.test(open[1]!)) return { kind: "open", place: "center", text: "" };
    return withAgent(open[1]!, agents, true, (agent) => ({ kind: "open", place: { agent: agent.id }, text: "" })) ?? answer(noAgent(state, open[1]!));
  }

  const stop = /^stop(?:\s+(.+))?$/.exec(plain);
  if (stop) {
    const here = agents.find(({ id }) => id === context.agentId);
    if (!stop[1] || /^(?:it|this|him|her|them|this agent)$/.test(stop[1])) {
      return here ? stopAgent(here, state) : answer("Say who to stop, or “stop everything”.");
    }
    const found = withAgent(stop[1], agents, true, (agent) => stopAgent(agent, state));
    if (found) return found;
    // More words, such as "stop using tabs", are something to tell an agent. But never what was meant to stop agents.
    if (/^(?:all|every\w*|them|both)\b/.test(stop[1]) || withAgent(stop[1], agents, false, () => ({ kind: "unknown" }))) {
      return answer("Say “stop” and one name, or “stop everything”.");
    }
    if (!here) return answer(noAgent(state, stop[1]));
  }
  const pause = /^pause (.+)$/.exec(plain);
  const paused = pause && withAgent(pause[1]!, agents, true, (agent) => answer(`An agent can't be paused here. Say “stop ${agent.name}” to end what it does now.`));
  if (paused) return paused;

  const doing = /^(?:what's|what is|how's|how is)\s+(.+?)(?:\s+(?:doing|working on|up to|status|going))?$/.exec(plain);
  const about = doing && withAgent(doing[1]!, agents, true, (agent) => answer(describeAgent(state, agent)));
  if (about) return about;

  const tell = /^(tell|ask|message|send a message to|say to)\s+([\s\S]+)$/i.exec(said);
  if (tell) return withAgent(tell[2]!, agents, false, (agent, rest) => message(agent, rest)) ?? answer(noAgent(state, tell[2]!));
  const here = agents.find(({ id }) => id === context.agentId);
  // "Ada, fix the tests". Without the comma, "mark the tests as skipped" is hardly for Mark.
  const called = withAgent(said, agents, false, (agent, rest, hadComma) => {
    const own = message(agent, rest);
    if (hadComma || !here || own.kind !== "confirm") return own;
    return {
      kind: "choose",
      question: "Who is that for?",
      options: [
        { label: `${here.name}: ${short(said)}`, command: message(here, said) },
        { label: `${agent.name}: ${short(own.detail)}`, command: own },
      ],
    };
  }, true);
  if (called) return called;
  return here ? message(here, said) : { kind: "unknown" };

  function message(agent: AgentInfo, rest: string): Command {
    const other = /^[\s,]*(?:and|&|or)\s+([\s\S]+)$/i.exec(rest);
    if (other && withAgent(other[1]!, agents, false, () => ({ kind: "unknown" }))) return answer("One agent at a time, please.");
    return sendTo(agent, rest);
  }
}

function sendTo(agent: AgentInfo, rest: string): Command {
  const text = rest.replace(/^[\s,:]+/, "").replace(/^(?:to|that)\s+/i, "").trim();
  if (!text) return { kind: "open", place: { agent: agent.id }, text: "" };
  if (agent.status !== "active") return answer(`${agent.name} is ${agent.status}, so it takes no messages.`);
  return { kind: "confirm", title: `Send to ${agent.name}`, detail: text[0]!.toUpperCase() + text.slice(1), click: false, action: { type: "send", agentId: agent.id, text: text[0]!.toUpperCase() + text.slice(1) } };
}

function stopAgent(agent: AgentInfo, state: State): Command {
  const runs = runsOf(state, agent.id).filter((run) => !isOver(run));
  if (runs.length === 0) return answer(`${agent.name} is not working.`);
  return {
    kind: "confirm",
    title: `Stop ${agent.name}`,
    detail: runs.map(({ status, instruction }) => `${status === "queued" ? "Takes back" : "Ends"}: ${short(instruction)}`).join("\n"),
    click: true,
    action: { type: "stop", runIds: runs.map(({ id }) => id) },
  };
}

function aboutGoal(verb: string, words: string, state: State, context: Context): Command {
  const does = verb === "pause" ? "pause" : /^(?:open|show)/.test(verb) ? "open" : "resume";
  const fits = ({ status }: Goal) => (does === "pause" ? status === "planning" || status === "running" : does === "resume" ? status === "paused" : true);
  const wanted = words.split(/[^\p{L}\p{N}]+/u).filter((word) => word && !/^(?:to|the|a|about|called|named)$/.test(word));
  const named = state.goals.filter((goal) => wanted.every((word) => goal.text.toLowerCase().includes(word)));
  const usable = named.filter((goal) => fits(goal) && (wanted.length > 0 || goalIsOpen(goal)));
  const command = (goal: Goal): Command =>
    does === "open"
      ? { kind: "open", place: { goal: goal.id }, text: "" }
      : {
          kind: "confirm",
          title: `${does === "pause" ? "Pause" : "Go on with"} “${short(goal.text)}”`,
          detail: does === "pause" ? "Running tasks finish, nothing new starts." : "Stopped tasks run again.",
          click: false,
          action: { type: does, goalId: goal.id },
        };
  // The goal on screen is meant, also when it does not fit: never another one instead.
  const here = wanted.length === 0 ? state.goals.find(({ id }) => id === context.goalId) : undefined;
  if (here) return fits(here) ? command(here) : answer(`The goal on screen can't be ${does}d: ${GOAL_LABEL[here.status].toLowerCase()}.`);
  if (usable.length === 1) return command(usable[0]!);
  if (usable.length === 0) return answer(does === "open" ? "There is no such goal." : `There is no such goal to ${does}.`);
  return { kind: "choose", question: "Which goal?", options: usable.slice(0, 6).map((goal) => ({ label: short(goal.text), command: command(goal) })) };
}

/** Speech gets names slightly wrong. Short words have to be right: "not" is close to "Bot". */
const allowed = (word: string) => (word.length < 5 ? 0 : word.length < 8 ? 1 : 2);

/** How well words fit a name, lower is better. Null: not at all. */
function fit(heard: string[], name: string, exactOnly: boolean): number | null {
  const parts = name.split(/\s+/).map(compact).filter(Boolean);
  // Of two exact names the longer one was meant: "Ada Two" before "Ada".
  if (heard.join("") === parts.join("")) return -parts.join("").length;
  if (exactOnly) return null;
  if (heard.length === 1 && heard[0] === parts[0]) return 1;
  // Word by word, so that a word of the message is never taken for a part of the name.
  if (heard.length !== parts.length) return null;
  const off = parts.map((part, index) => distance(heard[index]!, part));
  return off.every((value, index) => value <= allowed(parts[index]!)) ? 1 + off.reduce((sum, value) => sum + value, 0) : null;
}

/**
 * Finds the agent `text` begins with. With `whole`, nothing may follow the name. Null when there is none; asks when
 * several fit equally well.
 */
function withAgent(text: string, agents: AgentInfo[], whole: boolean, then: (agent: AgentInfo, rest: string, hadComma: boolean) => Command, exactOnly = false): Command | null {
  const tokens = [...text.matchAll(/\S+/g)];
  const comma = tokens.findIndex(([token]) => /[,.:;!?]$/.test(token));
  const longest = comma < 0 ? tokens.length : comma + 1; // A name ends there at the latest.
  let best = Infinity;
  let found: { agent: AgentInfo; rest: string; hadComma: boolean }[] = [];
  for (const agent of agents) {
    let own: { score: number; taken: number } | null = null;
    for (let taken = 1; taken <= longest; taken++) {
      if (whole && taken < tokens.length) continue;
      const score = fit(tokens.slice(0, taken).map(([token]) => compact(token)), agent.name, exactOnly);
      if (score !== null && score < (own?.score ?? Infinity)) own = { score, taken };
    }
    if (!own || own.score > best) continue;
    if (own.score < best) found = [];
    best = own.score;
    const last = tokens[own.taken - 1]!;
    found.push({ agent, rest: text.slice(last.index + last[0].length), hadComma: own.taken === comma + 1 });
  }
  if (found.length === 0) return null;
  if (found.length === 1) return then(found[0]!.agent, found[0]!.rest, found[0]!.hadComma);
  return {
    kind: "choose",
    question: "Which agent?",
    options: found.slice(0, 6).map(({ agent, rest, hadComma }) => ({ label: `${agent.name}, ${agent.project_name ?? "unknown project"}`, command: then(agent, rest, hadComma) })),
  };
}

/** Edits needed to turn one word into the other. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 2) return Infinity;
  let row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

const noAgent = (state: State, text: string): string =>
  state.agents === null ? "The list of agents could not be read, so I don't know who you mean." : `I know no agent called “${short(text, 30)}” on this computer.`;

const isMissing = (state: State) => (state.agents === null || state.agentsError ? " The list of agents may be out of date." : "");

const NOT_CONNECTED = "The runtime is not connected, so I don't know.";

function describeAll(state: State, agents: AgentInfo[], now: number): string {
  if (state.connection !== "open") return NOT_CONNECTED;
  const named = (wanted: string) => agents.filter((agent) => agentState(state, agent) === wanted).map(({ name }) => name);
  const [working, queued, problem] = [named("working"), named("queued"), named("problem")];
  const parts = [working.length > 0 ? `${list(working)} ${working.length === 1 ? "is" : "are"} working.` : "No agent is working."];
  if (queued.length > 0) parts.push(`${list(queued)} ${queued.length === 1 ? "has" : "have"} a message waiting its turn.`);
  if (problem.length > 0) parts.push(`The last run of ${list(problem)} did not finish.`);
  parts.push(describeWaiting(state, now));
  return parts.join(" ");
}

function describeWaiting(state: State, now: number): string {
  if (state.connection !== "open") return NOT_CONNECTED;
  const unread = [...(state.goalsRead ? [] : ["goals"]), ...(state.accounts.length > 0 ? [] : ["accounts"])];
  const names = [...new Set(openApprovals(state).map(({ run_id }) => state.runs[run_id]?.agent_name ?? "An agent"))];
  const goals = state.goals.filter(goalNeedsOwner);
  const full = state.accounts.filter(({ limits }) => limits.some((limit) => limitHolds(limit, now)));
  const parts: string[] = [];
  if (names.length > 0) parts.push(`${list(names)} ${names.length === 1 ? "waits" : "wait"} for your answer.`);
  if (goals.length > 0) parts.push(`${goals.length === 1 ? "A goal needs" : `${goals.length} goals need`} your decision: ${goals.slice(0, 3).map(({ text }) => short(text, 50)).join("; ")}.`);
  if (full.length > 0) parts.push(`${list(full.map(({ name }) => name))} reached the usage limit.`);
  if (unread.length > 0) parts.push(`The ${list(unread)} could not be read yet, so something may be missing.`);
  return (parts.length > 0 ? parts.join(" ") : "Nothing waits for you.") + isMissing(state);
}

function describeAgent(state: State, agent: AgentInfo): string {
  const run = runsOf(state, agent.id).findLast(({ status }) => status !== "queued") ?? agent.last_run;
  switch (agentState(state, agent)) {
    case "waiting":
      return `${agent.name} waits for your answer.`;
    case "working":
      return `${agent.name} is working on: ${short(run?.instruction ?? "")}`;
    case "queued":
      return `${agent.name} has a message waiting its turn.`;
    case "paused":
      return `${agent.name} is ${agent.status}.`;
    case "problem":
      return `${agent.name} did not finish: ${short(run?.instruction ?? "")}`;
    case "unknown":
      return `What ${agent.name} does is not known, the runtime is not connected.`;
    case "ready":
      return run ? `${agent.name} is free. Last it did: ${short(run.instruction)}` : `${agent.name} is free. I know of no work it did.`;
  }
}

const SPOKEN_LENGTH = 280;

/** The beginning of an answer, for reading aloud: without code, links and signs, and cut after a sentence. */
export function forSpeech(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s*\|.*$/gm, " ")
    .replace(/^\s*(?:#+|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/([^\s.!?:;,])[ \t]*\n+/g, "$1. ")
    .replace(/[*_`~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= SPOKEN_LENGTH) return text;
  const part = text.slice(0, SPOKEN_LENGTH);
  const end = Math.max(part.lastIndexOf(". "), part.lastIndexOf("! "), part.lastIndexOf("? "));
  return `${end > 60 ? part.slice(0, end + 1) : `${part.slice(0, part.lastIndexOf(" "))}…`} The rest is on screen.`;
}

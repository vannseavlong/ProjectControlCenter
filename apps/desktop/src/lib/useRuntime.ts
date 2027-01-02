import { PROTOCOL_VERSION, type AgentMode, type Decision, type ProjectFolder, type RuntimeMethod, type RuntimeMethods } from "@pcc/protocol";
import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { errorText } from "./format";
import { RuntimeClient } from "./runtime";
import { shell } from "./shell";
import { initialState, reduce, type State } from "./state";

/** Agents are edited in the portal, and each look costs reads of the shared sheet. */
const AGENTS_REFRESH_MS = 2 * 60_000;
const HISTORY_RUNS = 20;

export interface Runtime {
  state: State;
  /** False when the runtime is older than this app. */
  supported: boolean;
  /** Asks the sheet, not the runtime's copy. */
  refreshAgents(): Promise<void>;
  loadHistory(agentId: string): Promise<void>;
  send(agentId: string, instruction: string): Promise<void>;
  stop(runId: string): Promise<boolean>;
  answer(approvalId: string, decision: Decision): Promise<boolean>;
  forget(agentId: string): Promise<boolean>;
  setMode(agentId: string, mode: AgentMode | null): Promise<void>;
  addProject(folder: string): Promise<ProjectFolder>;
  removeProject(projectId: string): Promise<void>;
  createWorktree(agentId: string): Promise<void>;
  /** Returns the branches with commits the project folder does not have. */
  removeWorktree(agentId: string): Promise<string[]>;
  /** Any other request, see `RuntimeMethods`. */
  call<M extends RuntimeMethod>(method: M, params: RuntimeMethods[M]["params"]): Promise<RuntimeMethods[M]["result"]>;
  shutdown(): Promise<void>;
}

export function useRuntime(): Runtime {
  const [state, dispatch] = useReducer(reduce, initialState);
  const clientRef = useRef<RuntimeClient | null>(null);

  const call = useCallback(
    <M extends RuntimeMethod>(method: M, params: RuntimeMethods[M]["params"]): Promise<RuntimeMethods[M]["result"]> =>
      clientRef.current ? clientRef.current.call(method, params) : Promise.reject(new Error("Not connected.")),
    [],
  );

  const refreshAgents = useCallback(async (fresh = false) => {
    try {
      dispatch({ type: "agents", agents: await call("agents.list", { fresh }) });
    } catch (err) {
      dispatch({ type: "agents_failed", error: errorText(err) });
    }
  }, [call]);

  const loadEvents = useCallback(
    async (runId: string) => dispatch({ type: "events", runId, events: await call("runs.events", { run_id: runId }) }),
    [call],
  );

  useEffect(() => {
    if (clientRef.current) return; // Strict mode runs this twice. The client lives as long as the window.
    clientRef.current = new RuntimeClient(shell, {
      onLost: () => dispatch({ type: "lost" }),
      onEvent: (record) => dispatch({ type: "event", record }),
      onGoal: (goal) => dispatch({ type: "goal", goal }),
      onAccounts: (accounts) => dispatch({ type: "accounts", accounts }),
      onOpen: async () => {
        try {
          const status = await call("status", {});
          dispatch({ type: "status", status: { ...status, queued: status.queued ?? [] } }); // Older ones have no queue.
          if (!isSupported(status.protocol)) return;
          dispatch({ type: "projects", projects: await call("projects.list", {}) });
          dispatch({ type: "goals", goals: await call("goals.list", {}) });
          dispatch({ type: "accounts", accounts: await call("accounts.list", {}) });
          await Promise.all([refreshAgents(), ...status.active.map(({ id }) => loadEvents(id))]);
        } catch {
          // The connection went away again. The client reports that and reconnects.
        }
      },
    });
    void clientRef.current.start();
  }, [call, loadEvents, refreshAgents]);

  const open = state.connection === "open";
  const supported = !state.status || isSupported(state.status.protocol);
  useEffect(() => {
    if (!open || !supported) return;
    const refresh = () => document.visibilityState === "visible" && void refreshAgents();
    const timer = setInterval(refresh, AGENTS_REFRESH_MS);
    return () => clearInterval(timer);
  }, [open, supported, refreshAgents]);

  // Apart from `state`: effects depend on these, and would run again with every event otherwise.
  const actions = useMemo(
    () => ({
      refreshAgents: () => refreshAgents(true),
      loadHistory: async (agentId: string) => {
        const runs = await call("runs.list", { agent_id: agentId, limit: HISTORY_RUNS });
        dispatch({ type: "history", runs });
        // One after another: the runtime drops a client that has too much unread.
        for (const { id } of runs) await loadEvents(id);
      },
      send: async (agentId: string, instruction: string) => {
        await call("runs.start", { agent_id: agentId, instruction });
      },
      stop: (runId: string) => call("runs.stop", { run_id: runId }),
      answer: (approvalId: string, decision: Decision) => call("approvals.answer", { approval_id: approvalId, decision }),
      createWorktree: async (agentId: string) => {
        // Shown right away: the list of agents needs the sheet, and that may be out of reach.
        dispatch({ type: "worktree", agentId, worktree: await call("worktrees.create", { agent_id: agentId }) });
      },
      removeWorktree: async (agentId: string) => {
        const { kept_branches } = await call("worktrees.remove", { agent_id: agentId });
        dispatch({ type: "worktree", agentId, worktree: null });
        return kept_branches;
      },
      setMode: async (agentId: string, mode: AgentMode | null) => {
        await call("agents.set_mode", { agent_id: agentId, mode });
        dispatch({ type: "mode", agentId, mode });
      },
      addProject: async (folder: string) => {
        const project = await call("projects.add", { folder });
        dispatch({ type: "projects", projects: await call("projects.list", {}) });
        return project;
      },
      removeProject: async (projectId: string) => {
        await call("projects.remove", { project_id: projectId });
        dispatch({ type: "projects", projects: await call("projects.list", {}) });
      },
      forget: (agentId: string) => call("agents.forget", { agent_id: agentId }),
      call,
      shutdown: async () => {
        await call("shutdown", {});
      },
    }),
    [call, refreshAgents, loadEvents],
  );
  return useMemo(() => ({ state, supported, ...actions }), [state, supported, actions]);
}

const isSupported = (protocol: number | undefined): boolean => (protocol ?? 0) >= PROTOCOL_VERSION;

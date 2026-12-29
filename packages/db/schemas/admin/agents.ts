import { defineTable, string, date, boolean } from "longcelot-sheet-db";

export default defineTable({
  name: "agents",
  actor: "admin",
  timestamps: true,
  columns: {
    agent_name: string().required(),
    assigned_project_id: string().ref("projects._id").required(),
    local_project_path: string().required(),
    brief: string(),
    status: string().enum(["active", "paused", "fired"]).default("active"),
    last_active: date(),
    // Written by older bridges. Sessions now live on the computer that owns them; the bridge reads
    // this once, when it has no session of its own for the agent.
    claude_session_id: string(),
    // `devices.device_id` of the computer that has `local_project_path`. Only its bridge runs the
    // agent. No ref(): the API validates it, and a ref would add a sheet read to every agent write.
    device_id: string(),
    // Blank means no: actions that need approval are blocked and reported.
    full_access: boolean(),
    // Browser SpeechSynthesisVoice.voiceURI, set from the Agent Staff UI — voiceURIs are only
    // stable within the browser/OS they were picked on, which is fine for this single-user local
    // tool. voice_name is stored alongside purely for display (voiceURI isn't human-readable).
    voice_uri: string(),
    voice_name: string(),
  },
});

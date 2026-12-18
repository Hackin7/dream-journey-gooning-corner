// Pure mapping from Paseo hook payloads to overlay notifications. No imports so it runs under
// both the Paseo daemon and `node --test`.

export type NotificationKind = "finished" | "permission" | "failed" | "resolved";
export type Notification = { kind: NotificationKind; agentId: string; title: string; project: string; at: string };
export type HookName = "agent.turn.after" | "agent.permission.before" | "agent.permission.after";
export type HookPayload = {
  agent: { id: string; title: string | null; cwd: string; parentAgentId: string | null; background?: boolean };
  outcome?: { kind: string };
};

function kindFor(hook: HookName, payload: HookPayload): NotificationKind | null {
  if (hook === "agent.permission.before") return "permission";
  if (hook === "agent.permission.after") return "resolved";
  if (payload.outcome?.kind === "completed") return "finished";
  if (payload.outcome?.kind === "failed") return "failed";
  return null;
}

export function toNotification(hook: HookName, payload: HookPayload, now: Date): Notification | null {
  const { agent } = payload;
  if (agent.parentAgentId !== null || agent.background === true) return null;
  const kind = kindFor(hook, payload);
  if (!kind) return null;
  const project = agent.cwd.split(/[\\/]/).filter(Boolean).pop() ?? "";
  return { kind, agentId: agent.id, title: agent.title || "Untitled session", project, at: now.toISOString() };
}

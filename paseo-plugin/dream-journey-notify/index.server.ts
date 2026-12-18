import type { PluginServerContext } from "@getpaseo/plugin/server";
import { toNotification, type HookName, type HookPayload } from "./shared/map.js";

// Where the Dream Journey overlay's local server listens (spike/pose-viewer/server.py).
const OVERLAY_URL = "http://127.0.0.1:9870";

async function forward(hook: HookName, payload: unknown): Promise<undefined> {
  const notification = toNotification(hook, payload as HookPayload, new Date());
  if (!notification) return undefined;
  try {
    await fetch(OVERLAY_URL + "/api/notify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(notification),
      signal: AbortSignal.timeout(2000),
    });
  } catch {
    // The overlay not running is normal; never disturb the agent.
  }
  return undefined;
}

export default function contribute(server: PluginServerContext) {
  const hooks: HookName[] = ["agent.turn.after", "agent.permission.before", "agent.permission.after"];
  const off = hooks.map((hook) => server.addHook(hook, (payload: unknown) => forward(hook, payload)));
  return () => off.forEach((unsubscribe) => unsubscribe());
}

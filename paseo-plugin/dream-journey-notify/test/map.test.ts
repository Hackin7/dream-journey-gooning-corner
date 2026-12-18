import { test } from "node:test";
import assert from "node:assert/strict";
import { toNotification } from "../shared/map.ts";

const now = new Date("2026-12-18T12:00:00.000Z");
const agent = { id: "a1", title: "Fix login", cwd: "D:\\Github\\proj-x", parentAgentId: null };

test("completed turn becomes finished", () => {
  assert.deepEqual(toNotification("agent.turn.after", { agent, outcome: { kind: "completed" } }, now), {
    kind: "finished", agentId: "a1", title: "Fix login", project: "proj-x", at: now.toISOString(),
  });
});

test("failed turn becomes failed", () => {
  assert.equal(toNotification("agent.turn.after", { agent, outcome: { kind: "failed" } }, now)?.kind, "failed");
});

test("canceled turn is ignored", () => {
  assert.equal(toNotification("agent.turn.after", { agent, outcome: { kind: "canceled" } }, now), null);
});

test("permission request and resolution", () => {
  assert.equal(toNotification("agent.permission.before", { agent }, now)?.kind, "permission");
  assert.equal(toNotification("agent.permission.after", { agent }, now)?.kind, "resolved");
});

test("subagents and background helpers are ignored", () => {
  const done = { kind: "completed" };
  assert.equal(toNotification("agent.turn.after", { agent: { ...agent, parentAgentId: "p" }, outcome: done }, now), null);
  assert.equal(toNotification("agent.turn.after", { agent: { ...agent, background: true }, outcome: done }, now), null);
});

test("missing title and POSIX cwd", () => {
  const n = toNotification("agent.permission.before", { agent: { ...agent, title: null, cwd: "/home/u/repo/" } }, now);
  assert.equal(n?.title, "Untitled session");
  assert.equal(n?.project, "repo");
});

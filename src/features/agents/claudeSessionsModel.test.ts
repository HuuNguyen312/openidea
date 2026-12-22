import { describe, expect, it } from "vitest";
import type { AgentTask, ExternalSession } from "@/bindings";
import { dateGroup, sessionHistory } from "./claudeSessionsModel";

const NOW = new Date(2026, 11, 21, 15, 0, 0).getTime();
const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

const task = (id: string, provider: string, updatedMs: number, extra: Partial<AgentTask> = {}) =>
  ({ id, provider, title: `task ${id}`, status: "ready", updatedMs, createdMs: null, ...extra }) as AgentTask;

const external = (sessionId: string, provider: string, updatedMs: number): ExternalSession => ({
  provider,
  sessionId,
  title: `external ${sessionId}`,
  cwd: "/work/app",
  updatedMs,
  createdMs: null,
  inUse: false,
  forkable: true,
});

describe("dateGroup", () => {
  it("groups by local calendar day", () => {
    expect(dateGroup(NOW - HOUR, NOW)).toBe("today");
    expect(dateGroup(NOW - 16 * HOUR, NOW)).toBe("yesterday");
    expect(dateGroup(NOW - 3 * DAY, NOW)).toBe("week");
    expect(dateGroup(NOW - 20 * DAY, NOW)).toBe("month");
    expect(dateGroup(NOW - 90 * DAY, NOW)).toBe("older");
  });
});

describe("sessionHistory", () => {
  it("merges Claude tasks and external sessions newest first under date headings", () => {
    const rows = sessionHistory(
      [task("a", "claude", NOW - HOUR), task("b", "codex", NOW), task("c", "claude", NOW - 3 * DAY)],
      [external("x", "claude", NOW - 2 * HOUR), external("y", "codex", NOW)],
      { query: "", showArchived: false, now: NOW },
    );
    expect(rows.map((r) => r.key)).toEqual(["section:today", "task:a", "external:x", "section:week", "task:c"]);
  });

  it("hides archived tasks unless asked and filters by every search word", () => {
    const tasks = [
      task("a", "claude", NOW, { status: "archived" }),
      task("b", "claude", NOW, { title: "Fix login bug" }),
    ];
    expect(sessionHistory(tasks, [], { query: "", showArchived: false, now: NOW }).map((r) => r.key)).toEqual([
      "section:today",
      "task:b",
    ]);
    expect(sessionHistory(tasks, [], { query: "", showArchived: true, now: NOW })).toHaveLength(3);
    expect(sessionHistory(tasks, [], { query: "login fix", showArchived: true, now: NOW }).map((r) => r.key)).toEqual([
      "section:today",
      "task:b",
    ]);
    expect(sessionHistory(tasks, [], { query: "logout", showArchived: true, now: NOW })).toEqual([]);
  });
});

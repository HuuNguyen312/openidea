/**
 * The Claude Sessions history (like the session history of IntelliJ's AI chat): every
 * Claude Code session of the project in one list, newest first, under date headings —
 * the ones OpenIDEA holds as tasks and the ones started elsewhere (a terminal, the CLI,
 * another editor) that it has not imported yet.
 */
import type { AgentStatus, AgentTask, ExternalSession } from "@/bindings";

export const CLAUDE = "claude";

export type DateGroup = "today" | "yesterday" | "week" | "month" | "older";

export const GROUP_TITLES: Record<DateGroup, string> = {
  today: "Today",
  yesterday: "Yesterday",
  week: "Previous 7 Days",
  month: "Previous 30 Days",
  older: "Older",
};

export type HistoryRow =
  | { kind: "section"; key: string; group: DateGroup }
  | {
      kind: "task";
      key: string;
      task: string;
      title: string;
      updatedMs: number;
      status: AgentStatus;
      unread: boolean;
    }
  | {
      kind: "external";
      key: string;
      sessionId: string;
      title: string;
      updatedMs: number;
      cwd: string | null;
      inUse: boolean;
      forkable: boolean;
    };

export type SessionRow = Exclude<HistoryRow, { kind: "section" }>;

const DAY = 24 * 3600 * 1000;

/** The heading `ms` goes under, by calendar day in local time. */
export function dateGroup(ms: number, now: number): DateGroup {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const start = midnight.getTime();
  if (ms >= start) return "today";
  if (ms >= start - DAY) return "yesterday";
  if (ms >= start - 7 * DAY) return "week";
  if (ms >= start - 30 * DAY) return "month";
  return "older";
}

function matches(title: string, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const t = title.toLowerCase();
  return q.split(/\s+/).every((word) => t.includes(word));
}

export interface HistoryOptions {
  query: string;
  showArchived: boolean;
  now: number;
}

/** The rows of the list: the matching sessions, newest first, each date group under its heading. */
export function sessionHistory(
  tasks: Iterable<AgentTask>,
  external: readonly ExternalSession[],
  { query, showArchived, now }: HistoryOptions,
): HistoryRow[] {
  const sessions: SessionRow[] = [];
  for (const t of tasks) {
    if (t.provider !== CLAUDE || (!showArchived && t.status === "archived")) continue;
    if (!matches(t.title, query)) continue;
    sessions.push({
      kind: "task",
      key: `task:${t.id}`,
      task: t.id,
      title: t.title,
      updatedMs: t.updatedMs ?? t.createdMs ?? 0,
      status: t.status,
      unread: t.unread ?? false,
    });
  }
  for (const s of external) {
    if (s.provider !== CLAUDE || !matches(s.title, query)) continue;
    sessions.push({
      kind: "external",
      key: `external:${s.sessionId}`,
      sessionId: s.sessionId,
      title: s.title,
      updatedMs: s.updatedMs ?? s.createdMs ?? 0,
      cwd: s.cwd,
      inUse: s.inUse,
      forkable: s.forkable,
    });
  }
  sessions.sort((a, b) => b.updatedMs - a.updatedMs || a.title.localeCompare(b.title));
  const rows: HistoryRow[] = [];
  let current: DateGroup | null = null;
  for (const s of sessions) {
    const group = dateGroup(s.updatedMs, now);
    if (group !== current) {
      rows.push({ kind: "section", key: `section:${group}`, group });
      current = group;
    }
    rows.push(s);
  }
  return rows;
}

/** Short status text for a task row; null when there is nothing to say (the turn ended). */
export function statusText(status: AgentStatus): string | null {
  switch (status) {
    case "starting":
      return "Starting";
    case "running":
      return "Running";
    case "needsInput":
      return "Needs input";
    case "failed":
      return "Failed";
    case "limited":
      return "Usage limit";
    case "archived":
      return "Archived";
    default:
      return null;
  }
}

/**
 * The Claude Sessions tool window: every Claude Code session of the project under date
 * headings, searchable. Sessions started outside OpenIDEA (a terminal, the CLI) appear on
 * their own, kept fresh while the window shows; opening one imports it as a task (or
 * forks a copy while another app has it open). Tasks open as they are; Rename, Fork,
 * Copy Session ID, Archive and Delete act on them through the agents actions.
 */
import clsx from "clsx";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { executeAction } from "@/platform/actions";
import { writeClipboardText } from "@/platform/clipboard";
import { useTx } from "@/platform/i18n";
import { basename, useProject } from "@/platform/project";
import {
  EmptyState,
  Icon,
  IconButton,
  List,
  SearchField,
  Select,
  Spinner,
  T,
  showContextMenu,
  type MenuItem,
} from "@/ui";
import {
  CLAUDE,
  GROUP_TITLES,
  sessionHistory,
  statusText,
  type HistoryRow,
  type SessionRow,
} from "./claudeSessionsModel";
import { age } from "./model";
import {
  agentIcon,
  externalKey,
  forkExternalSessions,
  importExternalSessions,
  openTask,
  refreshExternalSessions,
  useAgents,
} from "./store";
import type { SessionScope } from "./sessionListOptions";
import styles from "./ClaudeSessions.module.css";

const ROW = 40;
const SECTION = 26;
/** How often sessions started elsewhere are looked for while the window shows. */
const POLL_MS = 15_000;

const SCOPES: { value: SessionScope; label: string }[] = [
  { value: "project", label: "This project" },
  { value: "all", label: "All projects" },
];

async function openRow(row: SessionRow, cwdFallback: string | null) {
  if (row.kind === "task") {
    openTask(row.task);
    return;
  }
  const session = { provider: CLAUDE, sessionId: row.sessionId, title: row.title };
  // Another app still writes to it: work on a copy so the two don't interleave.
  if (row.inUse && row.forkable) {
    const cwd = row.cwd ?? cwdFallback;
    if (cwd) await forkExternalSessions([{ ...session, cwd }]);
  } else {
    await importExternalSessions([session]);
  }
}

function menuFor(row: SessionRow, cwdFallback: string | null): MenuItem[] {
  if (row.kind === "task")
    return [
      { label: "Open", run: () => openTask(row.task) },
      { kind: "separator" },
      { kind: "action", action: "agents.renameTask", arg: row.task },
      { kind: "action", action: "agents.forkTask", arg: row.task },
      { kind: "action", action: "agents.copySessionId", arg: row.task },
      { kind: "separator" },
      row.status === "archived"
        ? { kind: "action", action: "agents.unarchiveTasks", arg: [row.task] }
        : { kind: "action", action: "agents.archiveTasks", arg: [row.task] },
      { kind: "action", action: "agents.deleteTasks", arg: [row.task] },
    ];
  const cwd = row.cwd ?? cwdFallback;
  return [
    { label: row.inUse && row.forkable ? "Open a Copy" : "Open", run: () => void openRow(row, cwdFallback) },
    {
      label: "Import",
      disabled: row.inUse,
      run: () => void importExternalSessions([{ provider: CLAUDE, sessionId: row.sessionId, title: row.title }]),
    },
    {
      label: "Fork",
      disabled: !row.forkable || !cwd,
      run: () =>
        void forkExternalSessions([{ provider: CLAUDE, sessionId: row.sessionId, title: row.title, cwd: cwd ?? "" }]),
    },
    { kind: "separator" },
    { label: "Copy Session ID", run: () => void writeClipboardText(row.sessionId) },
  ];
}

function Row({ row, importing, showFolder }: { row: SessionRow; importing: boolean; showFolder: boolean }) {
  const t = useTx();
  const status = row.kind === "task" ? statusText(row.status) : null;
  const detail =
    row.kind === "task"
      ? status
        ? t(status)
        : null
      : row.inUse
        ? t("Open in another app")
        : t("Started outside OpenIDEA");
  return (
    <div className={clsx(styles.row, row.kind === "task" && row.unread && styles.unread)}>
      <Icon name={agentIcon(CLAUDE)} size={16} />
      <div className={styles.main}>
        <span className={styles.title}>{row.title || t("Untitled session")}</span>
        <span className={styles.info}>
          {detail ? (
            <span
              className={clsx(
                row.kind === "external" && styles.external,
                status && row.kind === "task" && styles[row.status],
              )}
            >
              {detail}
            </span>
          ) : null}
          {showFolder && row.kind === "external" && row.cwd ? (
            <span className={styles.folder}>{basename(row.cwd)}</span>
          ) : null}
        </span>
      </div>
      <span className={styles.age} title={new Date(row.updatedMs).toLocaleString()}>
        {importing ? <Spinner size={12} /> : age(row.updatedMs)}
      </span>
    </div>
  );
}

export function ClaudeSessionsView() {
  const t = useTx();
  const root = useProject((s) => s.project?.root ?? null);
  const tasks = useAgents((s) => s.tasks);
  const external = useAgents((s) => s.external);
  const externalError = useAgents((s) => s.externalError);
  const importing = useAgents((s) => s.importing);
  const [scope, setScope] = useState<SessionScope>("project");
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [active, setActive] = useState(-1);
  /** The scope (and project) whose sessions were last listed; anything else is still loading. */
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const body = useRef<HTMLDivElement>(null);

  // Sessions started elsewhere: on open, on scope change, when the window regains focus and every
  // POLL_MS while this view is visible.
  const listKey = `${scope}:${root ?? ""}`;
  useEffect(() => {
    let cancelled = false;
    const refresh = () => {
      if (body.current && body.current.offsetParent === null) return;
      void refreshExternalSessions(scope).finally(() => {
        if (!cancelled) {
          setLoadedFor(listKey);
          setNow(Date.now());
        }
      });
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      cancelled = true;
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
    };
  }, [scope, listKey]);
  const loading = loadedFor !== listKey;

  const rows = useMemo(
    () => sessionHistory(tasks.values(), external, { query, showArchived, now }),
    [tasks, external, query, showArchived, now],
  );
  const count = rows.filter((r) => r.kind !== "section").length;

  const onContextMenu = (row: HistoryRow, i: number, e: MouseEvent) => {
    e.preventDefault();
    if (row.kind === "section") return;
    setActive(i);
    showContextMenu(e, menuFor(row, root));
  };

  const empty = loading ? (
    <EmptyState title="Loading…" />
  ) : externalError ? (
    <EmptyState title="Cannot list Claude sessions">
      <div className={styles.error}>{externalError}</div>
    </EmptyState>
  ) : query.trim() ? (
    <EmptyState title="No sessions match the search" />
  ) : (
    <EmptyState
      title="No Claude sessions yet"
      actions={
        <button type="button" className={styles.link} onClick={() => void executeAction("agents.newTask")}>
          <T>New Agent Task</T>
        </button>
      }
    >
      <T>Sessions started here or with Claude Code in a terminal show up in this list.</T>
    </EmptyState>
  );

  return (
    <div className={styles.root} ref={body}>
      <div className={styles.toolbar}>
        <SearchField
          className={styles.search}
          value={query}
          onChange={setQuery}
          clearable
          placeholder={t("Search sessions")}
          aria-label={t("Search Claude sessions")}
        />
        <Select variant="chip" value={scope} options={SCOPES} onChange={setScope} aria-label="Sessions of" />
        <IconButton
          icon="show-all-files"
          size="small"
          title={showArchived ? "Hide Archived Sessions" : "Show Archived Sessions"}
          pressed={showArchived}
          onClick={() => setShowArchived((v) => !v)}
        />
        <IconButton
          icon="refresh"
          size="small"
          title="Refresh"
          disabled={refreshing}
          onClick={() => {
            setRefreshing(true);
            void refreshExternalSessions(scope).finally(() => {
              setRefreshing(false);
              setNow(Date.now());
            });
          }}
        />
      </div>
      <div className={styles.count} aria-live="polite">
        {count ? t`${count} sessions` : null}
      </div>
      <div className={styles.list}>
        <List
          items={rows}
          getKey={(r) => r.key}
          rowHeight={ROW}
          sectionHeight={SECTION}
          isSection={(r) => r.kind === "section"}
          renderSection={(r) => (
            <div className={styles.section}>{r.kind === "section" ? <T>{GROUP_TITLES[r.group]}</T> : null}</div>
          )}
          activeIndex={active < 0 ? undefined : active}
          onActiveChange={setActive}
          onActivate={(r) => (r.kind === "section" ? undefined : void openRow(r, root))}
          onContextMenu={onContextMenu}
          renderItem={(r) =>
            r.kind === "section" ? null : (
              <Row
                row={r}
                showFolder={scope === "all"}
                importing={r.kind === "external" && importing.has(externalKey(CLAUDE, r.sessionId))}
              />
            )
          }
          empty={rows.length ? undefined : empty}
        />
      </div>
    </div>
  );
}

/** Title action: start a new task (the New Task page picks the agent). */
export function ClaudeSessionsHeaderActions() {
  return <IconButton icon="plus" size="small" iconSize={16} title="New Agent Task" action="agents.newTask" />;
}

/**
 * The Merge Requests tool window shell: glab availability states, then the list tab
 * (named after the project) and the `!N` tabs in the header.
 */
import { useEffect } from "react";
import { executeAction } from "@/platform/actions";
import { useTx } from "@/platform/i18n";
import { EmptyState, IconButton, Spinner, T, Tabs, showContextMenu, type MenuItem } from "@/ui";
import { CreatePanel } from "./CreatePanel";
import { DetailsPanel } from "./DetailsPanel";
import { ListPanel } from "./ListPanel";
import {
  cachedMergeRequest,
  cancelBusy,
  closeTab,
  parseMrKey,
  projectName,
  refreshConnection,
  selectTab,
  shownProjectIds,
  useGlBusy,
  useGlConnection,
  useMrDetails,
  useMrProjects,
  useMrTabs,
  type MrRef,
  type MrTabId,
} from "./store";
import styles from "./MergeRequests.module.css";

const INSTALL_URL = "https://gitlab.com/gitlab-org/cli#installation";

function BusyBanner() {
  const busy = useGlBusy((s) => s.busy);
  if (!busy) return null;
  return (
    <div className={styles.banner} role="status">
      <Spinner size={12} />
      <span>{busy.title}</span>
      <span className={styles.bannerText}>{busy.line}</span>
      <IconButton icon="close" size="small" title="Cancel" onClick={cancelBusy} />
    </div>
  );
}

function Retry() {
  return (
    <button type="button" className={styles.link} onClick={() => void refreshConnection()}>
      <T>Retry</T>
    </button>
  );
}

function Gate() {
  const t = useTx();
  const { status, message } = useGlConnection();
  useEffect(() => {
    if (status === "idle") void refreshConnection();
  }, [status]);
  switch (status) {
    case "idle":
    case "checking":
      return (
        <div className={styles.center}>
          <Spinner size={14} />
          <T>Connecting to GitLab…</T>
        </div>
      );
    case "notInstalled":
      return (
        <EmptyState
          title="GitLab CLI (glab) not found"
          actions={
            <>
              <button
                type="button"
                className={styles.link}
                onClick={() => void executeAction("gitlab.openUrl", INSTALL_URL)}
              >
                <T>Install glab</T>
              </button>
              <Retry />
            </>
          }
        >
          <T>Merge requests are loaded through the GitLab CLI. Install it, then sign in with</T>{" "}
          <span className={styles.code}>glab auth login</span>
        </EmptyState>
      );
    case "notLoggedIn":
      return (
        <EmptyState title="Not signed in to GitLab" actions={<Retry />}>
          <div>
            <T>Run this in the terminal, then retry:</T> <span className={styles.code}>glab auth login</span>
          </div>
          <div className={styles.errorBody}>{message}</div>
        </EmptyState>
      );
    case "notGitLab":
      return (
        <EmptyState title="No GitLab remote" actions={<Retry />}>
          <div>{t("None of the project's Git remotes points to a GitLab host glab is signed in to.")}</div>
          <div className={styles.errorBody}>{message}</div>
        </EmptyState>
      );
    case "error":
      return (
        <EmptyState title="Can't connect to GitLab" actions={<Retry />}>
          <div className={styles.errorBody}>{message}</div>
        </EmptyState>
      );
    case "ready":
      return <Connected />;
  }
}

function Connected() {
  const active = useMrTabs((s) => s.active);
  return (
    <div className={styles.root}>
      <BusyBanner />
      <div className={styles.content} hidden={active !== "list"}>
        <ListPanel />
      </div>
      {parseMrKey(active) ? (
        <div className={styles.content}>
          <DetailsPanel key={active} mrRef={parseMrKey(active)!} />
        </div>
      ) : null}
      {active === "create" ? (
        <div className={styles.content}>
          <CreatePanel />
        </div>
      ) : null}
    </div>
  );
}

export function MergeRequestsToolWindow() {
  return <Gate />;
}

function tabMenu(id: MrTabId, all: MrTabId[]): MenuItem[] {
  return [
    { label: "Close Tab", disabled: id === "list", run: () => closeTab(id) },
    {
      label: "Close Other Tabs",
      disabled: all.filter((t) => t !== "list" && t !== id).length === 0,
      run: () => all.forEach((t) => t !== id && closeTab(t)),
    },
  ];
}

/** Header content: the list tab and the `!N` tabs while connected. */
export function MergeRequestsTabs() {
  const t = useTx();
  const project = useGlConnection((s) => s.project);
  const tabs = useMrTabs((s) => s.tabs);
  const active = useMrTabs((s) => s.active);
  useMrDetails((s) => s.entries); // Tab tooltips follow loaded titles.
  const shownAll = useMrProjects((s) => s.all);
  const shownCount = useMrProjects((s) => shownProjectIds(s).length);
  if (!project) return null;
  const name = project.pathWithNamespace.slice(project.pathWithNamespace.lastIndexOf("/") + 1);
  // The list tab names what it shows: this project, or how many.
  const listLabel = shownAll ? t("All projects") : shownCount > 1 ? t`${shownCount} projects` : name;
  const tabLabel = (ref: MrRef) =>
    ref.project === project.id ? `!${ref.iid}` : `${projectName(ref.project).split("/").pop()}!${ref.iid}`;
  const ids: MrTabId[] = ["list", ...tabs];
  return (
    <Tabs
      variant="compact"
      className={styles.tabs}
      aria-label="Merge request tabs"
      activeId={active}
      onSelect={(id) => selectTab(id)}
      onClose={(id) => closeTab(id)}
      onContextMenu={(id, e) => showContextMenu(e, tabMenu(id, ids))}
      items={[
        {
          id: "list",
          label: listLabel,
          verbatim: shownCount <= 1 && !shownAll,
          tooltip: project.pathWithNamespace,
          closable: false,
        },
        ...tabs.map((tab) =>
          tab === "create"
            ? { id: "create", label: t("New Merge Request"), closable: true }
            : {
                id: tab,
                label: tabLabel(parseMrKey(tab)!),
                verbatim: true,
                closable: true,
                tooltip: cachedMergeRequest(parseMrKey(tab)!)?.title,
              },
        ),
      ]}
    />
  );
}

/** Title actions: Refresh and Open on GitLab. */
export function MergeRequestsHeaderActions() {
  const project = useGlConnection((s) => s.project);
  if (!project) return null;
  return (
    <>
      <IconButton icon="plus" size="small" iconSize={16} action="gitlab.createMergeRequest" />
      <IconButton icon="refresh" size="small" iconSize={16} action="gitlab.refresh" />
      <IconButton icon="external-link" size="small" iconSize={16} action="gitlab.openInBrowser" />
    </>
  );
}

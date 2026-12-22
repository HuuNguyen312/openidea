/**
 * The list tab (WebStorm's `GitLabMergeRequestsPanelFactory`): the search panel (`SearchPanel`), then
 * 50 merge requests per page with the next page loaded near the end of the scroll. Enter or a
 * double-click opens the `!N` tab.
 */
import { useEffect, useRef, type MouseEvent } from "react";
import { useTx } from "@/platform/i18n";
import { EmptyState, Icon, List, ProgressBar, T, showContextMenu, type MenuItem } from "@/ui";
import type { GlMergeRequest } from "./api";
import { SearchPanel } from "./SearchPanel";
import {
  EMPTY_FILTERS,
  filterCount,
  loadMore,
  mrKey,
  openTab,
  refOf,
  reloadList,
  sameMr,
  setFilters,
  setSelection,
  shownProjectIds,
  useGlConnection,
  useMrList,
  useMrProjects,
  useMrTabs,
  type MrRef,
} from "./store";
import { PipelineIcon, relativeDate, stateIcon, stateLabel } from "./ui";
import styles from "./MergeRequests.module.css";

const ROW_HEIGHT = 44;

function contextMenu(ref: MrRef): MenuItem[] {
  return [
    { kind: "action", action: "gitlab.mergeRequest.show", arg: ref },
    { kind: "action", action: "gitlab.mergeRequest.checkoutBranch", arg: ref },
    { kind: "action", action: "gitlab.mergeRequest.openInBrowser", arg: ref },
    { kind: "action", action: "gitlab.mergeRequest.copyUrl", arg: ref },
    { kind: "separator" },
    { kind: "action", action: "gitlab.refresh", label: "Refresh List" },
  ];
}

function Row({ mr }: { mr: GlMergeRequest }) {
  const t = useTx();
  // Several projects listed: name the project with the number (`group/app!12`).
  const several = useMrProjects((p) => shownProjectIds(p).length > 1);
  const iid = several ? (mr.references?.full ?? `!${mr.iid}`) : `!${mr.iid}`;
  const author = mr.author.name || mr.author.username;
  const updated = relativeDate(mr.updated_at);
  const count = mr.user_notes_count;
  return (
    <div className={styles.row}>
      <span title={stateLabel(mr)}>
        <Icon name={stateIcon(mr)} size={16} />
      </span>
      <div className={styles.rowMain}>
        <span className={styles.rowTitle} title={mr.title}>
          {mr.title}
        </span>
        <span className={styles.rowInfo}>{t`${iid} by ${author}, updated ${updated}`}</span>
      </div>
      <span className={styles.rowSide}>
        {mr.head_pipeline ? <PipelineIcon status={mr.head_pipeline.status} /> : null}
        {mr.user_notes_count > 0 ? (
          <span title={t`${count} comments`}>
            <Icon name="review-comment" size={14} /> {mr.user_notes_count}
          </span>
        ) : null}
      </span>
    </div>
  );
}

export function ListPanel() {
  const t = useTx();
  const project = useGlConnection((s) => s.project);
  const { filters, items, loading, loaded, error, hasMore } = useMrList();
  const selection = useMrTabs((s) => s.selection);
  const body = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!loaded && !loading) void reloadList();
  }, [loaded, loading]);

  // A short first page may not fill the view: keep loading while there is no scrollbar.
  useEffect(() => {
    if (!loaded || loading || !hasMore || error) return;
    const list = body.current?.querySelector<HTMLElement>("[role=listbox]");
    if (list && list.scrollHeight <= list.clientHeight) loadMore();
  }, [items.length, loaded, loading, hasMore, error]);

  if (!project) return null;
  const projectTitle = project.pathWithNamespace;
  const index = items.findIndex((m) => sameMr(refOf(m), selection));
  const onScroll = (e: React.UIEvent) => {
    const el = e.target as HTMLElement;
    if (el.scrollTop + el.clientHeight > el.scrollHeight * 0.7) loadMore();
  };

  const empty = loading ? (
    <EmptyState title="Loading…" />
  ) : error ? (
    <EmptyState
      title="Failed to load merge requests."
      actions={
        <button type="button" className={styles.link} onClick={() => void reloadList()}>
          <T>Retry loading list</T>
        </button>
      }
    >
      <div className={styles.errorBody}>{error}</div>
    </EmptyState>
  ) : filterCount(filters) || filters.search ? (
    <EmptyState
      title="No merge requests matching filters."
      actions={
        <button type="button" className={styles.link} onClick={() => setFilters(EMPTY_FILTERS)}>
          <T>Clear filters</T>
        </button>
      }
    />
  ) : (
    <EmptyState title={t`No merge requests in ${projectTitle}`} />
  );

  return (
    <>
      <SearchPanel />
      {loading && items.length > 0 ? <ProgressBar className={styles.progress} aria-label={t("Loading")} /> : null}
      <div ref={body} className={styles.listBody} onScrollCapture={onScroll}>
        <List
          items={items}
          getKey={(m) => mrKey(refOf(m))}
          rowHeight={ROW_HEIGHT}
          activeIndex={index < 0 ? undefined : index}
          onActiveChange={(i) => setSelection(items[i] ? refOf(items[i]) : null)}
          onActivate={(m, _i, e) => {
            // Enter or a double-click opens it; a click only selects (as in IntelliJ's list).
            if (e.type === "click" && (e as MouseEvent).detail !== 2) return;
            openTab(refOf(m));
          }}
          onContextMenu={(m, _i, e: MouseEvent) => {
            e.preventDefault();
            setSelection(refOf(m));
            showContextMenu(e, contextMenu(refOf(m)));
          }}
          renderItem={(m) => <Row mr={m} />}
          empty={items.length ? undefined : empty}
          aria-label={t("Merge requests")}
        />
      </div>
    </>
  );
}

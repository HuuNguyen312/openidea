/**
 * A `!N` tab of the Merge Requests tool window (WebStorm's `GitLabMergeRequestDetailsComponentFactory`),
 * top to bottom: the title with `!N` and the state tag, the branches ("target ← source"), the links
 * (View Timeline, Checkout, ⋯), the commit picker, the selected commit's info, the changes tree, the
 * status section and the review flow buttons. Right-click elsewhere: `GitLab.Merge.Request.Details.Popup`
 * (Refresh Merge Request, View Merge Request in Browser, Copy Merge Request URL).
 */
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { writeClipboardText } from "@/platform/clipboard";
import { executeAction } from "@/platform/actions";
import { useTx } from "@/platform/i18n";
import { IconButton, Spinner, T, showContextMenu, tooltipAttrs, type MenuItem } from "@/ui";
import { ChangesTree } from "./details/ChangesTree";
import { CommitInfo, CommitPicker } from "./details/CommitPicker";
import { overallReviewState, reviewRequestState, reviewersStates } from "./details/model";
import { ReviewActions } from "./details/ReviewActions";
import { StatusSection } from "./details/StatusSection";
import {
  checkoutMergeRequest,
  isLocalProject,
  loadCommitFiles,
  loadDetails,
  mrKey,
  prefetchDiff,
  useCommitFiles,
  useMrDetails,
  type MrEntry,
  type MrRef,
} from "./store";
import { openTimeline } from "./timeline/input";
import type { GlMergeRequest } from "./api";
import styles from "./details/Details.module.css";

const PANEL_MENU = (ref: MrRef): MenuItem[] => [
  { kind: "action", action: "gitlab.mergeRequest.refresh", arg: ref },
  { kind: "action", action: "gitlab.mergeRequest.openInBrowser", arg: ref },
  { kind: "action", action: "gitlab.mergeRequest.copyUrl", arg: ref },
];

export function DetailsPanel({ mrRef }: { mrRef: MrRef }) {
  const entry = useMrDetails((s) => s.entries[mrKey(mrRef)]);
  const onContextMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    showContextMenu(e, PANEL_MENU(mrRef));
  };
  return (
    <div className={styles.panel} onContextMenu={onContextMenu}>
      {entry?.mr ? (
        <Details mrRef={mrRef} entry={{ ...entry, mr: entry.mr }} />
      ) : entry?.error && !entry.loading ? (
        <div className={styles.centered}>
          <div className={styles.error}>{entry.error}</div>
          <button type="button" className={styles.link} onClick={() => void loadDetails(mrRef)}>
            <T>Retry loading merge request</T>
          </button>
        </div>
      ) : (
        <div className={styles.centered}>
          <Spinner size={16} />
        </div>
      )}
    </div>
  );
}

function Details({ mrRef, entry }: { mrRef: MrRef; entry: MrEntry & { mr: GlMergeRequest } }) {
  const tx = useTx();
  const { mr, commits } = entry;
  const [selected, setSelected] = useState(-1);
  // A single-commit merge request only has the cumulative list.
  const commit = commits.length > 1 ? (commits[selected] ?? null) : null;
  const commitKey = commit ? `${mrRef.project}:${commit.id}` : null;
  const commitFiles = useCommitFiles((s) => (commitKey ? s.files[commitKey] : undefined));
  useEffect(() => {
    if (commit) void loadCommitFiles(mrRef, commit.id);
  }, [commit, mrRef]);
  const files = commit ? commitFiles : entry.files;
  // Fetch the merge request's commits now, so its first diff opens without waiting for git.
  const head = mr.diff_refs?.head_sha ?? mr.sha;
  useEffect(() => {
    if (head) prefetchDiff(mrRef);
  }, [head, mrRef]);

  const reviewers = useMemo(
    () => reviewersStates(mr, entry.reviewers, entry.approvals),
    [mr, entry.reviewers, entry.approvals],
  );
  const reviewState = overallReviewState(reviewers, entry.approvals);
  const tag = reviewRequestState(mr);

  return (
    <>
      <div className={styles.titlePanel}>
        <div className={styles.titleRow}>
          <h2 className={styles.title}>
            {mr.title}{" "}
            <a
              href={mr.web_url}
              className={styles.number}
              {...tooltipAttrs(tx("View in browser"))}
              onClick={(e) => {
                e.preventDefault();
                void executeAction("gitlab.openUrl", mr.web_url);
              }}
            >
              !{mr.iid}
            </a>
          </h2>
          {tag !== "OPENED" && <span className={`${styles.stateTag} ${styles.tag}`}>{tag}</span>}
          {entry.loading && <Spinner size={12} />}
        </div>
        <div className={styles.branches} title={`${mr.target_branch} ← ${mr.source_branch}`}>
          {mr.target_branch} ← {mr.source_branch}
        </div>
        <ActionLinks mrRef={mrRef} mr={mr} />
      </div>
      <div className={styles.commitsAndBranches}>
        <CommitPicker commits={commits} selected={commit ? selected : -1} onSelect={setSelected} />
      </div>
      {commit && <CommitInfo key={commit.id} commit={commit} />}
      <div className={styles.changes}>
        {Array.isArray(files) ? (
          <ChangesTree
            key={commit?.id ?? "all"}
            mrRef={mrRef}
            files={files}
            commit={commit}
            discussions={entry.discussions}
          />
        ) : files && "error" in files ? (
          <div className={styles.centered}>
            <div className={styles.error}>{files.error}</div>
          </div>
        ) : (
          <div className={styles.centered}>
            <Spinner size={14} />
            <T>Loading…</T>
          </div>
        )}
      </div>
      <StatusSection mr={mr} jobs={entry.jobs} reviewers={reviewers} busy={entry.loading} />
      <ReviewActions
        mr={mr}
        approvals={entry.approvals}
        reviewers={reviewers}
        reviewState={reviewState}
        draftNotes={entry.draftNotes}
      />
    </>
  );
}

/** `CodeReviewDetailsBranchComponentFactory.createActionLinks`: View Timeline, Checkout, ⋯ (branch actions). */
function ActionLinks({ mrRef, mr }: { mrRef: MrRef; mr: GlMergeRequest }) {
  const more = useRef<HTMLButtonElement>(null);
  const local = isLocalProject(mrRef);
  const showBranches = () => {
    const r = more.current?.getBoundingClientRect();
    if (!r) return;
    showContextMenu({ x: r.left, y: r.bottom }, [
      { label: "Checkout", icon: "branch", disabled: !local, run: () => void checkoutMergeRequest(mrRef) },
      { label: "Copy Branch Name", icon: "copy", run: () => void writeClipboardText(mr.source_branch) },
    ]);
  };
  return (
    <div className={styles.actionLinks}>
      <button type="button" className={styles.link} onClick={() => void openTimeline(mrRef)}>
        <T>View Timeline</T>
      </button>
      {local && (
        <button type="button" className={styles.link} onClick={() => void checkoutMergeRequest(mrRef)}>
          <T>Checkout</T>
        </button>
      )}
      <IconButton
        ref={more}
        icon="more-horizontal"
        size="small"
        title="More"
        className={styles.moreLink}
        onClick={showBranches}
      />
    </div>
  );
}

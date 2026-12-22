/**
 * The status section (`GitLabMergeRequestDetailsStatusChecksComponentFactory`), top to bottom: the CI
 * line with "Details…" (the jobs, opened in the browser), the conflicts line with Resolve, "Review has
 * conversations that must be resolved", "Source branch must be rebased before merging" with Rebase,
 * "Missing reviewer", then a row per reviewer (right-click one who hasn't approved: "Remove … from
 * reviewers"). At most 149px high, scrolling.
 */
import { useRef, useState, type MouseEvent, type ReactNode } from "react";
import clsx from "clsx";
import { executeAction } from "@/platform/actions";
import { useTx } from "@/platform/i18n";
import { Icon, List, Popup, showContextMenu, T, tooltipAttrs } from "@/ui";
import type { GlJob, GlMergeRequest } from "../api";
import { isLocalProject, rebaseMergeRequest, refOf, setReviewers } from "../store";
import {
  JOB_ICON,
  REVIEWER_ICON,
  STATUS_ICON,
  ciSummary,
  hasConflicts,
  jobState,
  mustRebase,
  reviewerStatusText,
  unresolvedBlocking,
  type ReviewerWithState,
  type StatusIcon,
} from "./model";
import styles from "./Details.module.css";

const StatusGlyph = ({ icon }: { icon: StatusIcon }) => (
  <Icon name={STATUS_ICON[icon]} size={16} className={styles.statusIcon} />
);

function StatusLine({ icon, children }: { icon: StatusIcon; children: ReactNode }) {
  return (
    <div className={styles.statusRow}>
      <StatusGlyph icon={icon} />
      <span className={styles.statusText}>{children}</span>
    </div>
  );
}

export function StatusSection({
  mr,
  jobs,
  reviewers,
  busy,
}: {
  mr: GlMergeRequest;
  jobs: readonly GlJob[];
  reviewers: readonly ReviewerWithState[];
  busy: boolean;
}) {
  const ref = refOf(mr);
  const conflicts = mr.state === "opened" ? hasConflicts(mr) : false;
  return (
    <div className={styles.status}>
      <CiLine jobs={jobs} />
      {conflicts !== false && (
        <div className={styles.statusRow}>
          <StatusGlyph icon={conflicts === null ? "pending" : "failed"} />
          <span className={styles.statusText}>
            <T>{conflicts === null ? "Checking branch for conflicts" : "Branch has conflicts that must be resolved"}</T>
          </span>
          {conflicts && (
            <button
              type="button"
              className={styles.link}
              disabled={busy}
              // GitLab resolves conflicts in its own editor; the local merge needs the source project here.
              {...(isLocalProject(ref) ? {} : tooltipAttrs("The source project is private or does not exist"))}
              onClick={() => void executeAction("gitlab.openUrl", `${mr.web_url}/conflicts`)}
            >
              <T>Resolve</T>
            </button>
          )}
        </div>
      )}
      {mr.state === "opened" && unresolvedBlocking(mr) && (
        <StatusLine icon="failed">
          <T>Review has conversations that must be resolved</T>
        </StatusLine>
      )}
      {mustRebase(mr) && (
        <div className={styles.statusRow}>
          <StatusGlyph icon="failed" />
          <span className={styles.statusText}>
            <T>Source branch must be rebased before merging</T>
          </span>
          <button type="button" className={styles.link} disabled={busy} onClick={() => void rebaseMergeRequest(ref)}>
            <T>Rebase</T>
          </button>
        </div>
      )}
      {!reviewers.length && (
        <StatusLine icon="warning">
          <T>Missing reviewer</T>
        </StatusLine>
      )}
      {reviewers.map((r) => (
        <ReviewerRow key={r.user.id} mr={mr} entry={r} />
      ))}
    </div>
  );
}

function CiLine({ jobs }: { jobs: readonly GlJob[] }) {
  const tx = useTx();
  const link = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const summary = ciSummary(jobs);
  if (!summary) return null;
  return (
    <div className={styles.statusRow}>
      <StatusGlyph icon={summary.icon} />
      <span className={styles.statusText}>
        <T>{summary.text}</T>
      </span>
      <button ref={link} type="button" className={styles.link} onClick={() => setOpen(true)}>
        <T>Details…</T>
      </button>
      {open && (
        <Popup
          open
          anchor={link}
          placement="top-start"
          onClose={() => setOpen(false)}
          aria-label={tx("Open in Browser")}
          className={styles.branchPopup}
        >
          <List
            items={jobs}
            getKey={(j) => String(j.id)}
            rowHeight={26}
            hoverSelects
            className={styles.jobsList}
            aria-label={tx("Open in Browser")}
            onActivate={(j) => {
              setOpen(false);
              void executeAction("gitlab.openUrl", j.web_url);
            }}
            renderItem={(j, state) => (
              <div className={styles.popupRow} data-active={state.active || undefined}>
                <Icon name={STATUS_ICON[JOB_ICON[jobState(j.status)]]} size={16} />
                <span>{j.name}</span>
              </div>
            )}
          />
        </Popup>
      )}
    </div>
  );
}

function ReviewerRow({ mr, entry }: { mr: GlMergeRequest; entry: ReviewerWithState }) {
  const tx = useTx();
  const { user, state } = entry;
  const name = user.name || user.username;
  const onContextMenu = (e: MouseEvent) => {
    if (state === "ACCEPTED") return;
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(e, [
      {
        label: tx`Remove ${name} from reviewers`,
        verbatim: true,
        run: () =>
          void setReviewers(
            refOf(mr),
            mr.reviewers.filter((r) => r.id !== user.id).map((r) => r.id),
          ),
      },
    ]);
  };
  return (
    <div className={clsx(styles.statusRow, styles.reviewerRow)} onContextMenu={onContextMenu}>
      <Icon name={REVIEWER_ICON[state]} size={16} className={styles.statusIcon} />
      {user.avatar_url ? (
        <img
          className={clsx(styles.avatar, styles[`ring${state}`])}
          src={user.avatar_url}
          alt=""
          width={18}
          height={18}
        />
      ) : null}
      <span className={styles.statusText} title={`@${user.username}`}>
        {reviewerStatusText(state, name)}
      </span>
    </div>
  );
}

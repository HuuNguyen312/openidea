/** Small pieces shared by the Merge Requests views: Markdown bodies, avatars, dates, state icons. */
import clsx from "clsx";
import { useMarkupHtml } from "@/editor/lsp/markdown";
import { tx } from "@/platform/i18n";
import { openExternalUrl } from "@/platform/openUrl";
import { Icon, T, type IconName } from "@/ui";
import type { GlMergeRequest, GlUser } from "./api";
import styles from "./MergeRequests.module.css";

export function Markdown({ text, emptyText }: { text: string | null | undefined; emptyText?: string }) {
  const html = useMarkupHtml({ kind: "markdown", value: text ?? "" }, false);
  if (!text?.trim())
    return emptyText ? (
      <div className={styles.empty}>
        <T>{emptyText}</T>
      </div>
    ) : null;
  return (
    <div
      className={styles.markdown}
      onClick={(e) => {
        const a = (e.target as HTMLElement).closest("a");
        if (!a) return;
        e.preventDefault();
        const href = a.getAttribute("href") ?? "";
        if (/^https?:/i.test(href)) void openExternalUrl(href);
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}

export function Person({ user }: { user: GlUser }) {
  return (
    <span className={styles.person} title={`@${user.username}`}>
      {user.avatar_url ? <img className={styles.avatar} src={user.avatar_url} alt="" /> : null}
      <span>{user.name || user.username}</span>
    </span>
  );
}

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["year", 365 * 24 * 3600],
  ["month", 30 * 24 * 3600],
  ["week", 7 * 24 * 3600],
  ["day", 24 * 3600],
  ["hour", 3600],
  ["minute", 60],
];

/** "3 days ago", "just now". */
export function relativeDate(iso: string, now = Date.now()): string {
  const seconds = Math.round((new Date(iso).getTime() - now) / 1000);
  if (!Number.isFinite(seconds)) return "";
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return fmt.format(Math.round(seconds / size), unit);
  }
  return tx("just now");
}

export function stateIcon(mr: Pick<GlMergeRequest, "state" | "draft">): IconName {
  if (mr.state === "merged") return "github-pr-merged";
  if (mr.state === "closed" || mr.state === "locked") return "github-pr-closed";
  return mr.draft ? "github-pr-draft" : "github-pr-open";
}

export function stateLabel(mr: Pick<GlMergeRequest, "state" | "draft">): string {
  if (mr.state === "merged") return tx("Merged");
  if (mr.state === "closed" || mr.state === "locked") return tx("Closed");
  return mr.draft ? tx("Draft") : tx("Open");
}

/** The icon and text of a pipeline status. */
export function pipelineStatus(status: string): { icon: IconName; text: string; tone: string } {
  switch (status) {
    case "success":
      return { icon: "green-checkmark", text: tx("Pipeline passed"), tone: styles.success! };
    case "failed":
      return { icon: "ci-failed", text: tx("Pipeline failed"), tone: styles.danger! };
    case "canceled":
      return { icon: "ci-skipped", text: tx("Pipeline canceled"), tone: "" };
    case "skipped":
      return { icon: "ci-skipped", text: tx("Pipeline skipped"), tone: "" };
    case "manual":
      return { icon: "ci-pending", text: tx("Pipeline waiting for a manual action"), tone: styles.warning! };
    case "running":
      return { icon: "ci-pending", text: tx("Pipeline running"), tone: "" };
    default:
      return { icon: "ci-pending", text: tx("Pipeline pending"), tone: "" };
  }
}

export function PipelineIcon({ status }: { status: string }) {
  const p = pipelineStatus(status);
  return (
    <span className={clsx(p.tone)} title={p.text}>
      <Icon name={p.icon} size={14} />
    </span>
  );
}

/** What blocks the merge, from GitLab's `detailed_merge_status`; null when nothing does. */
export function mergeBlocker(mr: GlMergeRequest): string | null {
  if (mr.has_conflicts) return tx("Merge conflicts must be resolved");
  switch (mr.detailed_merge_status) {
    case undefined:
    case "mergeable":
      return null;
    case "checking":
    case "unchecked":
    case "preparing":
      return tx("Checking whether it can be merged…");
    case "ci_must_pass":
      return tx("The pipeline must succeed");
    case "ci_still_running":
      return tx("The pipeline is still running");
    case "discussions_not_resolved":
      return tx("All threads must be resolved");
    case "draft_status":
      return tx("It is a draft");
    case "not_approved":
      return tx("Approvals are required");
    case "blocked_status":
      return tx("Blocked by another merge request");
    case "need_rebase":
      return tx("The source branch must be rebased");
    case "not_open":
      return tx("It is not open");
    case "requested_changes":
      return tx("A reviewer requested changes");
    default:
      return mr.detailed_merge_status.replace(/_/g, " ");
  }
}

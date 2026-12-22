/**
 * The details tab's rules, as WebStorm's GitLab plugin has them (`GitLabMergeRequestReviewFlowViewModel`,
 * `GitLabMergeRequestStatusViewModel`, `GitLabMergeRequestDetailsActionsComponentFactory` and
 * collaboration-tools' `CodeReviewDetails*ComponentFactory`).
 */
import { buildFileTree, type FileTreeNode } from "@/features/vcs/fileTree";
import type { EffectiveKind } from "@/features/vcs/model";
import { tx } from "@/platform/i18n";
import type { GlApprovals, GlDiffFile, GlJob, GlMergeRequest, GlReviewer, GlUser } from "../api";

export type ReviewRequestState = "OPENED" | "DRAFT" | "CLOSED" | "MERGED";
export type ReviewState = "ACCEPTED" | "WAIT_FOR_UPDATES" | "NEED_REVIEW";
export type ReviewRole = "AUTHOR" | "REVIEWER" | "GUEST";

export function reviewRequestState(mr: Pick<GlMergeRequest, "state" | "draft">): ReviewRequestState {
  if (mr.state === "merged") return "MERGED";
  if (mr.state === "closed") return "CLOSED";
  return mr.draft ? "DRAFT" : "OPENED";
}

/** `MergeRequestInteraction.toReviewState`: approved, else reviewed, else waiting. */
export function reviewerState(r: GlReviewer, approvals: GlApprovals | null): ReviewState {
  if (r.state === "approved" || approvals?.approved_by.some((a) => a.user.id === r.user.id)) return "ACCEPTED";
  if (r.state === "reviewed" || r.state === "requested_changes") return "WAIT_FOR_UPDATES";
  return "NEED_REVIEW";
}

export interface ReviewerWithState {
  user: GlUser;
  state: ReviewState;
}

/** The reviewers with their states; the merge request's own list until the reviewers' states load. */
export function reviewersStates(
  mr: Pick<GlMergeRequest, "reviewers">,
  reviewers: readonly GlReviewer[] | null,
  approvals: GlApprovals | null,
): ReviewerWithState[] {
  const list = reviewers ?? mr.reviewers.map((user) => ({ user, state: "unreviewed" }));
  return list.map((r) => ({ user: r.user, state: reviewerState(r, approvals) }));
}

/** The overall review state: approved (all required approvals), else anyone reviewed, else waiting. */
export function overallReviewState(
  reviewers: readonly ReviewerWithState[],
  approvals: GlApprovals | null,
): ReviewState {
  if (approvals?.approved) return "ACCEPTED";
  if (reviewers.some((r) => r.state === "WAIT_FOR_UPDATES")) return "WAIT_FOR_UPDATES";
  return "NEED_REVIEW";
}

export function reviewRole(mr: Pick<GlMergeRequest, "author" | "reviewers">, me: string | null): ReviewRole {
  if (me && mr.author.username === me) return "AUTHOR";
  if (me && mr.reviewers.some((r) => r.username === me)) return "REVIEWER";
  return "GUEST";
}

export type MoreAction = "requestReview" | "merge" | "rebase" | "close";

export interface OpenedActions {
  requestReview: boolean;
  reRequestReview: boolean;
  merge: boolean;
  submitReview: boolean;
  setMyselfAsReviewer: boolean;
  more: MoreAction[];
}

const NO_ACTIONS: OpenedActions = {
  requestReview: false,
  reRequestReview: false,
  merge: false,
  submitReview: false,
  setMyselfAsReviewer: false,
  more: [],
};

/** The buttons and the ⋯ menu of an open merge request for `role`. */
export function openedActions(
  role: ReviewRole,
  state: ReviewState,
  reviewers: readonly ReviewerWithState[],
): OpenedActions {
  if (role === "REVIEWER")
    return { ...NO_ACTIONS, submitReview: true, more: ["requestReview", "merge", "rebase", "close"] };
  if (role === "GUEST")
    return { ...NO_ACTIONS, setMyselfAsReviewer: true, more: ["requestReview", "merge", "rebase", "close"] };
  const requested = reviewers.filter((r) => r.state === "NEED_REVIEW").length;
  return {
    ...NO_ACTIONS,
    requestReview: state === "NEED_REVIEW" || (state === "WAIT_FOR_UPDATES" && requested > 0),
    reRequestReview: state === "WAIT_FOR_UPDATES" && requested === 0,
    merge: state === "ACCEPTED",
    more: state === "ACCEPTED" ? ["requestReview", "rebase", "close"] : ["merge", "rebase", "close"],
  };
}

export function reviewerStatusText(state: ReviewState, name: string): string {
  if (state === "ACCEPTED") return tx`${name} approved review`;
  if (state === "WAIT_FOR_UPDATES") return tx`${name} is waiting for updates`;
  return tx`Waiting for review from ${name}`;
}

/** `ReviewDetailsUIUtil.getReviewStateIcon` (new UI). */
export const REVIEWER_ICON: Record<ReviewState, string> = {
  ACCEPTED: "success",
  WAIT_FOR_UPDATES: "error",
  NEED_REVIEW: "warning",
};

// CI

export type CiJobState = "FAILED" | "PENDING" | "SKIPPED" | "SUCCESS";
export type StatusIcon = "success" | "failed" | "pending" | "failedInProgress" | "skipped" | "warning";

export const STATUS_ICON: Record<StatusIcon, string> = {
  success: "success",
  failed: "ci-failed",
  pending: "ci-pending",
  failedInProgress: "ci-failed-in-progress",
  skipped: "ci-skipped",
  warning: "warning",
};

export const JOB_ICON: Record<CiJobState, StatusIcon> = {
  FAILED: "failed",
  PENDING: "pending",
  SKIPPED: "skipped",
  SUCCESS: "success",
};

/** `GitLabCiJobStatus.toCiState`. */
export function jobState(status: string): CiJobState {
  switch (status) {
    case "canceled":
    case "failed":
      return "FAILED";
    case "manual":
    case "skipped":
      return "SKIPPED";
    case "success":
      return "SUCCESS";
    default:
      return "PENDING";
  }
}

/** The CI line (`calcPipelineIcon` / `calcPipelineText`); null without jobs. */
export function ciSummary(jobs: readonly GlJob[]): { icon: StatusIcon; text: string } | null {
  if (!jobs.length) return null;
  const states = jobs.map((j) => jobState(j.status));
  const failed = states.filter((s) => s === "FAILED").length;
  const pending = states.filter((s) => s === "PENDING").length;
  if (jobs.every((j, i) => j.allow_failure || states[i] === "SUCCESS"))
    return { icon: "success", text: "All required checks have passed" };
  if (pending && failed) return { icon: "failedInProgress", text: "Checks in progress, and some already failed…" };
  if (pending) return { icon: "pending", text: "Checks in progress…" };
  return { icon: "failed", text: "Checks failed" };
}

/** Conflicts: null while GitLab is still checking. */
export function hasConflicts(mr: Pick<GlMergeRequest, "has_conflicts" | "detailed_merge_status">): boolean | null {
  if (mr.has_conflicts) return true;
  const s = mr.detailed_merge_status;
  return s === "checking" || s === "unchecked" || s === "preparing" ? null : false;
}

export const unresolvedBlocking = (mr: Pick<GlMergeRequest, "detailed_merge_status">) =>
  mr.detailed_merge_status === "discussions_not_resolved";

export const mustRebase = (mr: Pick<GlMergeRequest, "state" | "detailed_merge_status" | "user">) =>
  mr.state === "opened" && !!mr.user?.can_merge && mr.detailed_merge_status === "need_rebase";

// Commits

export const commitsTitle = (count: number) => (count === 1 ? "Changes" : "Changes from");

/** Index of the next (1) / previous (-1) commit, or null at either end or with all commits shown. */
export function stepCommit(selected: number, count: number, dir: 1 | -1): number | null {
  if (selected < 0) return null;
  const next = selected + dir;
  return next >= 0 && next < count ? next : null;
}

/** A commit message's body (what follows the subject line). */
export function commitBody(message: string | undefined): string {
  if (!message) return "";
  const nl = message.indexOf("\n");
  return nl < 0 ? "" : message.slice(nl + 1).trim();
}

// Changes tree

export interface ProgressState {
  isRead: boolean;
  discussions: number;
}

const fileName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function changesTree(files: readonly GlDiffFile[], groupByDirectory: boolean): FileTreeNode<GlDiffFile>[] {
  if (groupByDirectory) return buildFileTree(files, (f) => f.new_path);
  return [...files]
    .sort((a, b) => fileName(a.new_path).localeCompare(fileName(b.new_path)) || a.new_path.localeCompare(b.new_path))
    .map((f) => ({ key: `f:${f.new_path}`, name: fileName(f.new_path), file: f, children: [], count: 1 }));
}

/** The repository node above the changes (selecting it selects every change). Null for no changes. */
export function withTreeRoot(
  roots: readonly FileTreeNode<GlDiffFile>[],
  name: string,
): FileTreeNode<GlDiffFile> | null {
  const count = roots.reduce((n, r) => n + r.count, 0);
  return count === 0 ? null : { key: "d:", name, file: null, children: [...roots], count };
}

export function progressOf(node: FileTreeNode<GlDiffFile>, leaf: (f: GlDiffFile) => ProgressState): ProgressState {
  if (node.file) return leaf(node.file);
  let isRead = true;
  let discussions = 0;
  for (const c of node.children) {
    const s = progressOf(c, leaf);
    isRead &&= s.isRead;
    discussions += s.discussions;
  }
  return { isRead, discussions };
}

/** Files of the selected nodes, folders contributing all theirs, in tree order. */
export function selectedFiles(roots: readonly FileTreeNode<GlDiffFile>[], keys: ReadonlySet<string>): GlDiffFile[] {
  const out: GlDiffFile[] = [];
  const seen = new Set<string>();
  const add = (n: FileTreeNode<GlDiffFile>) => {
    if (n.file) {
      if (!seen.has(n.file.new_path)) out.push(n.file);
      seen.add(n.file.new_path);
    } else n.children.forEach(add);
  };
  const walk = (ns: readonly FileTreeNode<GlDiffFile>[]) => {
    for (const n of ns) {
      if (keys.has(n.key)) add(n);
      else walk(n.children);
    }
  };
  walk(roots);
  return out;
}

export function changeKind(f: Pick<GlDiffFile, "new_file" | "deleted_file">): EffectiveKind {
  if (f.new_file) return "added";
  if (f.deleted_file) return "deleted";
  return "modified";
}

/** Unresolved diff threads per file (the tree's comment counter). */
export function unresolvedByPath(
  discussions: readonly {
    notes: {
      resolvable: boolean;
      resolved?: boolean;
      position?: { new_path: string | null; old_path: string | null } | null;
    }[];
  }[],
): Map<string, number> {
  const out = new Map<string, number>();
  for (const d of discussions) {
    const first = d.notes[0];
    const path = first?.position?.new_path ?? first?.position?.old_path;
    if (!first || !path || !first.resolvable || first.resolved) continue;
    out.set(path, (out.get(path) ?? 0) + 1);
  }
  return out;
}

/** `GitLabMarkFilesViewedAction` / `GitLabMarkFilesNotViewedAction`. */
export const viewedToggleText = (allViewed: boolean) => (allViewed ? "Mark as Not Viewed" : "Mark as Viewed");

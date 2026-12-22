/**
 * GitLab REST v4 through glab (`commands.glabApi`, which runs `glab api` in the project's
 * repository with glab's own authentication, self-managed hosts included). Every request
 * addresses the connected project by id, so no glab placeholder is involved.
 */
import { call, commands } from "@/platform/ipc";

export type GlMethod = "GET" | "POST" | "PUT" | "DELETE";

export const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A REST call relative to `/api/v4`; `paginate` concatenates every page. Empty bodies come back as `null`. */
export async function rest<T>(method: GlMethod, endpoint: string, body?: unknown, paginate = false): Promise<T> {
  const text = await call(
    commands.glabApi(null, {
      method,
      endpoint,
      body: body === undefined ? null : JSON.stringify(body),
      paginate,
    }),
  );
  return parseRest<T>(text);
}

/** A REST call whose body is plain text (raw file contents). */
export function restText(endpoint: string): Promise<string> {
  return call(commands.glabApi(null, { method: "GET", endpoint, body: null, paginate: false }));
}

/** glab prints the pages of a paginated array either as one array or as one array per page. */
export function parseRest<T>(text: string): T {
  const trimmed = text.trim();
  if (!trimmed) return null as T;
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    // Concatenated pages: `[…]\n[…]`.
    const pages = trimmed.split(/\]\s*\[/).map((p, i, all) => {
      const open = i === 0 ? p : `[${p}`;
      return i === all.length - 1 ? open : `${open}]`;
    });
    return pages.flatMap((p) => JSON.parse(p) as unknown[]) as T;
  }
}

export const query = (params: Record<string, string | number | boolean | null | undefined>) => {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join("&")}` : "";
};

export interface GlUser {
  id: number;
  username: string;
  name: string;
  avatar_url: string | null;
  web_url?: string;
}

export interface GlPipeline {
  id: number;
  /** created, waiting_for_resource, preparing, pending, running, success, failed, canceled, skipped, manual, scheduled */
  status: string;
  web_url: string;
}

export type GlMrState = "opened" | "closed" | "merged" | "locked";

export interface GlMergeRequest {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  state: GlMrState;
  draft: boolean;
  created_at: string;
  updated_at: string;
  merged_at?: string | null;
  closed_at?: string | null;
  author: GlUser;
  assignees: GlUser[];
  reviewers: GlUser[];
  labels: string[];
  source_branch: string;
  target_branch: string;
  source_project_id: number;
  target_project_id: number;
  web_url: string;
  user_notes_count: number;
  has_conflicts: boolean;
  /** mergeable, checking, ci_must_pass, ci_still_running, discussions_not_resolved, draft_status, not_approved, conflict, … */
  detailed_merge_status?: string;
  merge_when_pipeline_succeeds?: boolean;
  squash?: boolean;
  sha: string | null;
  head_pipeline?: GlPipeline | null;
  diff_refs?: { base_sha: string; head_sha: string; start_sha: string } | null;
  references?: { short: string; full: string };
  user?: { can_merge: boolean };
  force_remove_source_branch?: boolean | null;
  milestone?: { title: string } | null;
}

export interface GlApprovals {
  approved: boolean;
  approvals_required?: number;
  approvals_left?: number;
  approved_by: { user: GlUser }[];
  user_has_approved: boolean;
  user_can_approve: boolean;
}

export interface GlDiffFile {
  old_path: string;
  new_path: string;
  new_file: boolean;
  renamed_file: boolean;
  deleted_file: boolean;
  /** The file's unified diff (hunks only). */
  diff?: string;
}

/** A project of the project picker. */
export interface GlProjectSummary {
  id: number;
  name: string;
  path_with_namespace: string;
  web_url: string;
}

export interface GlLabel {
  id: number;
  name: string;
  color: string;
}

export interface GlBranch {
  name: string;
  default: boolean;
}

export interface GlCompare {
  commits: GlCommit[];
  diffs: GlDiffFile[];
}

export interface NewMergeRequest {
  source_branch: string;
  target_branch: string;
  title: string;
  description: string;
  assignee_ids: number[];
  reviewer_ids: number[];
  labels: string;
  remove_source_branch: boolean;
  squash: boolean;
}

export interface GlCommit {
  id: string;
  short_id: string;
  title: string;
  /** The whole commit message (title, blank line, body). */
  message?: string;
  author_name: string;
  created_at: string;
  authored_date?: string;
  parent_ids?: string[];
}

/** A reviewer and where their review stands (`GET merge_requests/:iid/reviewers`). */
export interface GlReviewer {
  user: GlUser;
  /** unreviewed, reviewed, requested_changes, approved, unapproved, review_started */
  state: string;
}

/** A pipeline job (the CI line's "Details…" popup). */
export interface GlJob {
  id: number;
  name: string;
  /** created, pending, running, failed, success, canceled, skipped, manual, … */
  status: string;
  allow_failure: boolean;
  web_url: string;
}

/** A pending review comment (`draft_notes`). */
export interface GlDraftNote {
  id: number;
  note: string;
  discussion_id?: string | null;
  position?: GlNotePosition | null;
}

export interface GlNotePosition {
  base_sha: string;
  start_sha: string;
  head_sha: string;
  old_path: string | null;
  new_path: string | null;
  position_type: string;
  old_line: number | null;
  new_line: number | null;
}

export interface GlNote {
  id: number;
  body: string;
  author: GlUser;
  created_at: string;
  updated_at: string;
  system: boolean;
  resolvable: boolean;
  resolved?: boolean;
  resolved_by?: GlUser | null;
  position?: GlNotePosition | null;
}

export interface GlDiscussion {
  id: string;
  individual_note: boolean;
  notes: GlNote[];
}

const mrPath = (projectId: number, iid: number) => `projects/${projectId}/merge_requests/${iid}`;

/** `GitLabMergeRequestsFiltersValue.toSearchQuery`: scope=all, then each set filter. */
export interface MrListParams {
  state: "opened" | "merged" | "closed" | null;
  author: string | null;
  assignee: string | null;
  reviewer: string | null;
  label: string | null;
  search: string;
  page: number;
  perPage: number;
}

export const api = {
  listMergeRequests(projectId: number, p: MrListParams): Promise<GlMergeRequest[]> {
    const q = query({
      scope: "all",
      state: p.state,
      author_username: p.author,
      assignee_username: p.assignee,
      reviewer_username: p.reviewer,
      labels: p.label,
      search: p.search.trim(),
      order_by: "updated_at",
      sort: "desc",
      per_page: p.perPage,
      page: p.page,
    });
    return rest("GET", `projects/${projectId}/merge_requests${q}`);
  },
  mergeRequest: (projectId: number, iid: number) => rest<GlMergeRequest>("GET", mrPath(projectId, iid)),
  approvals: (projectId: number, iid: number) => rest<GlApprovals>("GET", `${mrPath(projectId, iid)}/approvals`),
  diffs: (projectId: number, iid: number) =>
    rest<GlDiffFile[]>("GET", `${mrPath(projectId, iid)}/diffs?per_page=100`, undefined, true),
  commits: (projectId: number, iid: number) =>
    rest<GlCommit[]>("GET", `${mrPath(projectId, iid)}/commits?per_page=100`, undefined, true),
  discussions: (projectId: number, iid: number) =>
    rest<GlDiscussion[]>("GET", `${mrPath(projectId, iid)}/discussions?per_page=100`, undefined, true),
  addNote: (projectId: number, iid: number, body: string) =>
    rest<GlNote>("POST", `${mrPath(projectId, iid)}/notes`, { body }),
  reply: (projectId: number, iid: number, discussion: string, body: string) =>
    rest<GlNote>("POST", `${mrPath(projectId, iid)}/discussions/${discussion}/notes`, { body }),
  /** A new diff thread on `position` (GitLab's text position: new_line for added/context, old_line for removed). */
  addDiffDiscussion: (projectId: number, iid: number, body: string, position: GlNotePosition) =>
    rest<GlDiscussion>("POST", `${mrPath(projectId, iid)}/discussions`, { body, position }),
  resolve: (projectId: number, iid: number, discussion: string, resolved: boolean) =>
    rest<GlDiscussion>("PUT", `${mrPath(projectId, iid)}/discussions/${discussion}${query({ resolved })}`),
  approve: (projectId: number, iid: number) => rest<unknown>("POST", `${mrPath(projectId, iid)}/approve`, {}),
  unapprove: (projectId: number, iid: number) => rest<unknown>("POST", `${mrPath(projectId, iid)}/unapprove`, {}),
  merge: (
    projectId: number,
    iid: number,
    opts: {
      squash: boolean;
      removeSourceBranch: boolean;
      sha: string | null;
      mergeCommitMessage?: string;
      squashCommitMessage?: string;
    },
  ) =>
    rest<GlMergeRequest>("PUT", `${mrPath(projectId, iid)}/merge`, {
      squash: opts.squash,
      should_remove_source_branch: opts.removeSourceBranch,
      ...(opts.sha ? { sha: opts.sha } : {}),
      ...(opts.mergeCommitMessage?.trim() ? { merge_commit_message: opts.mergeCommitMessage.trim() } : {}),
      ...(opts.squash && opts.squashCommitMessage?.trim()
        ? { squash_commit_message: opts.squashCommitMessage.trim() }
        : {}),
    }),
  update: (projectId: number, iid: number, fields: Record<string, unknown>) =>
    rest<GlMergeRequest>("PUT", mrPath(projectId, iid), fields),
  rebase: (projectId: number, iid: number) => rest<unknown>("PUT", `${mrPath(projectId, iid)}/rebase`, {}),
  /** Open merge requests whose source is `branch` (the current branch's, for review mode). */
  openForSourceBranch: (projectId: number, branch: string) =>
    rest<GlMergeRequest[]>(
      "GET",
      `projects/${projectId}/merge_requests${query({ state: "opened", source_branch: branch, per_page: 5 })}`,
    ),
  branches: (projectId: number, search: string) =>
    rest<GlBranch[]>("GET", `projects/${projectId}/repository/branches${query({ search, per_page: 100 })}`),
  /** The branch, or null when the remote doesn't have it. */
  async branch(projectId: number, name: string): Promise<GlBranch | null> {
    try {
      return await rest<GlBranch>("GET", `projects/${projectId}/repository/branches/${encodeURIComponent(name)}`);
    } catch (e) {
      if (/404|not found/i.test(errorMessage(e))) return null;
      throw e;
    }
  },
  compare: (projectId: number, from: string, to: string) =>
    rest<GlCompare>("GET", `projects/${projectId}/repository/compare${query({ from, to, straight: false })}`),
  /** Everyone with access to the project, inherited members included. */
  members: (projectId: number) => rest<GlUser[]>("GET", `projects/${projectId}/members/all?per_page=100`),
  labels: (projectId: number) => rest<GlLabel[]>("GET", `projects/${projectId}/labels?per_page=100`, undefined, true),
  /** The projects the user is a member of, most recently active first. */
  memberProjects: () =>
    rest<GlProjectSummary[]>(
      "GET",
      `projects${query({ membership: true, simple: true, archived: false, order_by: "last_activity_at", per_page: 100 })}`,
    ),
  /** A file's text at `ref`; empty when it doesn't exist there. */
  async rawFile(projectId: number, path: string, ref: string): Promise<string> {
    try {
      return await restText(`projects/${projectId}/repository/files/${encodeURIComponent(path)}/raw${query({ ref })}`);
    } catch (e) {
      if (/404|not found/i.test(errorMessage(e))) return "";
      throw e;
    }
  },
  /** The signed-in user. */
  me: () => rest<GlUser>("GET", "user"),
  reviewers: (projectId: number, iid: number) => rest<GlReviewer[]>("GET", `${mrPath(projectId, iid)}/reviewers`),
  setReviewers: (projectId: number, iid: number, ids: number[]) =>
    rest<GlMergeRequest>("PUT", mrPath(projectId, iid), { reviewer_ids: ids.length ? ids : [0] }),
  /** Asks a reviewer to review again (GraphQL `mergeRequestReviewerRereview`). */
  rereview: (projectPath: string, iid: number, userId: number) =>
    rest<unknown>("POST", "graphql", {
      query:
        "mutation($p:ID!,$i:String!,$u:UserID!){mergeRequestReviewerRereview(input:{projectPath:$p,iid:$i,userId:$u}){errors}}",
      variables: { p: projectPath, i: String(iid), u: `gid://gitlab/User/${userId}` },
    }),
  pipelineJobs: (projectId: number, pipelineId: number) =>
    rest<GlJob[]>("GET", `projects/${projectId}/pipelines/${pipelineId}/jobs?per_page=100`, undefined, true),
  /** A commit's changes (the details tab with one commit chosen). */
  commitDiff: (projectId: number, sha: string) =>
    rest<GlDiffFile[]>("GET", `projects/${projectId}/repository/commits/${sha}/diff?per_page=100`, undefined, true),
  draftNotes: (projectId: number, iid: number) =>
    rest<GlDraftNote[]>("GET", `${mrPath(projectId, iid)}/draft_notes?per_page=100`, undefined, true),
  addDraftNote: (
    projectId: number,
    iid: number,
    note: string,
    extra: { in_reply_to_discussion_id?: string; position?: GlNotePosition } = {},
  ) => rest<GlDraftNote>("POST", `${mrPath(projectId, iid)}/draft_notes`, { note, ...extra }),
  publishDraftNotes: (projectId: number, iid: number) =>
    rest<unknown>("POST", `${mrPath(projectId, iid)}/draft_notes/bulk_publish`, {}),
  createMergeRequest: (projectId: number, mr: NewMergeRequest) =>
    rest<GlMergeRequest>("POST", `projects/${projectId}/merge_requests`, mr),
};

/** Toggles GitLab's draft prefix (`Draft: `) on a title. */
export function draftTitle(title: string, draft: boolean): string {
  const bare = title.replace(/^\s*(\[draft\]|\(draft\)|draft:|draft\s*-|wip:|\[wip\])\s*/i, "");
  return draft ? `Draft: ${bare}` : bare;
}

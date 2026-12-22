/**
 * The New Merge Request tab's state (like IntelliJ's GitLab "Create Merge Request" view):
 * source (the current branch by default) → target (the project's default branch), the
 * commits and files between them, title (the only commit's subject, else the branch name as
 * GitLab words it), description, reviewers, assignees, labels and the merge options.
 * Creating pushes the source branch first when GitLab doesn't have it or the local branch is
 * ahead, then creates the merge request and opens its tab.
 */
import { create } from "zustand";
import { runRemote, lastRemoteFailure } from "@/features/vcs/ops";
import { useVcs } from "@/features/vcs/store";
import { tx } from "@/platform/i18n";
import { call, commands } from "@/platform/ipc";
import { notifications } from "@/workbench/contributions";
import {
  api,
  draftTitle,
  errorMessage,
  type GlCommit,
  type GlDiffFile,
  type GlLabel,
  type GlMergeRequest,
  type GlUser,
} from "./api";
import { closeTab, openTab, refOf, reloadList, requireProject, useGlConnection } from "./store";

export type CreateStatus = { kind: "idle" } | { kind: "pushing" | "creating" } | { kind: "error"; message: string };

export interface CreateState {
  source: string;
  target: string;
  title: string;
  /** The user typed a title: changing the branches no longer replaces it. */
  titleEdited: boolean;
  description: string;
  draft: boolean;
  removeSource: boolean;
  squash: boolean;
  reviewers: GlUser[];
  assignees: GlUser[];
  labels: string[];
  /** Branches on GitLab (the first 100), for the target. */
  remoteBranches: string[];
  /** Local branches, for the source. */
  localBranches: string[];
  members: GlUser[];
  allLabels: GlLabel[];
  /** Between target and source on GitLab; empty while the source isn't there. */
  commits: GlCommit[];
  files: GlDiffFile[];
  /** GitLab has the source branch; null while checking. */
  sourceOnRemote: boolean | null;
  /** An open merge request from the source branch already. */
  existing: GlMergeRequest | null;
  status: CreateStatus;
}

const initial = (): CreateState => ({
  source: "",
  target: "",
  title: "",
  titleEdited: false,
  description: "",
  draft: false,
  removeSource: true,
  squash: false,
  reviewers: [],
  assignees: [],
  labels: [],
  remoteBranches: [],
  localBranches: [],
  members: [],
  allLabels: [],
  commits: [],
  files: [],
  sourceOnRemote: null,
  existing: null,
  status: { kind: "idle" },
});

export const useCreateMr = create<CreateState>(initial);

/** GitLab's default title for a branch: `feature/fix-login_page` → `Feature/fix login page`. */
export function titleFromBranch(branch: string): string {
  const words = branch.replace(/[-_]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : "";
}

export function defaultTitle(source: string, commits: readonly GlCommit[]): string {
  return commits.length === 1 ? commits[0]!.title : titleFromBranch(source);
}

/** A person who can review: not blocked, not a project / group access token's bot. */
export function isPerson(m: GlUser & { state?: string; bot?: boolean }): boolean {
  return m.state !== "blocked" && !m.bot && !/^(project|group)_\d+_bot/.test(m.username);
}

let generation = 0;

/** Fills the form for the current branch (keeps what the user entered when the tab was open already). */
export async function initCreate(): Promise<void> {
  const project = useGlConnection.getState().project;
  if (!project) return;
  const current = useVcs.getState().branch?.head ?? "";
  const s = useCreateMr.getState();
  if (!s.source) {
    const squash = project.squashOption === "always" || project.squashOption === "default_on";
    useCreateMr.setState({ source: current, target: project.defaultBranch ?? "", squash });
  }
  // What lies between the branches doesn't wait for the pickers' lists.
  const direction = refreshDirection();
  const [branches, members, labels, local] = await Promise.all([
    api.branches(project.id, "").catch(() => []),
    api.members(project.id).catch(() => []),
    api.labels(project.id).catch(() => []),
    call(commands.vcsBranches(null)).catch(() => []),
  ]);
  useCreateMr.setState({
    remoteBranches: (branches ?? []).map((b) => b.name),
    localBranches: local.filter((b) => !b.remote).map((b) => b.name),
    members: (members ?? []).filter(isPerson),
    allLabels: labels ?? [],
  });
  await direction;
}

/** Re-reads what lies between target and source (after either changed). */
export async function refreshDirection(): Promise<void> {
  const project = useGlConnection.getState().project;
  const { source, target } = useCreateMr.getState();
  if (!project || !source) return;
  const gen = ++generation;
  useCreateMr.setState({ sourceOnRemote: null, commits: [], files: [], existing: null });
  try {
    const [branch, existing] = await Promise.all([
      api.branch(project.id, source),
      api.openForSourceBranch(project.id, source).catch(() => [] as GlMergeRequest[]),
    ]);
    if (gen !== generation) return;
    const onRemote = branch !== null;
    let commits: GlCommit[] = [];
    let files: GlDiffFile[] = [];
    if (onRemote && target && target !== source) {
      const cmp = await api.compare(project.id, target, source).catch(() => null);
      if (gen !== generation) return;
      commits = cmp?.commits ?? [];
      files = cmp?.diffs ?? [];
    }
    useCreateMr.setState((s) => ({
      sourceOnRemote: onRemote,
      // GitLab allows one open merge request per source and target.
      existing: existing?.find((m) => m.target_branch === target) ?? null,
      commits,
      files,
      title: s.titleEdited ? s.title : defaultTitle(source, commits),
    }));
  } catch (e) {
    if (gen === generation)
      useCreateMr.setState({ sourceOnRemote: false, status: { kind: "error", message: errorMessage(e) } });
  }
}

export function setDirection(patch: { source?: string; target?: string }) {
  useCreateMr.setState(patch);
  void refreshDirection();
}

export function updateForm(
  patch: Partial<Pick<CreateState, "title" | "description" | "draft" | "removeSource" | "squash">>,
) {
  useCreateMr.setState((s) => ({ ...patch, titleEdited: s.titleEdited || patch.title !== undefined }));
}

export function toggleUser(field: "reviewers" | "assignees", user: GlUser) {
  useCreateMr.setState((s) => {
    const list = s[field];
    return { [field]: list.some((u) => u.id === user.id) ? list.filter((u) => u.id !== user.id) : [...list, user] };
  });
}

export function toggleLabel(name: string) {
  useCreateMr.setState((s) => ({
    labels: s.labels.includes(name) ? s.labels.filter((l) => l !== name) : [...s.labels, name],
  }));
}

export function resetCreate() {
  generation++;
  useCreateMr.setState(initial());
}

/** Whether the source has to be pushed before GitLab can open a merge request from it. */
export function needsPush(sourceOnRemote: boolean | null, source: string): boolean {
  if (!sourceOnRemote) return true;
  const local = useVcs.getState().branches.find((b) => !b.remote && b.name === source);
  return !!local && (!local.upstream || local.ahead > 0);
}

/** The project's remote (its URL ends with the GitLab project path), else `origin`. */
async function projectRemote(pathWithNamespace: string): Promise<string> {
  const remotes = await call(commands.vcsRemotes(null)).catch(() => []);
  const want = pathWithNamespace.toLowerCase();
  const hit = remotes.find((r) => {
    const url = r.url
      .replace(/\/+$/, "")
      .replace(/\.git$/, "")
      .toLowerCase();
    return url.endsWith(`/${want}`) || url.endsWith(`:${want}`);
  });
  return hit?.name ?? remotes.find((r) => r.name === "origin")?.name ?? remotes[0]?.name ?? "origin";
}

export function canCreate(s: CreateState): boolean {
  return (
    !!s.source &&
    !!s.target &&
    s.source !== s.target &&
    !!s.title.trim() &&
    s.sourceOnRemote !== null &&
    s.existing === null &&
    (s.status.kind === "idle" || s.status.kind === "error")
  );
}

/** "Create Merge Request": push when needed, create, open it. */
export async function createFromForm(): Promise<void> {
  const s = useCreateMr.getState();
  if (!canCreate(s)) return;
  const project = requireProject();
  try {
    if (needsPush(s.sourceOnRemote, s.source)) {
      useCreateMr.setState({ status: { kind: "pushing" } });
      const remote = await projectRemote(project.pathWithNamespace);
      const pushed = await runRemote(
        { op: "pushBranch", branch: s.source, revision: null, force_with_lease: false, target: s.source, remote },
        `${s.source} → ${remote}/${s.source}`,
      );
      if (!pushed) {
        const error = lastRemoteFailure();
        useCreateMr.setState({
          status: error ? { kind: "error", message: tx`Push failed: ${error}` } : { kind: "idle" },
        });
        return;
      }
    }
    useCreateMr.setState({ status: { kind: "creating" } });
    const mr = await api.createMergeRequest(project.id, {
      source_branch: s.source,
      target_branch: s.target,
      title: draftTitle(s.title.trim(), s.draft),
      description: s.description,
      assignee_ids: s.assignees.map((u) => u.id),
      reviewer_ids: s.reviewers.map((u) => u.id),
      labels: s.labels.join(","),
      remove_source_branch: s.removeSource,
      squash: s.squash,
    });
    notifications().notify({
      group: "vcs",
      level: "info",
      title: tx`Created merge request !${mr.iid}`,
      key: "gitlab-created",
    });
    resetCreate();
    closeTab("create");
    openTab(refOf(mr));
    void reloadList();
  } catch (e) {
    useCreateMr.setState({ status: { kind: "error", message: errorMessage(e) } });
  }
}

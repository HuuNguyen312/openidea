/**
 * State of the Merge Requests tool window: the glab connection, the projects the list shows
 * (the repository's own by default; any of the user's projects, or all of them), the list and
 * its filters, the open `!N` tabs, each merge request's loaded data, and the one running local
 * operation (checkout, fetch for a diff), cancellable from the banner.
 *
 * A merge request is identified by its project and iid (`MrRef`): iids repeat across projects.
 * Only the repository's own project has a local clone, so checkout and the git-based diff are
 * its; other projects' diffs are read from GitLab.
 */
import { Channel } from "@tauri-apps/api/core";
import { create } from "zustand";
import { withChain, type DiffData } from "@/features/vcs/diffInput";
import { executeAction } from "@/platform/actions";
import { setContext } from "@/platform/context";
import { tx } from "@/platform/i18n";
import { useProject } from "@/platform/project";
import type { GlProject, MrDiffRevisions, RequestId } from "@/platform/ipc";
import { call, commands, isCancelled, nextRequestId } from "@/platform/ipc";
import { notifications } from "@/workbench/contributions";
import {
  api,
  draftTitle,
  errorMessage,
  type GlApprovals,
  type GlCommit,
  type GlDiffFile,
  type GlDiscussion,
  type GlJob,
  type GlMergeRequest,
  type GlReviewer,
  type GlUser,
  type GlProjectSummary,
  type MrListParams,
} from "./api";

/** A merge request: its project's id and its iid there. */
export interface MrRef {
  project: number;
  iid: number;
}

export const mrKey = (r: MrRef) => `${r.project}!${r.iid}`;

export function parseMrKey(key: string): MrRef | null {
  const m = /^(\d+)!(\d+)$/.exec(key);
  return m ? { project: Number(m[1]), iid: Number(m[2]) } : null;
}

export const sameMr = (a: MrRef | null | undefined, b: MrRef | null | undefined) =>
  !!a && !!b && a.project === b.project && a.iid === b.iid;

export const refOf = (mr: Pick<GlMergeRequest, "project_id" | "iid">): MrRef => ({
  project: mr.project_id,
  iid: mr.iid,
});

/** `arg` as a merge request: a ref, or an iid of the repository's project. */
export function asRef(arg: unknown): MrRef | null {
  if (typeof arg === "number") {
    const p = useGlConnection.getState().project;
    return p ? { project: p.id, iid: arg } : null;
  }
  if (arg && typeof arg === "object") {
    const r = arg as Partial<MrRef>;
    if (typeof r.project === "number" && typeof r.iid === "number") return { project: r.project, iid: r.iid };
  }
  return null;
}

/** The merge request is the repository's own project's (it has a local clone). */
export const isLocalProject = (r: MrRef) => useGlConnection.getState().project?.id === r.project;

// Connection

export type ConnectionStatus = "idle" | "checking" | "ready" | "notInstalled" | "notLoggedIn" | "notGitLab" | "error";

interface ConnectionState {
  status: ConnectionStatus;
  message: string;
  project: GlProject | null;
  username: string | null;
}

export const useGlConnection = create<ConnectionState>(() => ({
  status: "idle",
  message: "",
  project: null,
  username: null,
}));

let checking: Promise<void> | null = null;

/** Asks glab which GitLab project the repository maps to (once at a time). */
const connectionKey = () => `openidea.gitlab.connection:${useProject.getState().project?.root ?? ""}`;

/** The repository's project as glab reported it last time: shown at once while glab is asked again. */
function cachedConnection(): { project: GlProject; username: string } | null {
  try {
    const c = JSON.parse(localStorage.getItem(connectionKey()) ?? "null") as {
      project: GlProject;
      username: string;
    } | null;
    return c && typeof c.project?.id === "number" && typeof c.username === "string" ? c : null;
  } catch {
    return null;
  }
}

function connect(project: GlProject, username: string | null) {
  const same = useGlConnection.getState().project?.id === project.id;
  useGlConnection.setState({ status: "ready", message: "", project, username });
  if (same) return;
  restoreProjectSelection(project);
  restoreFilters(username);
}

export function refreshConnection(): Promise<void> {
  return (checking ??= (async () => {
    const cached = useGlConnection.getState().status === "idle" ? cachedConnection() : null;
    if (cached) connect(cached.project, cached.username);
    else useGlConnection.setState({ status: "checking" });
    try {
      const a = await call(commands.glabAvailability(null));
      switch (a.kind) {
        case "ready":
          connect(a.project, a.username);
          try {
            localStorage.setItem(connectionKey(), JSON.stringify({ project: a.project, username: a.username }));
          } catch {
            // Asked again next time.
          }
          break;
        case "notInstalled":
          useGlConnection.setState({ status: "notInstalled", message: "", project: null });
          break;
        default:
          useGlConnection.setState({ status: a.kind, message: a.message, project: null });
      }
    } catch (e) {
      useGlConnection.setState({ status: "error", message: errorMessage(e), project: null });
    } finally {
      checking = null;
      setContext("gitlabConnected", useGlConnection.getState().status === "ready");
    }
  })());
}

export function requireProject(): GlProject {
  const p = useGlConnection.getState().project;
  if (!p) throw new Error(tx("Not connected to GitLab"));
  return p;
}

/** Another project or Git turned off: forget everything. */
export function resetAll() {
  useGlConnection.setState({ status: "idle", message: "", project: null, username: null });
  useMrProjects.setState({ available: [], selected: [], all: false, loading: false });
  useMrList.setState(initialList());
  useMrTabs.setState({ tabs: [], active: "list", selection: null });
  useMrDetails.setState({ entries: {} });
  useCommitFiles.setState({ files: {} });
  me = null;
  diffCache.clear();
  setContext("gitlabConnected", false);
}

// Projects shown in the list

interface ProjectsState {
  /** The user's projects (the repository's own first). */
  available: GlProjectSummary[];
  /** Ids of the projects shown, when not all. */
  selected: number[];
  /** Every project in `available`. */
  all: boolean;
  loading: boolean;
}

export const useMrProjects = create<ProjectsState>(() => ({ available: [], selected: [], all: false, loading: false }));

const selectionKey = (project: GlProject) => `openidea.gitlab.listProjects:${project.pathWithNamespace}`;

function restoreProjectSelection(project: GlProject) {
  let saved: { all?: boolean; selected?: number[] } | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(selectionKey(project)) ?? "null");
  } catch {
    saved = null;
  }
  const selected = saved?.selected?.filter((n) => Number.isInteger(n)) ?? [];
  useMrProjects.setState({
    all: saved?.all ?? false,
    selected: selected.length ? selected : [project.id],
    available: [ownSummary(project)],
  });
}

function saveProjectSelection() {
  const project = useGlConnection.getState().project;
  if (!project) return;
  const { all, selected } = useMrProjects.getState();
  try {
    localStorage.setItem(selectionKey(project), JSON.stringify({ all, selected }));
  } catch {
    // A per-viewer convenience: the default (this project) applies next time.
  }
}

const ownSummary = (p: GlProject): GlProjectSummary => ({
  id: p.id,
  name: p.pathWithNamespace.slice(p.pathWithNamespace.lastIndexOf("/") + 1),
  path_with_namespace: p.pathWithNamespace,
  web_url: p.webUrl,
});

/** Loads the user's projects for the picker (once per connection). */
export async function loadAvailableProjects(): Promise<void> {
  const own = useGlConnection.getState().project;
  if (!own || useMrProjects.getState().loading) return;
  useMrProjects.setState({ loading: true });
  const projects = (await api.memberProjects().catch(() => [])) ?? [];
  if (useGlConnection.getState().project?.id !== own.id) return;
  useMrProjects.setState({
    available: [ownSummary(own), ...projects.filter((p) => p.id !== own.id)],
    loading: false,
  });
}

/** The ids the list loads from. */
export function shownProjectIds(s: ProjectsState = useMrProjects.getState()): number[] {
  const own = useGlConnection.getState().project?.id;
  const ids = s.all ? s.available.map((p) => p.id) : s.selected;
  return ids.length ? ids : own !== undefined ? [own] : [];
}

/** Changes which projects the list shows; an empty choice falls back to the repository's own. */
export function setShownProjects(patch: { all?: boolean; selected?: number[] }) {
  useMrProjects.setState(patch);
  saveProjectSelection();
  void reloadList();
}

export function toggleShownProject(id: number) {
  const s = useMrProjects.getState();
  const current = s.all ? s.available.map((p) => p.id) : s.selected;
  const selected = current.includes(id) ? current.filter((p) => p !== id) : [...current, id];
  const own = useGlConnection.getState().project?.id;
  setShownProjects({ all: false, selected: selected.length ? selected : own !== undefined ? [own] : [] });
}

export function projectName(id: number): string {
  const p = useMrProjects.getState().available.find((x) => x.id === id);
  return p?.path_with_namespace ?? String(id);
}

// List

export type StateFilter = MrListParams["state"];

/** A participant filter's user (`MergeRequestsMemberFilterValue`). */
export interface MemberFilter {
  username: string;
  name: string;
}

/** The list's search (`GitLabMergeRequestsFiltersValue`): the text and the State, Author, Assignee, Reviewer and Label filters. */
export interface ListFilters {
  search: string;
  state: StateFilter;
  author: MemberFilter | null;
  assignee: MemberFilter | null;
  reviewer: MemberFilter | null;
  label: string | null;
}

export const EMPTY_FILTERS: ListFilters = {
  search: "",
  state: null,
  author: null,
  assignee: null,
  reviewer: null,
  label: null,
};

export const filterCount = (f: ListFilters) =>
  [f.state, f.author, f.assignee, f.reviewer, f.label].filter((v) => v !== null).length;

export type QuickFilterId = "open" | "includeMyChanges" | "needMyReview" | "assignedToMe" | "closed";

/** `GitLabMergeRequestsQuickFilter`, in the popup's order. */
export function quickFilters(me: MemberFilter): { id: QuickFilterId; title: string; filter: ListFilters }[] {
  const open = { ...EMPTY_FILTERS, state: "opened" as const };
  return [
    { id: "open", title: "Open", filter: open },
    { id: "includeMyChanges", title: "Includes my changes", filter: { ...open, author: me } },
    { id: "needMyReview", title: "Needs my review", filter: { ...open, reviewer: me } },
    { id: "assignedToMe", title: "Assigned to me", filter: { ...open, assignee: me } },
    { id: "closed", title: "Closed", filter: { ...EMPTY_FILTERS, state: "closed" } },
  ];
}

const sameMember = (a: MemberFilter | null, b: MemberFilter | null) => a?.username === b?.username;

/** The search equals the quick filter's (the popup checks it). */
export const sameFilters = (a: ListFilters, b: ListFilters) =>
  a.search === b.search &&
  a.state === b.state &&
  a.label === b.label &&
  sameMember(a.author, b.author) &&
  sameMember(a.assignee, b.assignee) &&
  sameMember(a.reviewer, b.reviewer);

const filtersKey = () => `openidea.gitlab.listFilters:${useGlConnection.getState().project?.pathWithNamespace ?? ""}`;

/** The last search, else WebStorm's default quick filter (`defaultQuickFilter`: Assigned to me). */
function restoreFilters(username: string | null) {
  let saved: ListFilters | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(filtersKey()) ?? "null") as ListFilters | null;
  } catch {
    saved = null;
  }
  const me = username ? { username, name: username } : null;
  const filters = saved
    ? { ...EMPTY_FILTERS, ...saved, label: saved.label || null, search: saved.search ?? "" }
    : me
      ? quickFilters(me)[3]!.filter
      : EMPTY_FILTERS;
  useMrList.setState({ filters, loaded: false });
  // Show the user's name instead of the username once it is known.
  if (username)
    void currentUser()
      .then((u) => {
        const name = (m: MemberFilter | null) =>
          m?.username === u.username ? { username: u.username, name: u.name } : m;
        useMrList.setState((s) => ({
          filters: {
            ...s.filters,
            author: name(s.filters.author),
            assignee: name(s.filters.assignee),
            reviewer: name(s.filters.reviewer),
          },
        }));
      })
      .catch(() => undefined);
}

interface ListState {
  filters: ListFilters;
  items: GlMergeRequest[];
  /** The last page read of each project, and whether it has more. */
  cursors: Record<number, { page: number; more: boolean }>;
  hasMore: boolean;
  loading: boolean;
  loaded: boolean;
  error: string | null;
}

const PER_PAGE = 50;
/** Projects asked at once (each request runs glab). */
const CONCURRENCY = 10;

const initialList = (): ListState => ({
  filters: { ...EMPTY_FILTERS, state: "opened" },
  items: [],
  cursors: {},
  hasMore: false,
  loading: false,
  loaded: false,
  error: null,
});

export const useMrList = create<ListState>(initialList);

let listGeneration = 0;

function listParams(f: ListFilters, page: number): MrListParams {
  return {
    state: f.state,
    author: f.author?.username ?? null,
    assignee: f.assignee?.username ?? null,
    reviewer: f.reviewer?.username ?? null,
    label: f.label,
    search: f.search,
    page,
    perPage: PER_PAGE,
  };
}

/** Runs `tasks` with at most `limit` at a time. */
async function inBatches<T>(
  tasks: Array<() => Promise<T>>,
  limit: number,
  alive: () => boolean = () => true,
): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    // A newer load stops this one from starting more requests.
    while (next < tasks.length && alive()) {
      const i = next++;
      // oxlint-disable-next-line no-await-in-loop -- a bounded pool: each worker runs its tasks one by one
      out[i] = await tasks[i]!();
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, tasks.length) }, worker));
  return out;
}

/** Newest first; merge requests of several projects interleave by update time. */
export function mergeItems(existing: readonly GlMergeRequest[], incoming: readonly GlMergeRequest[]): GlMergeRequest[] {
  const seen = new Set(existing.map((m) => mrKey(refOf(m))));
  const merged = [...existing, ...incoming.filter((m) => !seen.has(mrKey(refOf(m))))];
  return merged.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

async function loadPages(reset: boolean) {
  const ids = shownProjectIds();
  if (!ids.length) return;
  const generation = ++listGeneration;
  const before = reset ? {} : useMrList.getState().cursors;
  const due = ids.filter((id) => reset || (before[id]?.more ?? true));
  useMrList.setState(reset ? { loading: true, error: null, items: [], cursors: {} } : { loading: true, error: null });
  const filters = useMrList.getState().filters;
  const results = await inBatches(
    due.map((id) => async () => {
      const page = (before[id]?.page ?? 0) + 1;
      try {
        return { id, page, items: await api.listMergeRequests(id, listParams(filters, page)), error: null };
      } catch (e) {
        return { id, page, items: [] as GlMergeRequest[], error: errorMessage(e) };
      }
    }),
    CONCURRENCY,
    () => generation === listGeneration,
  );
  if (generation !== listGeneration) return;
  const cursors = { ...before };
  for (const r of results) cursors[r.id] = { page: r.page, more: !r.error && (r.items?.length ?? 0) === PER_PAGE };
  const incoming = results.flatMap((r) => r.items ?? []);
  const failed = results.filter((r) => r.error);
  useMrList.setState((s) => ({
    items: mergeItems(reset ? [] : s.items, incoming),
    cursors,
    hasMore: Object.values(cursors).some((c) => c.more),
    loading: false,
    loaded: true,
    // Every project failed: show why; some did: the others' merge requests still show.
    error: failed.length && failed.length === results.length ? failed[0]!.error : null,
  }));
}

export const reloadList = () => loadPages(true);

export function loadMore() {
  const s = useMrList.getState();
  if (s.loading || !s.hasMore || s.error) return;
  void loadPages(false);
}

export function setFilters(patch: Partial<ListFilters>) {
  useMrList.setState((s) => ({ filters: { ...s.filters, ...patch } }));
  try {
    localStorage.setItem(filtersKey(), JSON.stringify(useMrList.getState().filters));
  } catch {
    // Kept for this session only.
  }
  void reloadList();
}

// Tabs

/** The list, the New Merge Request tab, or a merge request's tab (`mrKey`). */
export type MrTabId = "list" | "create" | string;

interface TabsState {
  tabs: string[];
  active: MrTabId;
  /** The list's selected merge request. */
  selection: MrRef | null;
}

export const useMrTabs = create<TabsState>(() => ({ tabs: [], active: "list", selection: null }));

export function openTab(ref: MrRef) {
  const key = mrKey(ref);
  useMrTabs.setState((s) => ({ tabs: s.tabs.includes(key) ? s.tabs : [...s.tabs, key], active: key }));
  void loadDetails(ref);
}

/** Shows the New Merge Request tab (opening it after the others). */
export function openCreateTab() {
  useMrTabs.setState((s) => ({ tabs: s.tabs.includes("create") ? s.tabs : [...s.tabs, "create"], active: "create" }));
}

export function selectTab(id: MrTabId) {
  useMrTabs.setState({ active: id });
}

export function closeTab(id: MrTabId) {
  if (id === "list") return;
  useMrTabs.setState((s) => {
    const tabs = s.tabs.filter((t) => t !== id);
    const i = s.tabs.indexOf(id);
    const active = s.active === id ? (tabs[Math.min(i, tabs.length - 1)] ?? "list") : s.active;
    return { tabs, active };
  });
}

export function setSelection(ref: MrRef | null) {
  useMrTabs.setState({ selection: ref });
}

/** The merge request actions apply to: the open tab's, else the list selection. */
export function contextMergeRequest(): MrRef | null {
  const s = useMrTabs.getState();
  return parseMrKey(s.active) ?? s.selection;
}

// Details

export interface MrEntry {
  mr: GlMergeRequest | null;
  approvals: GlApprovals | null;
  files: GlDiffFile[];
  commits: GlCommit[];
  discussions: GlDiscussion[];
  /** The reviewers with their review states; null until loaded. */
  reviewers: GlReviewer[] | null;
  /** The head pipeline's jobs (the CI status line). */
  jobs: GlJob[];
  /** The user's pending review comments. */
  draftNotes: number;
  loading: boolean;
  error: string | null;
}

export const useMrDetails = create<{ entries: Record<string, MrEntry> }>(() => ({ entries: {} }));

const emptyEntry = (): MrEntry => ({
  mr: null,
  approvals: null,
  files: [],
  commits: [],
  discussions: [],
  reviewers: null,
  jobs: [],
  draftNotes: 0,
  loading: false,
  error: null,
});

export const entryOf = (ref: MrRef | null) => (ref ? useMrDetails.getState().entries[mrKey(ref)] : undefined);

function patchEntry(ref: MrRef, patch: Partial<MrEntry>) {
  const key = mrKey(ref);
  useMrDetails.setState((s) => ({
    entries: { ...s.entries, [key]: { ...(s.entries[key] ?? emptyEntry()), ...patch } },
  }));
}

export const cachedMergeRequest = (ref: MrRef) => entryOf(ref)?.mr ?? null;

/** Loads (or reloads) everything the details tab shows. */
export async function loadDetails(ref: MrRef): Promise<void> {
  const { project, iid } = ref;
  patchEntry(ref, { loading: true, error: null });
  try {
    const [mr, approvals, files, commits, discussions, reviewers, drafts] = await Promise.all([
      api.mergeRequest(project, iid),
      api.approvals(project, iid).catch(() => null),
      api.diffs(project, iid).catch(() => [] as GlDiffFile[]),
      api.commits(project, iid).catch(() => [] as GlCommit[]),
      api.discussions(project, iid).catch(() => [] as GlDiscussion[]),
      api.reviewers(project, iid).catch(() => null),
      api.draftNotes(project, iid).catch(() => []),
    ]);
    const pipeline = mr.head_pipeline;
    const jobs = pipeline ? await api.pipelineJobs(mr.project_id, pipeline.id).catch(() => [] as GlJob[]) : [];
    patchEntry(ref, {
      mr,
      approvals,
      files: files ?? [],
      // Oldest first, as the commit picker lists them.
      commits: [...(commits ?? [])].reverse(),
      discussions: discussions ?? [],
      reviewers,
      jobs: jobs ?? [],
      draftNotes: drafts?.length ?? 0,
      loading: false,
    });
    // Keep the list row in step with what was just read.
    useMrList.setState((s) => ({ items: s.items.map((i) => (sameMr(refOf(i), ref) ? { ...i, ...mr } : i)) }));
  } catch (e) {
    patchEntry(ref, { loading: false, error: errorMessage(e) });
  }
}

async function reloadDiscussions(ref: MrRef) {
  patchEntry(ref, { discussions: (await api.discussions(ref.project, ref.iid)) ?? [] });
}

/** Runs a GitLab write, reporting a failure; reloads the merge request after it either way. */
async function mutate(ref: MrRef, failure: string, run: () => Promise<unknown>): Promise<boolean> {
  try {
    await run();
    return true;
  } catch (e) {
    notifications().notify({ group: "vcs", level: "error", title: failure, body: errorMessage(e), key: "gitlab-op" });
    return false;
  } finally {
    void loadDetails(ref);
  }
}

export const approve = (r: MrRef) => mutate(r, tx`Couldn't approve !${r.iid}`, () => api.approve(r.project, r.iid));
export const unapprove = (r: MrRef) =>
  mutate(r, tx`Couldn't revoke approval of !${r.iid}`, () => api.unapprove(r.project, r.iid));
export const closeMergeRequest = (r: MrRef) =>
  mutate(r, tx`Couldn't close !${r.iid}`, () => api.update(r.project, r.iid, { state_event: "close" }));
export const reopenMergeRequest = (r: MrRef) =>
  mutate(r, tx`Couldn't reopen !${r.iid}`, () => api.update(r.project, r.iid, { state_event: "reopen" }));
export const rebaseMergeRequest = (r: MrRef) =>
  mutate(r, tx`Couldn't rebase !${r.iid}`, () => api.rebase(r.project, r.iid));

export function setDraft(r: MrRef, draft: boolean) {
  const mr = cachedMergeRequest(r);
  if (!mr) return Promise.resolve(false);
  return mutate(r, tx`Couldn't update !${r.iid}`, () =>
    api.update(r.project, r.iid, { title: draftTitle(mr.title, draft) }),
  );
}

export async function mergeMergeRequest(
  r: MrRef,
  squash: boolean,
  removeSourceBranch: boolean,
  messages: { mergeCommitMessage?: string; squashCommitMessage?: string } = {},
) {
  const mr = cachedMergeRequest(r);
  const ok = await mutate(r, tx`Couldn't merge !${r.iid}`, () =>
    api.merge(r.project, r.iid, { squash, removeSourceBranch, sha: mr?.sha ?? null, ...messages }),
  );
  const iid = r.iid;
  if (ok) notifications().notify({ group: "vcs", level: "info", title: tx`Merged !${iid}`, key: "gitlab-merged" });
  return ok;
}

export async function addComment(r: MrRef, body: string): Promise<boolean> {
  try {
    await api.addNote(r.project, r.iid, body);
    await reloadDiscussions(r);
    return true;
  } catch (e) {
    notifications().notify({
      group: "vcs",
      level: "error",
      title: tx("Couldn't add the comment"),
      body: errorMessage(e),
      key: "gitlab-op",
    });
    return false;
  }
}

export async function replyToDiscussion(r: MrRef, discussion: string, body: string): Promise<boolean> {
  try {
    await api.reply(r.project, r.iid, discussion, body);
    await reloadDiscussions(r);
    return true;
  } catch (e) {
    notifications().notify({
      group: "vcs",
      level: "error",
      title: tx("Couldn't reply"),
      body: errorMessage(e),
      key: "gitlab-op",
    });
    return false;
  }
}

export async function resolveDiscussion(r: MrRef, discussion: string, resolved: boolean): Promise<void> {
  try {
    await api.resolve(r.project, r.iid, discussion, resolved);
    await reloadDiscussions(r);
  } catch (e) {
    notifications().notify({
      group: "vcs",
      level: "error",
      title: resolved ? tx("Couldn't resolve the thread") : tx("Couldn't reopen the thread"),
      body: errorMessage(e),
      key: "gitlab-op",
    });
  }
}

// Review flow

let me: Promise<GlUser> | null = null;

/** The signed-in user (asked once). */
export function currentUser(): Promise<GlUser> {
  me ??= api.me().catch((e: unknown) => {
    me = null;
    throw e;
  });
  return me;
}

/** Sets the reviewers ("Request Review…", "Set Myself as Reviewer", "Remove … from reviewers"). */
export function setReviewers(r: MrRef, ids: number[]) {
  return mutate(r, tx`Couldn't update the reviewers of !${r.iid}`, () => api.setReviewers(r.project, r.iid, ids));
}

export async function setMyselfAsReviewer(r: MrRef) {
  const mr = cachedMergeRequest(r);
  if (!mr) return false;
  const user = await currentUser();
  return setReviewers(r, [...new Set([...mr.reviewers.map((u) => u.id), user.id])]);
}

/** "Re-request Review…": asks the reviewers who reviewed to review again. */
export function reRequestReview(r: MrRef, userIds: number[]) {
  const path =
    useMrProjects.getState().available.find((p) => p.id === r.project)?.path_with_namespace ??
    (isLocalProject(r) ? requireProject().pathWithNamespace : null);
  if (!path) return Promise.resolve(false);
  return mutate(r, tx`Couldn't re-request the review of !${r.iid}`, () =>
    Promise.all(userIds.map((id) => api.rereview(path, r.iid, id))),
  );
}

/** "Submit Review": the comment (when written) and the pending comments, published together. */
export async function submitReview(r: MrRef, body: string): Promise<boolean> {
  return mutate(r, tx`Couldn't submit the review of !${r.iid}`, async () => {
    if (body.trim()) await api.addNote(r.project, r.iid, body.trim());
    if (entryOf(r)?.draftNotes) await api.publishDraftNotes(r.project, r.iid);
  });
}

// Commits and viewed files

/** Each commit's files, by `project:sha`. */
export const useCommitFiles = create<{ files: Record<string, GlDiffFile[] | { error: string }> }>(() => ({
  files: {},
}));

export async function loadCommitFiles(r: MrRef, sha: string): Promise<void> {
  const key = `${r.project}:${sha}`;
  if (useCommitFiles.getState().files[key]) return;
  try {
    const files = (await api.commitDiff(r.project, sha)) ?? [];
    useCommitFiles.setState((s) => ({ files: { ...s.files, [key]: files } }));
  } catch (e) {
    useCommitFiles.setState((s) => ({ files: { ...s.files, [key]: { error: errorMessage(e) } } }));
  }
}

/** A file's change, as the viewed mark remembers it: a changed diff makes the file unviewed again. */
export function changeHash(f: GlDiffFile): string {
  const text = `${f.old_path}\u0000${f.new_path}\u0000${f.diff ?? ""}`;
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

const viewedKey = (r: MrRef) => `openidea.gitlab.viewed:${mrKey(r)}`;

/** Viewed files per merge request (path → change hash), kept on this machine as WebStorm does. */
export const useViewedFiles = create<{ viewed: Record<string, Record<string, string>> }>(() => ({ viewed: {} }));

const storedViewed = new Map<string, Record<string, string>>();

/** The viewed marks of `r`: changed in this session, else as stored (read once). */
export function viewedOf(r: MrRef): Record<string, string> {
  const key = mrKey(r);
  const hit = useViewedFiles.getState().viewed[key] ?? storedViewed.get(key);
  if (hit) return hit;
  let stored: Record<string, string> = {};
  try {
    stored = JSON.parse(localStorage.getItem(viewedKey(r)) ?? "{}") as Record<string, string>;
  } catch {
    stored = {};
  }
  storedViewed.set(key, stored);
  return stored;
}

/** `viewedOf`, re-rendering when the marks change. */
export function useViewed(r: MrRef): Record<string, string> {
  return useViewedFiles((s) => s.viewed[mrKey(r)]) ?? viewedOf(r);
}

export const isFileViewed = (viewed: Record<string, string> | undefined, f: GlDiffFile) =>
  viewed?.[f.new_path] === changeHash(f);

export function setFilesViewed(r: MrRef, files: readonly GlDiffFile[], viewed: boolean) {
  const next = { ...viewedOf(r) };
  for (const f of files) {
    if (viewed) next[f.new_path] = changeHash(f);
    else delete next[f.new_path];
  }
  useViewedFiles.setState((s) => ({ viewed: { ...s.viewed, [mrKey(r)]: next } }));
  try {
    localStorage.setItem(viewedKey(r), JSON.stringify(next));
  } catch {
    // Not kept: the marks last until the window closes.
  }
}

// Local operations

export const useGlBusy = create<{ busy: { title: string; line: string; request: RequestId } | null }>(() => ({
  busy: null,
}));

async function withBusy<T>(
  { title, failure }: { title: string; failure: string },
  run: (request: RequestId, out: Channel<string>) => Promise<T>,
): Promise<T | null> {
  if (useGlBusy.getState().busy) {
    notifications().notify({
      group: "vcs",
      level: "info",
      title: tx("Another GitLab operation is still running"),
      key: "gitlab-busy",
    });
    return null;
  }
  const request = nextRequestId();
  const out = new Channel<string>();
  out.onmessage = (line) => useGlBusy.setState((s) => (s.busy ? { busy: { ...s.busy, line } } : s));
  useGlBusy.setState({ busy: { title, line: "", request } });
  try {
    return await run(request, out);
  } catch (e) {
    if (!isCancelled(e))
      notifications().notify({ group: "vcs", level: "error", title: failure, body: errorMessage(e), key: "gitlab-op" });
    return null;
  } finally {
    useGlBusy.setState({ busy: null });
  }
}

export function cancelBusy() {
  const b = useGlBusy.getState().busy;
  if (b) void commands.cancelRequest(b.request);
}

/** "Checkout Branch": `glab mr checkout <iid>`, for the repository's own project. */
export async function checkoutMergeRequest(r: MrRef): Promise<boolean> {
  if (!isLocalProject(r)) return false;
  const iid = r.iid;
  const done = await withBusy(
    { title: tx`Checking out !${iid}…`, failure: tx`Couldn't check out !${iid}` },
    async (req, out) => {
      await call(commands.glabMrCheckout(null, req, iid, out));
      return true;
    },
  );
  if (done)
    notifications().notify({
      group: "vcs",
      level: "info",
      title: tx`Checked out merge request !${iid}`,
      key: "gitlab-checkout",
    });
  return done === true;
}

const diffCache = new Map<string, MrDiffRevisions>();

const preparing = new Map<string, Promise<MrDiffRevisions | null>>();

/**
 * Fetches the merge request's commits in the background (the details tab calls it), so its first diff
 * opens without the wait; a failure is left for the diff to report.
 */
export function prefetchDiff(r: MrRef): void {
  const mr = cachedMergeRequest(r);
  if (!mr || !isLocalProject(r) || useGlBusy.getState().busy) return;
  const head = mr.diff_refs?.head_sha ?? mr.sha;
  if (!head) return;
  const base = mr.diff_refs?.base_sha ?? "";
  const key = `${mr.iid}:${head}:${base}`;
  if (diffCache.has(key) || preparing.has(key)) return;
  const project = requireProject();
  const p = call(
    commands.glabMrPrepareDiff(
      null,
      nextRequestId(),
      mr.iid,
      head,
      base,
      mr.target_branch,
      project.pathWithNamespace,
      new Channel<string>(),
    ),
  )
    .then((revs) => {
      diffCache.set(key, revs);
      return revs;
    })
    .catch(() => null)
    .finally(() => preparing.delete(key));
  preparing.set(key, p);
}

async function prepareDiff(mr: GlMergeRequest): Promise<MrDiffRevisions | null> {
  const head = mr.diff_refs?.head_sha ?? mr.sha;
  if (!head) return null;
  const base = mr.diff_refs?.base_sha ?? "";
  const key = `${mr.iid}:${head}:${base}`;
  const hit = diffCache.get(key) ?? (await preparing.get(key));
  if (hit) return hit;
  const project = requireProject();
  const iid = mr.iid;
  const revs = await withBusy({ title: tx`Fetching !${iid}…`, failure: tx`Couldn't fetch !${iid}` }, (r, out) =>
    call(commands.glabMrPrepareDiff(null, r, iid, head, base, mr.target_branch, project.pathWithNamespace, out)),
  );
  if (revs) diffCache.set(key, revs);
  return revs;
}

/** The diff's context: the review contribution (`diffReview`) reads it; one commit's diff has no review. */
function context(mr: GlMergeRequest, file: GlDiffFile, commit?: GlCommit) {
  return {
    kind: "gitlab.mergeRequest",
    project: mr.project_id,
    iid: mr.iid,
    path: file.new_path,
    ...(commit ? { commit: commit.id } : {}),
  };
}

/** The diff tab title (`merge.request.diff.file.name`). */
const diffTitle = (iid: number) => tx`Diff for Merge Request !${iid}`;

function localDiffData(mr: GlMergeRequest, file: GlDiffFile, revs: MrDiffRevisions, commit?: GlCommit): DiffData {
  const root = revs.root;
  return {
    path: `${root}/${file.new_path}`,
    left: file.new_file
      ? { type: "text", text: "", label: tx("(does not exist)"), absent: true }
      : {
          type: "rev",
          rev: revs.base,
          path: `${root}/${file.old_path}`,
          label: `${mr.target_branch} (${revs.base.slice(0, 8)})`,
        },
    right: file.deleted_file
      ? { type: "text", text: "", label: tx("(deleted)"), absent: true }
      : { type: "rev", rev: revs.head, label: `!${mr.iid} ${mr.source_branch}` },
    title: diffTitle(mr.iid),
    context: context(mr, file, commit),
  };
}

/** Another project's file: both sides read from GitLab (no local clone to diff in). */
async function remoteDiffData(mr: GlMergeRequest, file: GlDiffFile, commit?: GlCommit): Promise<DiffData | null> {
  const refs = mr.diff_refs;
  if (!refs) return null;
  const base = commit ? (commit.parent_ids?.[0] ?? refs.base_sha) : refs.base_sha;
  const head = commit ? commit.id : refs.head_sha;
  const [before, after] = await Promise.all([
    file.new_file ? "" : api.rawFile(mr.project_id, file.old_path, base),
    file.deleted_file ? "" : api.rawFile(mr.project_id, file.new_path, head),
  ]);
  const ref = mr.references?.full ?? `!${mr.iid}`;
  return {
    path: `gitlab://${mr.project_id}/${mr.iid}/${file.new_path}`,
    left: file.new_file
      ? { type: "text", text: "", label: tx("(does not exist)"), absent: true }
      : { type: "text", text: before, label: commit ? base.slice(0, 8) : `${mr.target_branch} (${base.slice(0, 8)})` },
    right: file.deleted_file
      ? { type: "text", text: "", label: tx("(deleted)"), absent: true }
      : { type: "text", text: after, label: `${ref} ${mr.source_branch}` },
    title: diffTitle(mr.iid),
    context: context(mr, file, commit),
  };
}

/**
 * Opens `path` of a merge request in the diff viewer. The repository's own merge requests
 * diff in the local clone, their other files in the chain (F7); other projects' files are
 * read from GitLab one at a time.
 */
export async function openFileDiff(
  r: MrRef,
  path: string,
  opts: {
    line?: number;
    side?: "left" | "right";
    /** One commit's change instead of the whole merge request's. */
    commit?: GlCommit;
    /** The files in the changes tree's order (the F7 chain). */
    files?: readonly GlDiffFile[];
    /** Reuse the preview tab (the changes tree's double-click), as WebStorm's one diff tab per merge request. */
    preview?: boolean;
  } = {},
) {
  const entry = entryOf(r);
  if (!entry?.mr) return;
  const mr = entry.mr;
  const files = opts.files ?? entry.files;
  if (!files.length) return;
  const index = Math.max(
    0,
    files.findIndex((f) => f.new_path === path || f.old_path === path),
  );
  // "Automatically mark opened files as viewed" (WebStorm's default), for the whole merge request's changes.
  if (!opts.commit) setFilesViewed(r, [files[index]!], true);
  const commit = opts.commit;
  let data: DiffData | null;
  if (isLocalProject(r)) {
    const revs = await prepareDiff(mr);
    if (!revs) return;
    const commitRevs = commit ? { ...revs, base: commit.parent_ids?.[0] ?? `${commit.id}^`, head: commit.id } : revs;
    data = withChain(
      files.map((f) => localDiffData(mr, f, commitRevs, commit)),
      index,
    );
  } else {
    try {
      data = await remoteDiffData(mr, files[index]!, commit);
    } catch (e) {
      notifications().notify({
        group: "vcs",
        level: "error",
        title: tx("Couldn't open the diff"),
        body: errorMessage(e),
        key: "gitlab-op",
      });
      return;
    }
  }
  if (!data) return;
  const target = opts.line == null ? data : { ...data, line: opts.line, lineSide: opts.side };
  await executeAction("vcs.openDiff", opts.preview ? { ...target, preview: true } : target);
}

/**
 * Review mode (like IntelliJ's GitLab review in the editor): when the checked-out branch is
 * the source of an open merge request,
 *
 * - the branch widget reads "!N on {branch}"; its popup gets "Show Merge Request in the Tool
 *   Window" and the "Review Mode" toggle;
 * - while review mode is on, editors of the merge request's files show its threads under
 *   their lines (Reply, Resolve) and a gutter "+" on the lines of its hunks to start a thread.
 *
 * Lines are carried from the merge request's head to the document as edited locally through
 * their diff (`lines.ts`); a line changed locally can't be commented on.
 */
import { Compartment, type Extension } from "@codemirror/state";
import { EditorView, ViewPlugin, type ViewUpdate } from "@codemirror/view";
import { registerEditorContribution, type EditorDocContext } from "@/editor/api";
import { provideBranchWidgetExtension } from "@/features/vcs/branchWidgetExtensions";
import { useVcs } from "@/features/vcs/store";
import { registerActions } from "@/platform/actions";
import { setContext } from "@/platform/context";
import { tx } from "@/platform/i18n";
import { call, commands } from "@/platform/ipc";
import { useProject } from "@/platform/project";
import { inlineReview, ReviewInlays, toggleThreads } from "@/workbench/review/inlineReview";
import { create } from "zustand";
import { api, errorMessage, type GlDiffFile, type GlMergeRequest } from "./api";
import { CommentEditor, Thread } from "./Discussions";
import { changesFromHunks, fromDoc, parseUnifiedDiff, rangesToDoc, toDoc, type Change, type LineRange } from "./lines";
import { entryOf, loadDetails, refOf, refreshConnection, useGlConnection, useMrDetails, type MrRef } from "./store";
import styles from "./MergeRequests.module.css";

const ENABLED_KEY = "openidea.gitlab.reviewMode";

function readEnabled(): boolean {
  try {
    return localStorage.getItem(ENABLED_KEY) !== "off";
  } catch {
    return true;
  }
}

/** The current branch's open merge request and whether review mode is on. */
export const useGlReview = create<{ iid: number | null; branch: string | null; enabled: boolean }>(() => ({
  iid: null,
  branch: null,
  enabled: readEnabled(),
}));

export function setReviewMode(enabled: boolean) {
  try {
    localStorage.setItem(ENABLED_KEY, enabled ? "on" : "off");
  } catch {
    // Per-viewer convenience only.
  }
  useGlReview.setState({ enabled });
}

/** The current branch's merge request, in the repository's project. */
function reviewRef(): MrRef | null {
  const { iid } = useGlReview.getState();
  const project = useGlConnection.getState().project;
  return iid !== null && project ? { project: project.id, iid } : null;
}

let lookup = 0;

/** Looks up the open merge request whose source is the current branch. */
export async function refreshReviewBranch(): Promise<void> {
  const project = useGlConnection.getState().project;
  const branch = useVcs.getState().branch?.head ?? null;
  const seq = ++lookup;
  if (!project || !branch) {
    useGlReview.setState({ iid: null, branch });
    return;
  }
  const found: GlMergeRequest[] = await api.openForSourceBranch(project.id, branch).catch(() => []);
  if (seq !== lookup) return;
  const mr = (found ?? []).find((m) => m.source_project_id === project.id) ?? found?.[0] ?? null;
  useGlReview.setState({ iid: mr?.iid ?? null, branch });
  setContext("gitlabCurrentBranchMergeRequest", mr !== null);
  if (mr && !entryOf(refOf(mr))?.mr) void loadDetails(refOf(mr));
}

// ---------------------------------------------------------------------------
// Editors

const compartment = new Compartment();

const norm = (p: string) => p.replace(/\\/g, "/").replace(/\/+$/, "");

/** `path` relative to the repository the merge request belongs to, or null outside it. */
export function repositoryPath(path: string, root: string | null): string | null {
  if (!root) return null;
  const p = norm(path);
  const r = norm(root);
  const windows = /^[a-z]:\//i.test(r);
  const head = p.slice(0, r.length + 1);
  const prefix = `${r}/`;
  const inside = windows ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
  return inside ? p.slice(r.length + 1) : null;
}

function reviewRoot(): string | null {
  const v = useVcs.getState();
  return v.branchRoot ?? v.roots[0] ?? useProject.getState().project?.root ?? null;
}

class GlReviewEditor {
  private hidden = new Set<string>();
  /** New comments being written, by document line. */
  private drafts = new Map<number, { key: string; error: string | null }>();
  private head: { sha: string; text: string | null } | null = null;
  private changes: Change[] | null = null;
  private installed = false;
  private scheduled = false;
  private destroyed = false;
  private diffTimer: ReturnType<typeof setTimeout> | undefined;
  private diffSeq = 0;
  private draftSeq = 0;
  private readonly disposers: Array<() => void>;
  private file: GlDiffFile | null = null;
  private mr: GlMergeRequest | null = null;

  constructor(
    readonly view: EditorView,
    readonly path: string,
  ) {
    const schedule = () => this.schedule();
    this.disposers = [
      useGlReview.subscribe(schedule),
      useMrDetails.subscribe(schedule),
      useGlConnection.subscribe(schedule),
    ];
    this.schedule();
  }

  schedule() {
    if (this.scheduled || this.destroyed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      if (!this.destroyed) this.sync();
    });
  }

  update(u: ViewUpdate) {
    if (u.docChanged && this.installed) {
      clearTimeout(this.diffTimer);
      this.diffTimer = setTimeout(() => void this.computeChanges(), 150);
    }
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.diffTimer);
    this.disposers.forEach((d) => d());
  }

  private sync() {
    const { enabled } = useGlReview.getState();
    const entry = entryOf(reviewRef());
    const rel = repositoryPath(this.path, reviewRoot());
    const file = (rel && entry?.files.find((f) => f.new_path === rel && !f.deleted_file)) || null;
    this.file = file;
    this.mr = entry?.mr ?? null;
    if (!enabled || !file || !this.mr || !useGlConnection.getState().project) {
      this.hide();
      return;
    }
    const sha = this.mr.diff_refs?.head_sha ?? this.mr.sha;
    if (!sha) return this.hide();
    if (this.head?.sha !== sha) {
      void this.loadHead(sha);
      return;
    }
    if (this.head.text === null) return;
    if (!this.changes) {
      void this.computeChanges();
      return;
    }
    this.show();
  }

  private async loadHead(sha: string) {
    this.head = { sha, text: null };
    this.changes = null;
    try {
      const text = await call(commands.vcsFileAt(this.path, sha));
      if (this.head?.sha !== sha) return;
      this.head = { sha, text: (text ?? "").replace(/\r\n?/g, "\n") };
    } catch {
      // The head commit isn't here (not fetched): no review in this editor until it is.
      if (this.head?.sha === sha) this.head = { sha, text: null };
      return;
    }
    this.schedule();
  }

  private async computeChanges() {
    const head = this.head?.text;
    if (head == null) return;
    const seq = ++this.diffSeq;
    const doc = this.view.state.doc.toString();
    let changes: Change[];
    try {
      changes = head === doc ? [] : changesFromHunks(await commands.vcsDiffHunks(head, doc));
    } catch {
      return;
    }
    if (seq !== this.diffSeq || this.destroyed) return;
    this.changes = changes;
    this.schedule();
  }

  private hide() {
    if (!this.installed) return;
    this.installed = false;
    this.view.dispatch({ effects: compartment.reconfigure([]) });
  }

  /** The file's threads on the new side, with their document line. */
  private placedThreads() {
    const entry = entryOf(reviewRef());
    const out: Array<{ id: string; line: number; discussion: NonNullable<typeof entry>["discussions"][number] }> = [];
    if (!entry || !this.file) return out;
    for (const d of entry.discussions) {
      const pos = d.notes[0]?.position;
      if (!pos || d.notes[0]!.system || pos.new_path !== this.file.new_path || pos.new_line == null) continue;
      out.push({ id: d.id, line: toDoc(this.changes ?? [], pos.new_line - 1), discussion: d });
    }
    return out;
  }

  private show() {
    const ref = reviewRef();
    const file = this.file;
    if (!ref || !file) return;
    if (!this.installed) {
      this.installed = true;
      this.view.dispatch({
        effects: compartment.reconfigure(
          inlineReview({
            requestNewComment: (range) => this.request(range),
            cancelNewComment: (line) => this.cancel(line),
            toggleComments: (line) => this.toggle(line),
          }),
        ),
      });
    }
    const inlays = new ReviewInlays(this.hidden);
    for (const t of this.placedThreads()) {
      inlays.thread({
        key: t.id,
        line: t.line,
        content: (
          <div className={styles.inlay}>
            <Thread mr={ref} discussion={t.discussion} inline />
          </div>
        ),
      });
    }
    for (const [line, draft] of this.drafts) {
      inlays.draft(
        {
          key: draft.key,
          line,
          content: (
            <div className={styles.inlay}>
              <CommentEditor
                autoFocus
                placeholder="Comment on this line… (Ctrl+Enter to send)"
                submitLabel="Comment"
                onSubmit={(body) => this.submit(line, body)}
                onCancel={() => this.cancel(line)}
              />
              {draft.error ? <div className={styles.errorBody}>{draft.error}</div> : null}
            </div>
          ),
        },
        null,
      );
    }
    const commentable = rangesToDoc(this.changes ?? [], parseUnifiedDiff(file.diff).commentable);
    this.view.dispatch({ effects: inlays.effects(commentable) });
  }

  private request(range: LineRange) {
    const line = range.end;
    if (!this.drafts.has(line)) this.drafts.set(line, { key: `draft:${++this.draftSeq}`, error: null });
    this.schedule();
  }

  private cancel(line: number) {
    this.drafts.delete(line);
    this.schedule();
  }

  private toggle(line: number) {
    toggleThreads(
      this.hidden,
      this.placedThreads()
        .filter((t) => t.line === line)
        .map((t) => t.id),
    );
    this.schedule();
  }

  private async submit(line: number, body: string): Promise<boolean> {
    const ref = reviewRef();
    const file = this.file;
    const refs = this.mr?.diff_refs;
    if (!ref || !file || !refs) return false;
    const headLine = fromDoc(this.changes ?? [], line);
    const fail = (error: string) => {
      const d = this.drafts.get(line);
      if (d) this.drafts.set(line, { ...d, error });
      this.schedule();
      return false;
    };
    if (headLine === null)
      return fail(tx("This line was changed locally; commit and push it, or comment on another line."));
    const old = parseUnifiedDiff(file.diff).newToOld.get(headLine);
    try {
      await api.addDiffDiscussion(ref.project, ref.iid, body, {
        base_sha: refs.base_sha,
        start_sha: refs.start_sha,
        head_sha: refs.head_sha,
        position_type: "text",
        old_path: file.old_path,
        new_path: file.new_path,
        new_line: headLine + 1,
        old_line: old == null ? null : old + 1,
      });
    } catch (e) {
      return fail(errorMessage(e));
    }
    this.drafts.delete(line);
    await loadDetails(ref);
    return true;
  }
}

function reviewModeExtension(ctx: EditorDocContext): Extension {
  if (ctx.readOnly || ctx.path.includes("://")) return [];
  return [compartment.of([]), ViewPlugin.define((view) => new GlReviewEditor(view, ctx.path))];
}

// ---------------------------------------------------------------------------

function branchExtension(): () => void {
  let dispose: (() => void) | null = null;
  const sync = () => {
    dispose?.();
    dispose = null;
    const { iid, branch, enabled } = useGlReview.getState();
    if (iid === null || !branch) return;
    const title = entryOf(reviewRef())?.mr?.title;
    dispose = provideBranchWidgetExtension({
      id: "gitlab.reviewMode",
      order: 20,
      presentation: { icon: "github-pr-open", text: tx`!${iid} on ${branch}`, tooltip: title },
      actions: [
        {
          id: "gitlab.mergeRequest.show",
          label: tx("Show Merge Request in the Tool Window"),
          icon: "toolwindow-pull-requests",
          arg: iid,
          group: "gitlab",
        },
        { id: "gitlab.reviewMode", label: tx("Review Mode"), checked: enabled, group: "gitlab" },
      ],
    });
  };
  sync();
  const unsub = useGlReview.subscribe(sync);
  return () => {
    unsub();
    dispose?.();
  };
}

export function activateReviewMode(): () => void {
  setContext("gitlabCurrentBranchMergeRequest", false);
  const disposers = [
    registerEditorContribution({ id: "gitlab.reviewMode", order: 59, extensions: reviewModeExtension }),
    branchExtension(),
    registerActions([
      {
        id: "gitlab.reviewMode",
        title: "Review Mode",
        description: "Show the current branch's merge request threads in the editor",
        category: "GitLab",
        when: "projectOpen && gitlabCurrentBranchMergeRequest",
        toggled: () => useGlReview.getState().enabled,
        run: () => setReviewMode(!useGlReview.getState().enabled),
      },
    ]),
    // The current branch's merge request follows the branch and the connection.
    useVcs.subscribe((s, prev) => {
      if (s.branch?.head !== prev.branch?.head) void refreshReviewBranch();
    }),
    useGlConnection.subscribe((s, prev) => {
      if (s.project?.id !== prev.project?.id) void refreshReviewBranch();
    }),
    useProject.subscribe((s, prev) => {
      if (s.project?.root !== prev.project?.root) useGlReview.setState({ iid: null, branch: null });
    }),
  ];
  // Review mode needs the connection without the tool window being opened first.
  const start = () => {
    if (useProject.getState().project && useGlConnection.getState().status === "idle") void refreshConnection();
  };
  const idle = typeof requestIdleCallback === "function" ? requestIdleCallback : (f: () => void) => setTimeout(f, 500);
  idle(start);
  disposers.push(
    useProject.subscribe((s, prev) => {
      if (s.project && s.project.root !== prev.project?.root) idle(start);
    }),
  );
  return () => disposers.reverse().forEach((d) => d());
}

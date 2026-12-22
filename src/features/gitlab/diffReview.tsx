/**
 * Review in a merge request's diff (WebStorm's `GitLabMergeRequestDiffReviewViewModel` with
 * `GitLabMergeRequestDiffInlayComponentsFactory`): a diff viewer contribution for diffs whose context
 * is a merge request's file (`gitlab.mergeRequest`). Each pane shows
 *
 * - the discussions under their lines, on their side (a thread on an unchanged line on the right; the
 *   unified viewer maps left lines itself), hidden or shown from the gutter's comment icon;
 * - the "+" on every line of the diff's hunks of that side, opening a new comment under the line
 *   ("Add Comment", "Save as draft"); a comment on an unchanged line carries both lines, as GitLab needs.
 *
 * The viewer's settings get "Show Review Discussions" (All / Unresolved Only / Do Not Show), the
 * editor menu "Add Review Comment". One commit's diff shows no review (as the merge request's
 * positions are of its whole change).
 */
import { create } from "zustand";
import {
  registerDiffViewerProvider,
  type DiffPaneSide,
  type DiffViewerContribution,
  type DiffViewerHost,
  type DiffViewerPane,
} from "@/features/vcs/diffViewerProviders";
import { tx } from "@/platform/i18n";
import type { MenuItem } from "@/ui";
import { notifications } from "@/workbench/contributions";
import { inlineReview, ReviewInlays, toggleThreads } from "@/workbench/review/inlineReview";
import { commentRange, type LineRange } from "@/workbench/review/reviewGutter";
import { api, errorMessage, type GlDiscussion, type GlNotePosition } from "./api";
import { CommentEditor, Thread } from "./Discussions";
import { parseUnifiedDiff } from "./lines";
import { asRef, entryOf, loadDetails, mrKey, useMrDetails, type MrRef } from "./store";
import styles from "./MergeRequests.module.css";

export const MR_DIFF = "gitlab.mergeRequest";

export type DiscussionsView = "all" | "unresolved" | "none";

const VIEW_KEY = "openidea.gitlab.diffDiscussions";
const VIEW_OPTIONS: { value: DiscussionsView; label: string }[] = [
  { value: "all", label: "All" },
  { value: "unresolved", label: "Unresolved Only" },
  { value: "none", label: "Do Not Show" },
];

const readView = (): DiscussionsView => {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    return v === "unresolved" || v === "none" ? v : "all";
  } catch {
    return "all";
  }
};

/** "Show Review Discussions", shared by every merge request diff. */
const useDiscussionsView = create<{ view: DiscussionsView }>(() => ({ view: readView() }));

function setDiscussionsView(view: DiscussionsView) {
  useDiscussionsView.setState({ view });
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Kept for this session only.
  }
}

const isResolved = (d: GlDiscussion) => {
  const notes = d.notes.filter((n) => n.resolvable);
  return notes.length > 0 && notes.every((n) => n.resolved);
};

/** Where a discussion shows: the new side for added and unchanged lines, the old side for removed ones (0-based). */
export function discussionLocation(
  d: GlDiscussion,
  file: { new_path: string; old_path: string },
): { side: DiffPaneSide; line: number } | null {
  const first = d.notes[0];
  const pos = first?.position;
  if (!first || first.system || !pos) return null;
  if (pos.new_line != null && pos.new_path === file.new_path) return { side: "right", line: pos.new_line - 1 };
  if (pos.old_line != null && pos.old_path === file.old_path) return { side: "left", line: pos.old_line - 1 };
  return null;
}

/** The GitLab position of a new comment on `line` (0-based) of `side`: both lines for an unchanged line. */
export function notePosition(
  side: DiffPaneSide,
  line: number,
  diff: string | undefined,
  refs: { base_sha: string; start_sha: string; head_sha: string },
  file: { new_path: string; old_path: string },
): GlNotePosition {
  const hunks = parseUnifiedDiff(diff);
  const other = side === "right" ? hunks.newToOld.get(line) : hunks.oldToNew.get(line);
  const otherLine = other == null ? null : other + 1;
  return {
    base_sha: refs.base_sha,
    start_sha: refs.start_sha,
    head_sha: refs.head_sha,
    position_type: "text",
    old_path: file.old_path,
    new_path: file.new_path,
    old_line: side === "left" ? line + 1 : otherLine,
    new_line: side === "right" ? line + 1 : otherLine,
  };
}

interface NewComment {
  key: string;
  side: DiffPaneSide;
  line: number;
  error: string | null;
}

let seq = 0;

class MrReviewDiff implements DiffViewerContribution {
  private host: DiffViewerHost | null = null;
  private hidden = new Set<string>();
  private drafts: NewComment[] = [];
  private disposers: Array<() => void> = [];

  constructor(
    private readonly mr: MrRef,
    private readonly path: string,
  ) {
    if (!entryOf(mr)?.mr) void loadDetails(mr);
    const push = () => this.push();
    this.disposers.push(
      useMrDetails.subscribe((s, prev) => {
        if (s.entries[mrKey(mr)] !== prev.entries[mrKey(mr)]) push();
      }),
      useDiscussionsView.subscribe(push),
    );
  }

  dispose() {
    this.disposers.forEach((d) => d());
    this.disposers = [];
  }

  private file() {
    return entryOf(this.mr)?.files.find((f) => f.new_path === this.path || f.old_path === this.path) ?? null;
  }

  private sideOf(pane: { side: DiffPaneSide }): DiffPaneSide {
    return this.host?.mode === "unified" ? "right" : pane.side;
  }

  extensions(pane: { side: DiffPaneSide; unified?: boolean }) {
    const side: DiffPaneSide = pane.unified ? "right" : pane.side;
    return inlineReview({
      requestNewComment: (range) => this.request(side, range),
      cancelNewComment: (line) => this.cancel(side, line),
      toggleComments: (line) => this.toggle(side, line),
    });
  }

  attach(host: DiffViewerHost) {
    this.host = host;
    this.push();
    return () => {
      if (this.host === host) this.host = null;
    };
  }

  private lineIn(pane: DiffViewerPane, side: DiffPaneSide, line: number): number | null {
    const at = this.host?.locate(side, line);
    return at && at.pane.view === pane.view ? at.line : null;
  }

  private visibleDiscussions(): { d: GlDiscussion; side: DiffPaneSide; line: number }[] {
    const view = useDiscussionsView.getState().view;
    const file = this.file();
    if (!file || view === "none") return [];
    const out: { d: GlDiscussion; side: DiffPaneSide; line: number }[] = [];
    for (const d of entryOf(this.mr)?.discussions ?? []) {
      if (view === "unresolved" && isResolved(d)) continue;
      const loc = discussionLocation(d, file);
      if (loc) out.push({ d, ...loc });
    }
    return out;
  }

  push() {
    const host = this.host;
    if (!host) return;
    const file = this.file();
    const hunks = parseUnifiedDiff(file?.diff);
    const discussions = this.visibleDiscussions();
    for (const pane of host.panes()) {
      const review = new ReviewInlays(this.hidden);
      for (const { d, side, line } of discussions) {
        const at = this.lineIn(pane, side, line);
        if (at == null) continue;
        review.thread({
          key: d.id,
          line: at,
          content: (
            <div className={styles.inlay}>
              <Thread mr={this.mr} discussion={d} inline />
            </div>
          ),
        });
      }
      for (const c of this.drafts) {
        const at = this.lineIn(pane, c.side, c.line);
        if (at == null) continue;
        review.draft(
          {
            key: c.key,
            line: at,
            content: (
              <div className={styles.inlay}>
                <CommentEditor
                  autoFocus
                  placeholder="Add a comment… (Ctrl+Enter to send)"
                  submitLabel="Add Comment"
                  onSubmit={(body) => this.submit(c, body, false)}
                  secondary={{ label: "Save as draft", onSubmit: (body) => this.submit(c, body, true) }}
                  onCancel={() => this.cancel(c.side, c.line)}
                />
                {c.error ? <div className={styles.errorBody}>{c.error}</div> : null}
              </div>
            ),
          },
          null,
        );
      }
      const side = this.sideOf(pane);
      const commentable = file ? (side === "right" ? hunks.commentable : hunks.oldCommentable) : [];
      pane.view.dispatch({ effects: review.effects(commentable) });
    }
  }

  private request(side: DiffPaneSide, range: LineRange) {
    const line = range.end;
    if (!this.drafts.some((c) => c.side === side && c.line === line))
      this.drafts.push({ key: `new:${++seq}`, side, line, error: null });
    this.push();
  }

  private cancel(side: DiffPaneSide, line: number) {
    this.drafts = this.drafts.filter((c) => !(c.side === side && c.line === line));
    this.push();
  }

  private toggle(side: DiffPaneSide, line: number) {
    const pane = this.host?.panes().find((p) => this.sideOf(p) === side) ?? this.host?.panes()[0];
    if (!pane) return;
    const ids = this.visibleDiscussions()
      .filter((x) => this.lineIn(pane, x.side, x.line) === line)
      .map((x) => x.d.id);
    toggleThreads(this.hidden, ids);
    this.push();
  }

  private async submit(c: NewComment, body: string, asDraft: boolean): Promise<boolean> {
    const entry = entryOf(this.mr);
    const refs = entry?.mr?.diff_refs;
    const file = this.file();
    if (!refs || !file) return false;
    const position = notePosition(c.side, c.line, file.diff, refs, file);
    try {
      if (asDraft) await api.addDraftNote(this.mr.project, this.mr.iid, body, { position });
      else await api.addDiffDiscussion(this.mr.project, this.mr.iid, body, position);
    } catch (e) {
      c.error = errorMessage(e);
      notifications().notify({
        group: "vcs",
        level: "error",
        title: tx("Couldn't add the comment"),
        body: c.error,
        key: "gitlab-op",
      });
      this.push();
      return false;
    }
    this.drafts = this.drafts.filter((x) => x !== c);
    await loadDetails(this.mr);
    return true;
  }

  settingsItems(): MenuItem[] {
    const current = useDiscussionsView.getState().view;
    return [
      {
        id: "gitlab.reviewDiscussions",
        label: "Show Review Discussions",
        icon: "eye",
        submenu: VIEW_OPTIONS.map((o) => ({
          id: o.value,
          label: o.label,
          checked: current === o.value,
          run: () => setDiscussionsView(o.value),
        })),
      },
    ];
  }

  contextMenuItems(at: { side: DiffPaneSide; line: number }): MenuItem[] {
    const pane = this.host?.panes().find((p) => p.side === at.side);
    if (!pane) return [];
    return [
      {
        id: "gitlab.addReviewComment",
        label: "Add Review Comment",
        disabled: !commentRange(pane.view.state, false, at.line),
        run: () => {
          const range = commentRange(pane.view.state, false, at.line);
          if (range) this.request(this.sideOf(pane), range);
        },
      },
    ];
  }
}

export function activateDiffReview(): () => void {
  return registerDiffViewerProvider({
    id: "gitlab.review",
    create: (data) => {
      const ctx = data.context;
      if (ctx?.kind !== MR_DIFF || typeof ctx.iid !== "number" || typeof ctx.path !== "string") return null;
      if (typeof ctx.commit === "string") return null;
      const mr = asRef(typeof ctx.project === "number" ? { project: ctx.project, iid: ctx.iid } : ctx.iid);
      return mr ? new MrReviewDiff(mr, ctx.path) : null;
    },
  });
}

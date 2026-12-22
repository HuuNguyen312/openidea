/**
 * The "Timeline for !N" editor (WebStorm's `GitLabMergeRequestTimelineComponentFactory`): one scrolling
 * column with the title (H2, `!N` linking to GitLab), the description item (the author's avatar and
 * name, "No description provided" when empty), the discussions and system notes oldest first (a diff
 * thread shows its file and lines; the file opens the full diff), then the new comment field (Add Comment,
 * Save as draft). Right-click: `GitLab.Merge.Request.Timeline.Popup` (Refresh, browser, copy URL).
 */
import { useEffect, useMemo, type MouseEvent } from "react";
import { executeAction } from "@/platform/actions";
import { tx, useTx } from "@/platform/i18n";
import { Spinner, T, showContextMenu, tooltipAttrs } from "@/ui";
import { notifications, notifyEditorDocumentChanged, type EditorInput } from "@/workbench/contributions";
import { api, errorMessage, type GlDiffFile, type GlDiscussion } from "../api";
import { CommentEditor, Thread } from "../Discussions";
import { hunkAround } from "../lines";
import { addComment, loadDetails, mrKey, useMrDetails, type MrRef } from "../store";
import { Markdown, relativeDate } from "../ui";
import { timelineRef } from "./input";
import styles from "./Timeline.module.css";

export function TimelineEditor({ input }: { input: EditorInput }) {
  const ref = timelineRef(input);
  if (!ref) return null;
  return <Timeline mrRef={ref} />;
}

function hunkOf(d: GlDiscussion, files: readonly GlDiffFile[]) {
  const pos = d.notes[0]?.position;
  if (!pos) return null;
  const onNew = pos.new_line != null;
  const file = files.find((f) => f.new_path === pos.new_path || f.old_path === pos.old_path);
  return file ? hunkAround(file.diff, onNew ? "new" : "old", (onNew ? pos.new_line : pos.old_line)!) : null;
}

async function saveDraft(ref: MrRef, body: string): Promise<boolean> {
  try {
    await api.addDraftNote(ref.project, ref.iid, body);
    await loadDetails(ref);
    return true;
  } catch (e) {
    notifications().notify({
      group: "vcs",
      level: "error",
      title: tx("Couldn't save the draft"),
      body: errorMessage(e),
      key: "gitlab-op",
    });
    return false;
  }
}

function Timeline({ mrRef }: { mrRef: MrRef }) {
  const t = useTx();
  const entry = useMrDetails((s) => s.entries[mrKey(mrRef)]);
  const mr = entry?.mr;
  useEffect(() => {
    if (!entry) void loadDetails(mrRef);
  }, [entry, mrRef]);
  useEffect(() => notifyEditorDocumentChanged(), [mr?.title]);
  const items = useMemo(
    () =>
      [...(entry?.discussions ?? [])].sort((a, b) =>
        (a.notes[0]?.created_at ?? "").localeCompare(b.notes[0]?.created_at ?? ""),
      ),
    [entry?.discussions],
  );

  const onContextMenu = (e: MouseEvent) => {
    if (e.defaultPrevented) return;
    e.preventDefault();
    showContextMenu(e, [
      { kind: "action", action: "gitlab.mergeRequest.refresh", arg: mrRef },
      { kind: "action", action: "gitlab.mergeRequest.openInBrowser", arg: mrRef },
      { kind: "action", action: "gitlab.mergeRequest.copyUrl", arg: mrRef },
    ]);
  };

  if (!mr)
    return (
      <div className={styles.centered}>
        {entry?.error ? (
          <>
            <div className={styles.error}>
              <T>Failed to load timeline</T>
            </div>
            <button type="button" className={styles.link} onClick={() => void loadDetails(mrRef)}>
              <T>Retry loading merge request</T>
            </button>
          </>
        ) : (
          <Spinner size={16} />
        )}
      </div>
    );

  const author = mr.author;
  return (
    <div className={styles.scroll} onContextMenu={onContextMenu}>
      <div className={styles.column}>
        <h1 className={styles.title}>
          {mr.title}{" "}
          <a
            href={mr.web_url}
            className={styles.number}
            {...tooltipAttrs(t("View in browser"))}
            onClick={(e) => {
              e.preventDefault();
              void executeAction("gitlab.openUrl", mr.web_url);
            }}
          >
            !{mr.iid}
          </a>
        </h1>
        <div className={styles.item}>
          {author.avatar_url ? (
            <img className={styles.avatar} src={author.avatar_url} alt="" />
          ) : (
            <span className={styles.avatar} />
          )}
          <div className={styles.itemBody}>
            <div className={styles.itemHead}>
              <span className={styles.author}>{author.name || author.username}</span>
              <span className={styles.secondary} title={new Date(mr.created_at).toLocaleString()}>
                {relativeDate(mr.created_at)}
              </span>
            </div>
            {mr.description?.trim() ? (
              <Markdown text={mr.description} />
            ) : (
              <i className={styles.secondary}>
                <T>No description provided</T>
              </i>
            )}
          </div>
        </div>
        {items.map((d) =>
          d.notes.every((n) => n.system) ? (
            d.notes.map((n) => (
              <div key={n.id} className={styles.event}>
                <span className={styles.author}>{n.author.name || n.author.username}</span>
                <span className={styles.eventText}>
                  <Markdown text={n.body} />
                </span>
                <span className={styles.secondary} title={new Date(n.created_at).toLocaleString()}>
                  {relativeDate(n.created_at)}
                </span>
              </div>
            ))
          ) : (
            <div key={d.id} className={styles.discussion}>
              <Thread mr={mrRef} discussion={d} hunk={hunkOf(d, entry.files)} />
            </div>
          ),
        )}
        {entry.loading && (
          <div className={styles.loading}>
            <Spinner size={14} />
          </div>
        )}
        <div className={styles.newNote}>
          <CommentEditor
            placeholder="Add a comment… (Ctrl+Enter to send)"
            submitLabel="Add Comment"
            onSubmit={(b) => addComment(mrRef, b)}
            secondary={{ label: "Save as draft", onSubmit: (b) => saveDraft(mrRef, b) }}
          />
        </div>
      </div>
    </div>
  );
}

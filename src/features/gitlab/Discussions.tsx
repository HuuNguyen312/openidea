/**
 * Discussion pieces shared by the timeline, the diff and review mode: a thread with its notes and
 * replies (Reply, Resolve / Unresolve), and the comment field (Add Comment, Save as draft). A diff
 * thread outside an editor shows its file and lines; the file opens the diff at its line.
 */
import clsx from "clsx";
import { useState } from "react";
import { useTx } from "@/platform/i18n";
import { Button, Icon, T } from "@/ui";
import type { GlDiscussion, GlNote } from "./api";
import type { HunkLine } from "./lines";
import { openFileDiff, replyToDiscussion, resolveDiscussion, type MrRef } from "./store";
import { Markdown, Person, relativeDate } from "./ui";
import styles from "./MergeRequests.module.css";

export function CommentEditor({
  placeholder,
  submitLabel,
  onSubmit,
  onCancel,
  autoFocus,
  secondary,
}: {
  placeholder: string;
  submitLabel: string;
  onSubmit: (body: string) => Promise<boolean>;
  onCancel?: () => void;
  autoFocus?: boolean;
  /** A second way to send ("Save as draft"). */
  secondary?: { label: string; onSubmit: (body: string) => Promise<boolean> };
}) {
  const t = useTx();
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const submit = async (send = onSubmit) => {
    if (!text.trim() || sending) return;
    setSending(true);
    const ok = await send(text);
    setSending(false);
    if (ok) {
      setText("");
      onCancel?.();
    }
  };
  return (
    <div className={styles.editor}>
      <textarea
        className={styles.textarea}
        value={text}
        placeholder={t(placeholder)}
        aria-label={t(placeholder)}
        autoFocus={autoFocus}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void submit();
          } else if (e.key === "Escape" && onCancel) {
            e.preventDefault();
            onCancel();
          }
        }}
      />
      <div className={styles.editorButtons}>
        {onCancel ? (
          <Button size="small" variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
        ) : null}
        {secondary ? (
          <Button size="small" disabled={!text.trim() || sending} onClick={() => void submit(secondary.onSubmit)}>
            {t(secondary.label)}
          </Button>
        ) : null}
        <Button size="small" variant="primary" disabled={!text.trim() || sending} onClick={() => void submit()}>
          {t(submitLabel)}
        </Button>
      </div>
    </div>
  );
}

function Note({ note }: { note: GlNote }) {
  return (
    <div className={styles.note}>
      <div className={styles.noteHead}>
        <span className={styles.noteAuthor}>
          <Person user={note.author} />
        </span>
        <span className={styles.meta} title={new Date(note.created_at).toLocaleString()}>
          {relativeDate(note.created_at)}
        </span>
      </div>
      <Markdown text={note.body} />
    </div>
  );
}

/** A thread; `inline` (under its line in an editor) leaves out the file link. */
export function Thread({
  mr,
  discussion,
  inline,
  hunk,
}: {
  mr: MrRef;
  discussion: GlDiscussion;
  inline?: boolean;
  /** The diff lines the thread is on (the timeline shows them under the file name). */
  hunk?: readonly HunkLine[] | null;
}) {
  const t = useTx();
  const [replying, setReplying] = useState(false);
  const notes = discussion.notes.filter((n) => !n.system);
  const first = notes[0];
  if (!first) return null;
  const resolvable = notes.some((n) => n.resolvable);
  const resolved = resolvable && notes.every((n) => !n.resolvable || n.resolved);
  const pos = first.position;
  const path = pos?.new_path ?? pos?.old_path ?? null;
  const line = pos?.new_line ?? pos?.old_line ?? null;
  return (
    <div className={clsx(styles.thread, resolved && styles.threadResolved)}>
      {path && !inline ? (
        <div className={styles.threadHead}>
          <Icon name="review-comment" size={14} />
          <button
            type="button"
            className={clsx(styles.link, styles.threadFile)}
            onClick={() =>
              void openFileDiff(mr, path, {
                line: line != null ? line - 1 : undefined,
                side: pos?.new_line != null ? "right" : "left",
              })
            }
          >
            {line != null ? `${path}:${line}` : path}
          </button>
          {resolved ? (
            <span className={styles.success}>
              <T>RESOLVED</T>
            </span>
          ) : null}
        </div>
      ) : null}
      {path && !inline && hunk?.length ? (
        <pre className={styles.hunk}>
          {hunk.map((l) => (
            <div key={l.key} className={clsx(l.kind === "add" && styles.hunkAdd, l.kind === "del" && styles.hunkDel)}>
              {l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}
              {l.text}
            </div>
          ))}
        </pre>
      ) : null}
      {notes.map((n) => (
        <Note key={n.id} note={n} />
      ))}
      {replying ? (
        <CommentEditor
          autoFocus
          placeholder="Reply…"
          submitLabel="Reply"
          onSubmit={(body) => replyToDiscussion(mr, discussion.id, body)}
          onCancel={() => setReplying(false)}
        />
      ) : (
        <div className={styles.threadActions}>
          <Button size="small" variant="ghost" onClick={() => setReplying(true)}>
            Reply
          </Button>
          {resolvable ? (
            <Button size="small" variant="ghost" onClick={() => void resolveDiscussion(mr, discussion.id, !resolved)}>
              {resolved ? t("Unresolve") : t("Resolve")}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  );
}

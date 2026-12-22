/**
 * The review flow buttons (`GitLabMergeRequestDetailsActionsComponentFactory`): nothing once merged,
 * "Reopen Merge Request" when closed, "Post Merge Request" for a draft; an open merge request gets its
 * role's buttons — the author Request Review… / Re-request Review… / Merge…, a reviewer Submit Review…,
 * anyone else Set Myself as Reviewer — and the ⋯ "Merge Request Actions" menu. A spinner shows at the
 * end while an action runs.
 *
 * Also here: the Submit Review popup (`GitLabMergeRequestSubmitReviewPopup`: the comment, then Approve /
 * Revoke approval and Submit), the reviewer chooser of Request Review… and the merge dialog
 * (`GitLabMergeRequestMergeDialog`).
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { TextField } from "@/editor/TextField";
import { useTx } from "@/platform/i18n";
import {
  Button,
  Checkbox,
  Dialog,
  IconButton,
  Popup,
  SearchField,
  Spinner,
  T,
  showContextMenu,
  tooltipAttrs,
  type MenuItem,
} from "@/ui";
import { api, type GlApprovals, type GlMergeRequest, type GlUser } from "../api";
import {
  approve,
  closeMergeRequest,
  mergeMergeRequest,
  reRequestReview,
  rebaseMergeRequest,
  refOf,
  reopenMergeRequest,
  setDraft,
  setMyselfAsReviewer,
  setReviewers,
  submitReview,
  unapprove,
  useGlConnection,
} from "../store";
import { openedActions, reviewRequestState, reviewRole, type ReviewState, type ReviewerWithState } from "./model";
import styles from "./Details.module.css";

export function ReviewActions(props: {
  mr: GlMergeRequest;
  approvals: GlApprovals | null;
  reviewers: readonly ReviewerWithState[];
  reviewState: ReviewState;
  draftNotes: number;
}) {
  const { mr, approvals, reviewers, reviewState } = props;
  const tx = useTx();
  const me = useGlConnection((s) => s.username);
  const ref = refOf(mr);
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<Element | null>(null);
  const [submit, setSubmit] = useState<Element | null>(null);
  const [merging, setMerging] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  const run = (op: () => Promise<unknown>) => async () => {
    setBusy(true);
    try {
      await op();
    } finally {
      setBusy(false);
    }
  };
  const spinner = busy ? <Spinner size={14} /> : null;
  const state = reviewRequestState(mr);

  if (state === "MERGED") return null;
  if (state === "CLOSED")
    return (
      <div className={styles.actions}>
        <Button disabled={busy} onClick={run(() => reopenMergeRequest(ref))}>
          Reopen Merge Request
        </Button>
        {spinner}
      </div>
    );
  if (state === "DRAFT")
    return (
      <div className={styles.actions}>
        <Button disabled={busy} onClick={run(() => setDraft(ref, false))}>
          Post Merge Request
        </Button>
        {spinner}
      </div>
    );

  const canMerge = mr.user?.can_merge ?? false;
  const shown = openedActions(reviewRole(mr, me), reviewState, reviewers);
  const waiting = reviewers.filter((r) => r.state === "WAIT_FOR_UPDATES").map((r) => r.user.id);
  const showMore = () => {
    const r = more.current?.getBoundingClientRect();
    if (!r) return;
    const items: MenuItem[] = shown.more.map((item): MenuItem => {
      switch (item) {
        case "requestReview":
          return { label: "Request Review…", disabled: busy, run: () => setPicker(more.current) };
        case "merge":
          return { label: "Merge…", disabled: busy || !canMerge, run: () => setMerging(true) };
        case "rebase":
          return { label: "Rebase", disabled: busy || !canMerge, run: () => void run(() => rebaseMergeRequest(ref))() };
        case "close":
          return { label: "Close Merge Request", disabled: busy, run: () => void run(() => closeMergeRequest(ref))() };
      }
    });
    showContextMenu({ x: r.left, y: r.bottom + 8 }, items);
  };
  const drafts = props.draftNotes;

  return (
    <div className={styles.actions}>
      {shown.requestReview && (
        <Button disabled={busy} onClick={(e) => setPicker(e.currentTarget)}>
          Request Review…
        </Button>
      )}
      {shown.reRequestReview && (
        <Button disabled={busy} onClick={run(() => reRequestReview(ref, waiting))}>
          Re-request Review…
        </Button>
      )}
      {shown.merge && (
        <Button disabled={busy || !canMerge} onClick={() => setMerging(true)}>
          Merge…
        </Button>
      )}
      {shown.submitReview && (
        <Button
          disabled={busy}
          {...tooltipAttrs(tx("Submit merge request review"))}
          onClick={(e) => setSubmit(e.currentTarget)}
        >
          {drafts > 0 ? tx`Submit Review (${drafts})…` : tx("Submit Review…")}
        </Button>
      )}
      {shown.setMyselfAsReviewer && (
        <Button disabled={busy} onClick={run(() => setMyselfAsReviewer(ref))}>
          Set Myself as Reviewer
        </Button>
      )}
      <IconButton
        ref={more}
        icon="more-horizontal"
        title="Merge Request Actions"
        className={styles.more}
        onClick={showMore}
      />
      {spinner}
      {picker && (
        <ReviewerPicker
          anchor={picker}
          mr={mr}
          onClose={(ids) => {
            setPicker(null);
            if (ids) void run(() => setReviewers(ref, ids))();
          }}
        />
      )}
      {submit && (
        <SubmitReviewPopup
          anchor={submit}
          mr={mr}
          approvals={approvals}
          draftNotes={drafts}
          onClose={() => setSubmit(null)}
        />
      )}
      {merging && <MergeDialog mr={mr} onClose={() => setMerging(false)} />}
    </div>
  );
}

/** Request Review…: the project's members (the author left out), chosen ones checked; applied on close. */
function ReviewerPicker(props: { anchor: Element; mr: GlMergeRequest; onClose: (ids: number[] | null) => void }) {
  const { mr } = props;
  const tx = useTx();
  const [members, setMembers] = useState<GlUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<number>>(() => new Set(mr.reviewers.map((r) => r.id)));
  useEffect(() => {
    let alive = true;
    api.members(mr.project_id).then(
      (m) => alive && setMembers(m ?? []),
      (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [mr.project_id]);
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = [...mr.reviewers, ...(members ?? []).filter((m) => !mr.reviewers.some((r) => r.id === m.id))];
    return all.filter(
      (u) =>
        u.id !== mr.author.id &&
        !/^(project|group)_\d+_bot/.test(u.username) &&
        (!q || u.username.toLowerCase().includes(q) || u.name.toLowerCase().includes(q)),
    );
  }, [members, mr.reviewers, mr.author.id, query]);
  const close = () => {
    const before = new Set(mr.reviewers.map((r) => r.id));
    const same = before.size === chosen.size && [...chosen].every((id) => before.has(id));
    props.onClose(same ? null : [...chosen]);
  };
  return (
    <Popup open anchor={props.anchor} placement="top-start" onClose={close} aria-label={tx("Reviewers")} autoFocus>
      <div className={styles.branchPopup} style={{ width: 300, maxHeight: 360 }}>
        <div className={styles.popupSearch}>
          <SearchField value={query} onChange={setQuery} aria-label={tx("Reviewers")} data-autofocus />
        </div>
        <div style={{ overflow: "auto", padding: "0 8px 6px" }}>
          {members === null && !error ? <Spinner size={14} /> : null}
          {error ? <div className={styles.error}>{error}</div> : null}
          {list.map((u) => (
            <Checkbox
              key={u.id}
              checked={chosen.has(u.id)}
              onChange={(on) =>
                setChosen((s) => {
                  const next = new Set(s);
                  if (on) next.add(u.id);
                  else next.delete(u.id);
                  return next;
                })
              }
              label={
                <span className={styles.fileRow}>
                  <span>{u.username}</span>
                  <span className={styles.fileDir}>{u.name}</span>
                </span>
              }
            />
          ))}
        </div>
      </div>
    </Popup>
  );
}

/** `GitLabMergeRequestSubmitReviewPopup`: the review comment, then Approve or Revoke approval, and Submit. */
function SubmitReviewPopup(props: {
  anchor: Element;
  mr: GlMergeRequest;
  approvals: GlApprovals | null;
  draftNotes: number;
  onClose: () => void;
}) {
  const { mr, approvals, draftNotes, onClose } = props;
  const tx = useTx();
  const ref = refOf(mr);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const approved = approvals?.user_has_approved ?? false;
  const act = (op: () => Promise<boolean>) => async () => {
    setBusy(true);
    try {
      if (await op()) onClose();
    } finally {
      setBusy(false);
    }
  };
  // Approving or revoking publishes the draft comments and the text too.
  const withReview = (op: () => Promise<boolean>) => async () =>
    (text.trim() || draftNotes ? await submitReview(ref, text) : true) && (await op());
  return (
    <Popup
      open
      anchor={props.anchor}
      placement="top-start"
      onClose={(reason) => {
        if (reason !== "outside" || !busy) onClose();
      }}
      role="dialog"
      aria-label={tx("Submit Review")}
      className={styles.submitPopup}
      resizable="both"
      minWidth={260}
      minHeight={160}
    >
      <div className={styles.submitHeader}>
        <div className={styles.submitHeading}>
          <span className={styles.bold}>
            <T>Submit Review</T>
          </span>
          {draftNotes > 0 && (
            <span className={styles.submitCount}>
              {draftNotes === 1 ? tx`${draftNotes} pending comment` : tx`${draftNotes} pending comments`}
            </span>
          )}
        </div>
        <div className={styles.submitHeaderActions}>
          <IconButton icon="close" size="small" title="Close" onClick={onClose} />
        </div>
      </div>
      <TextField
        autoFocus
        path="openidea://gitlab-review-comment"
        className={styles.submitEditor}
        placeholder={tx("Review comment")}
        ariaLabel={tx("Review comment")}
        spellCheck
        readOnly={busy}
        value={text}
        onChange={setText}
      />
      <div className={styles.submitButtons}>
        {approved ? (
          <Button
            disabled={busy}
            {...tooltipAttrs(tx("Revoke merge request approval and publish draft comments"))}
            onClick={act(withReview(() => unapprove(ref)))}
          >
            Revoke approval
          </Button>
        ) : (
          <Button
            variant="primary"
            disabled={busy}
            {...tooltipAttrs(tx("Approve merge request and publish draft comments"))}
            onClick={act(withReview(() => approve(ref)))}
          >
            Approve
          </Button>
        )}
        <Button
          disabled={busy || (!text.trim() && draftNotes === 0)}
          {...tooltipAttrs(tx("Publish draft comments"))}
          onClick={act(() => submitReview(ref, text))}
        >
          Submit
        </Button>
        {busy && <Spinner size={14} />}
      </div>
    </Popup>
  );
}

/** `GitLabMergeRequestMergeDialog`: "Merge {title}", the commit message, Delete source branch, Squash commits. */
function MergeDialog({ mr, onClose }: { mr: GlMergeRequest; onClose: () => void }) {
  const tx = useTx();
  const project = useGlConnection((s) => s.project);
  const squashOption = project?.id === mr.project_id ? project.squashOption : "default_off";
  const [removeSource, setRemoveSource] = useState(mr.force_remove_source_branch ?? true);
  const [squash, setSquash] = useState(squashOption === "always" || squashOption === "default_on" || !!mr.squash);
  const [message, setMessage] = useState("");
  const [squashMessage, setSquashMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const title = `!${mr.iid}`;
  const source = mr.source_branch;
  const target = mr.target_branch;
  const merge = async () => {
    setBusy(true);
    const ok = await mergeMergeRequest(refOf(mr), squash, removeSource, {
      mergeCommitMessage: message,
      squashCommitMessage: squashMessage,
    });
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={tx`Merge ${title}`}
      width={480}
      buttons={[
        { label: "Merge", role: "default", disabled: busy, onClick: () => void merge() },
        { label: "Cancel", role: "cancel" },
      ]}
    >
      <div className={styles.commitInfo} style={{ padding: 0 }}>
        <span>{tx`Merge changes from ${source} into ${target}`}</span>
        <label className={styles.bold}>
          <T>Merge commit message:</T>
        </label>
        <textarea
          className={styles.textarea}
          rows={4}
          value={message}
          placeholder={tx("Leave empty to use the default merge commit message")}
          onChange={(e) => setMessage(e.target.value)}
        />
        <Checkbox checked={removeSource} onChange={setRemoveSource} label={tx("Delete source branch")} />
        <span className={styles.secondary}>{tx`Delete the source branch ${source} after merging`}</span>
        <Checkbox
          checked={squash}
          disabled={squashOption === "always" || squashOption === "never"}
          onChange={setSquash}
          label={tx("Squash commits")}
        />
        <span className={styles.secondary}>
          <T>Squash all commits into a single commit when merging</T>
        </span>
        {squash && (
          <>
            <label className={styles.bold}>
              <T>Squash commit message:</T>
            </label>
            <textarea
              className={styles.textarea}
              rows={3}
              value={squashMessage}
              placeholder={tx("Leave empty to use the default squash commit message")}
              onChange={(e) => setSquashMessage(e.target.value)}
            />
          </>
        )}
      </div>
    </Dialog>
  );
}

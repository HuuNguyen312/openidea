/**
 * The New Merge Request tab: source → target, what the merge request will contain, title,
 * description, reviewers / assignees / labels, the merge options, then Create.
 */
import { useEffect, useMemo } from "react";
import { useVcs } from "@/features/vcs/store";
import { useTx } from "@/platform/i18n";
import { Button, Checkbox, Icon, IconButton, Input, Select, Spinner, T, type SelectOption } from "@/ui";
import type { GlUser } from "./api";
import {
  canCreate,
  createFromForm,
  initCreate,
  needsPush,
  setDirection,
  toggleLabel,
  toggleUser,
  updateForm,
  useCreateMr,
} from "./create";
import { openTab, refOf, useGlConnection } from "./store";
import { Person } from "./ui";
import styles from "./MergeRequests.module.css";

function People({
  field,
  label,
  members,
  chosen,
}: {
  field: "reviewers" | "assignees";
  label: string;
  members: readonly GlUser[];
  chosen: readonly GlUser[];
}) {
  const t = useTx();
  const me = useGlConnection((s) => s.username);
  const options: SelectOption[] = members
    .filter((m) => !chosen.some((c) => c.id === m.id))
    .map((m) => ({
      value: String(m.id),
      label: m.name || m.username,
      detail: `@${m.username}`,
      verbatim: true,
      verbatimDetail: true,
    }));
  const self = members.find((m) => m.username === me);
  return (
    <div className={styles.formRow}>
      <span className={styles.formLabel}>
        <T>{label}</T>
      </span>
      <div className={styles.people}>
        {chosen.map((u) => (
          <span key={u.id} className={styles.chip}>
            <Person user={u} />
            <IconButton icon="close" size="small" title="Remove" onClick={() => toggleUser(field, u)} />
          </span>
        ))}
        <Select
          variant="chip"
          value={null}
          searchable
          options={options}
          placeholder={t("Add…")}
          aria-label={t(label)}
          onChange={(id) => {
            const user = members.find((m) => String(m.id) === id);
            if (user) toggleUser(field, user);
          }}
        />
        {field === "assignees" && self && !chosen.some((c) => c.id === self.id) ? (
          <button type="button" className={styles.link} onClick={() => toggleUser(field, self)}>
            <T>Assign to me</T>
          </button>
        ) : null}
      </div>
    </div>
  );
}

const withValue = (list: readonly string[], value: string) =>
  value && !list.includes(value) ? [value, ...list] : [...list];

export function CreatePanel() {
  const t = useTx();
  const s = useCreateMr();
  useEffect(() => {
    void initCreate();
  }, []);

  const current = useVcs((v) => v.branch?.head ?? null);
  // The chosen branches are always offered, even when the lists don't hold them.
  const sources = useMemo<SelectOption[]>(
    () =>
      withValue(s.localBranches, s.source).map((b) => ({
        value: b,
        label: b,
        verbatim: true,
        icon: b === current ? "current-branch" : "branch",
      })),
    [s.localBranches, s.source, current],
  );
  const targets = useMemo<SelectOption[]>(
    () => withValue(s.remoteBranches, s.target).map((b) => ({ value: b, label: b, verbatim: true })),
    [s.remoteBranches, s.target],
  );
  const busy = s.status.kind === "pushing" || s.status.kind === "creating";
  const push = s.source && s.sourceOnRemote !== null && needsPush(s.sourceOnRemote, s.source);
  const labelOptions: SelectOption[] = s.allLabels
    .filter((l) => !s.labels.includes(l.name))
    .map((l) => ({ value: l.name, label: l.name, verbatim: true }));
  const commitCount = s.commits.length;
  const fileCount = s.files.length;

  return (
    <div className={styles.detailsScroll}>
      <div className={styles.form}>
        <div className={styles.branches}>
          <Select
            variant="chip"
            searchable
            value={s.source || null}
            options={sources}
            onChange={(source) => setDirection({ source })}
            aria-label={t("Source branch")}
          />
          <Icon name="arrow-right" size={12} />
          <Select
            variant="chip"
            searchable
            value={s.target || null}
            options={targets}
            onChange={(target) => setDirection({ target })}
            aria-label={t("Target branch")}
          />
        </div>

        <div className={styles.statusLine}>
          {s.sourceOnRemote === null ? (
            <>
              <Spinner size={12} />
              <T>Checking the branches…</T>
            </>
          ) : s.existing ? (
            <>
              <Icon name="github-warning" size={14} />
              <span className={styles.statusText}>{t`!${s.existing.iid} is already open for this branch.`}</span>
              <button type="button" className={styles.link} onClick={() => openTab(refOf(s.existing!))}>
                <T>View</T>
              </button>
            </>
          ) : s.source === s.target ? (
            <span className={styles.warning}>
              <T>Source and target are the same branch.</T>
            </span>
          ) : !s.sourceOnRemote ? (
            <span className={styles.meta}>{t`${s.source} isn't on GitLab yet: it will be pushed first.`}</span>
          ) : (
            <span className={styles.meta}>
              {t`${commitCount} commits, ${fileCount} files changed`}
              {push ? ` · ${t("local commits will be pushed first")}` : ""}
            </span>
          )}
        </div>

        <Input
          value={s.title}
          placeholder={t("Title")}
          aria-label={t("Title")}
          onChange={(e) => updateForm({ title: e.target.value })}
        />
        <textarea
          className={styles.textarea}
          rows={8}
          value={s.description}
          placeholder={t("Description (Markdown)")}
          aria-label={t("Description")}
          onChange={(e) => updateForm({ description: e.target.value })}
        />

        <People field="reviewers" label="Reviewers" members={s.members} chosen={s.reviewers} />
        <People field="assignees" label="Assignees" members={s.members} chosen={s.assignees} />
        <div className={styles.formRow}>
          <span className={styles.formLabel}>
            <T>Labels</T>
          </span>
          <div className={styles.people}>
            {s.labels.map((l) => (
              <span key={l} className={styles.chip}>
                <span className={styles.label}>{l}</span>
                <IconButton icon="close" size="small" title="Remove" onClick={() => toggleLabel(l)} />
              </span>
            ))}
            <Select
              variant="chip"
              value={null}
              searchable
              options={labelOptions}
              placeholder={t("Add…")}
              aria-label={t("Labels")}
              onChange={toggleLabel}
            />
          </div>
        </div>

        <div className={styles.mergeOptions}>
          <Checkbox checked={s.draft} onChange={(draft) => updateForm({ draft })} label={t("Mark as draft")} />
          <Checkbox
            checked={s.removeSource}
            onChange={(removeSource) => updateForm({ removeSource })}
            label={t("Delete source branch when merged")}
          />
          <Checkbox
            checked={s.squash}
            onChange={(squash) => updateForm({ squash })}
            label={t("Squash commits when merged")}
          />
        </div>

        {s.status.kind === "error" ? <div className={styles.errorBody}>{s.status.message}</div> : null}

        <div className={styles.editorButtons}>
          {busy ? <Spinner size={14} /> : null}
          <Button variant="primary" disabled={!canCreate(s)} onClick={() => void createFromForm()}>
            {s.status.kind === "pushing"
              ? t("Pushing…")
              : s.status.kind === "creating"
                ? t("Creating…")
                : s.draft
                  ? t("Create Draft Merge Request")
                  : t("Create Merge Request")}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The list's project filter: a chip naming what the list shows (this project, N projects, all
 * projects) that opens a searchable checklist of the user's projects with "All projects" on top.
 */
import { useEffect, useRef, useState } from "react";
import { useTx } from "@/platform/i18n";
import { Checkbox, Icon, Popup, SearchField, Spinner, T } from "@/ui";
import {
  loadAvailableProjects,
  setShownProjects,
  shownProjectIds,
  toggleShownProject,
  useGlConnection,
  useMrProjects,
} from "./store";
import styles from "./MergeRequests.module.css";

export function ProjectPicker() {
  const t = useTx();
  const own = useGlConnection((s) => s.project);
  const state = useMrProjects();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) void loadAvailableProjects();
  }, [open]);

  if (!own) return null;
  const shown = shownProjectIds(state);
  const count = shown.length;
  const label = state.all
    ? t("All projects")
    : count === 1
      ? (state.available.find((p) => p.id === shown[0])?.name ?? own.pathWithNamespace.split("/").pop()!)
      : t`${count} projects`;
  const q = query.trim().toLowerCase();
  const projects = state.available.filter((p) => !q || p.path_with_namespace.toLowerCase().includes(q));

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={styles.projectChip}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          state.all
            ? t("All projects")
            : shown.map((id) => state.available.find((p) => p.id === id)?.path_with_namespace ?? id).join("\n")
        }
        onClick={() => setOpen((v) => !v)}
      >
        <span className={styles.projectChipText}>{label}</span>
        <Icon name="chevron-down" size={12} />
      </button>
      <Popup open={open} anchor={anchor} onClose={() => setOpen(false)} aria-label={t("Projects")} autoFocus>
        <div className={styles.projectPopup}>
          <SearchField
            value={query}
            onChange={setQuery}
            clearable
            placeholder={t("Search projects")}
            aria-label={t("Search projects")}
            data-autofocus
          />
          <div className={styles.projectList} role="group" aria-label={t("Projects")}>
            <Checkbox
              checked={state.all}
              onChange={(all) => setShownProjects(all ? { all: true } : { all: false, selected: [own.id] })}
              label={t("All projects")}
            />
            <div className={styles.projectSeparator} />
            {projects.map((p) => (
              <Checkbox
                key={p.id}
                checked={state.all || state.selected.includes(p.id)}
                onChange={() => toggleShownProject(p.id)}
                label={
                  <span className={styles.projectOption} title={p.path_with_namespace}>
                    {p.path_with_namespace}
                    {p.id === own.id ? (
                      <span className={styles.meta}>
                        {" "}
                        <T>(this project)</T>
                      </span>
                    ) : null}
                  </span>
                }
              />
            ))}
            {state.loading ? (
              <div className={styles.statusLine}>
                <Spinner size={12} />
                <T>Loading projects…</T>
              </div>
            ) : null}
          </div>
        </div>
      </Popup>
    </>
  );
}

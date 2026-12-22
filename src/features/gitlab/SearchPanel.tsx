/**
 * The list's search panel (WebStorm's `GitLabFiltersPanelFactory` on collaboration-tools'
 * `ReviewListSearchPanelFactory`): the search field (Enter applies the text), then the Quick Filters
 * funnel (a dot while any filter is set; Open, Includes my changes, Needs my review, Assigned to me,
 * Closed, "Clear {n} Filters") and the chips — the projects shown, State, Author, Assignee, Reviewer,
 * Label. A chip shows its name and a chevron while unset, else its value and a reset ✕; Delete /
 * Backspace resets it.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { isImeKey } from "@/platform/ime";
import { tx, txPart, useTx } from "@/platform/i18n";
import { Icon, IconButton, List, Menu, Popup, SearchField, Spinner, type MenuItem } from "@/ui";
import { api, errorMessage, type GlLabel, type GlUser } from "./api";
import { ProjectPicker } from "./ProjectPicker";
import {
  EMPTY_FILTERS,
  filterCount,
  quickFilters,
  sameFilters,
  setFilters,
  useGlConnection,
  useMrList,
  type ListFilters,
  type MemberFilter,
  type StateFilter,
} from "./store";
import styles from "./SearchPanel.module.css";

const STATES: { value: Exclude<StateFilter, null>; label: string }[] = [
  { value: "opened", label: "Open" },
  { value: "merged", label: "Merged" },
  { value: "closed", label: "Closed" },
];

function SearchText({ value, onApply }: { value: string; onApply: (text: string) => void }) {
  const t = useTx();
  const [text, setText] = useState(value);
  // Follows the search when it changes elsewhere (Quick Filters, Clear).
  const [shown, setShown] = useState(value);
  if (shown !== value) {
    setShown(value);
    setText(value);
  }
  return (
    <SearchField
      value={text}
      onChange={(v) => {
        setText(v);
        if (!v) onApply("");
      }}
      clearable
      onKeyDown={(e) => {
        if (e.key !== "Enter" || isImeKey(e.nativeEvent)) return;
        e.preventDefault();
        onApply(text.trim());
      }}
      aria-label={t("Search merge requests")}
    />
  );
}

function QuickFilterButton({ filters }: { filters: ListFilters }) {
  const username = useGlConnection((s) => s.username);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLSpanElement>(null);
  const count = filterCount(filters);
  // Keep the name already shown for the user.
  const me: MemberFilter | null = username
    ? ([filters.author, filters.assignee, filters.reviewer].find((m) => m?.username === username) ?? {
        username,
        name: username,
      })
    : null;
  const items: MenuItem[] = [
    { kind: "header", label: "Quick Filters" },
    ...(me
      ? quickFilters(me).map((q): MenuItem => ({
          id: q.id,
          label: q.title,
          checked: sameFilters(filters, q.filter),
          run: () => setFilters(q.filter),
        }))
      : []),
    { kind: "separator" },
    ...(count > 0
      ? [{ id: "clear", label: tx`Clear ${count} Filters`, verbatim: true, run: () => setFilters(EMPTY_FILTERS) }]
      : []),
  ];
  return (
    <span ref={anchor} className={styles.quickFilter}>
      <IconButton icon="filter" title="Quick Filters" pressed={open} onClick={() => setOpen((o) => !o)} />
      {count > 0 && <span className={styles.badge} aria-hidden />}
      <Menu open={open} onClose={() => setOpen(false)} anchor={anchor} items={items} aria-label="Quick Filters" />
    </span>
  );
}

function FilterChip({
  title,
  text,
  onReset,
  popup,
}: {
  title: string;
  /** The value's text; undefined while unset. */
  text: string | undefined;
  onReset: () => void;
  popup: (anchor: HTMLElement, close: () => void) => ReactNode;
}) {
  const t = useTx();
  const chip = useRef<HTMLSpanElement>(null);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const set = text !== undefined;
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      onReset();
    }
  };
  return (
    <span ref={chip} className={styles.chip} data-set={set || undefined} data-tooltip={t(title)}>
      <button
        type="button"
        className={styles.chipMain}
        aria-haspopup="dialog"
        aria-expanded={!!anchor}
        onClick={() => setAnchor(chip.current)}
        onKeyDown={onKeyDown}
      >
        <span className={styles.chipText}>{set ? text : t(title)}</span>
        {!set && <Icon name="chevron-down" size={12} className={styles.chipChevron} />}
      </button>
      {set && (
        <IconButton
          type="button"
          className={styles.chipReset}
          aria-label={t`Reset ${txPart(title)}`}
          onClick={onReset}
          onKeyDown={onKeyDown}
          tabIndex={-1}
          icon="close"
          size="small"
        />
      )}
      {anchor && popup(anchor, () => setAnchor(null))}
    </span>
  );
}

/** `ChooserPopupUtil.showChooserPopup`: a searchable list; the chosen item, or nothing when closed. */
function Chooser<T>(props: {
  anchor: HTMLElement;
  title: string;
  items: readonly T[] | null;
  error?: string | null;
  getKey: (item: T) => string;
  text: (item: T) => string;
  detail?: (item: T) => string | undefined;
  avatar?: (item: T) => string | null;
  leading?: (item: T) => ReactNode;
  done: (item: T | undefined) => void;
  searchable?: boolean;
}) {
  const t = useTx();
  const { items, text, detail } = props;
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (items ?? []).filter(
      (i) => !s || text(i).toLowerCase().includes(s) || (detail?.(i) ?? "").toLowerCase().includes(s),
    );
  }, [items, text, detail, q]);
  const current = Math.min(active, Math.max(0, shown.length - 1));
  return (
    <Popup
      open
      anchor={props.anchor}
      placement="bottom-start"
      onClose={() => props.done(undefined)}
      aria-label={t(props.title)}
      autoFocus
    >
      <div className={styles.chooser}>
        {props.searchable !== false && (
          <div className={styles.chooserSearch}>
            <SearchField
              value={q}
              onChange={(v) => {
                setQ(v);
                setActive(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const step = e.key === "ArrowDown" ? 1 : -1;
                  setActive((a) => Math.max(0, Math.min(shown.length - 1, a + step)));
                } else if (e.key === "Enter" && shown[current]) {
                  e.preventDefault();
                  props.done(shown[current]);
                }
              }}
              aria-label={t(props.title)}
              data-autofocus
            />
          </div>
        )}
        {items === null && !props.error ? (
          <div className={styles.chooserStatus}>
            <Spinner size={12} />
          </div>
        ) : props.error ? (
          <div className={styles.chooserStatus}>{props.error}</div>
        ) : (
          <List
            items={shown}
            getKey={props.getKey}
            rowHeight={28}
            activeIndex={current}
            onActiveChange={setActive}
            hoverSelects
            focusable={props.searchable === false}
            className={props.searchable === false ? undefined : styles.chooserList}
            aria-label={t(props.title)}
            onActivate={(i) => props.done(i)}
            renderItem={(i, state) => {
              const url = props.avatar?.(i);
              const more = detail?.(i);
              return (
                <div className={styles.chooserRow} data-active={state.active || undefined}>
                  {props.leading?.(i)}
                  {props.avatar &&
                    (url ? (
                      <img className={styles.chooserAvatar} src={url} alt="" />
                    ) : (
                      <span className={styles.chooserAvatar} />
                    ))}
                  <span>{text(i)}</span>
                  {more && <span className={styles.chooserDetail}>{more}</span>}
                </div>
              );
            }}
          />
        )}
      </div>
    </Popup>
  );
}

const isPerson = (u: GlUser) => !/^(project|group)_\d+_bot/.test(u.username);

/** Project members, asked once per project (a failure is asked again next time). */
const membersCache = new Map<number, Promise<GlUser[]>>();

function projectMembers(id: number): Promise<GlUser[]> {
  let p = membersCache.get(id);
  if (!p) {
    p = api.members(id).then((m) => (m ?? []).filter(isPerson).sort((a, b) => a.name.localeCompare(b.name)));
    p.catch(() => membersCache.delete(id));
    membersCache.set(id, p);
  }
  return p;
}

/** The repository project's members (`mergeRequestMembers`), loaded when a participant chooser opens. */
function useMembers(): { items: GlUser[] | null; error: string | null } {
  const id = useGlConnection((s) => s.project?.id ?? null);
  const [state, setState] = useState<{ id: number | null; items: GlUser[] | null; error: string | null }>({
    id: null,
    items: null,
    error: null,
  });
  useEffect(() => {
    if (id === null) return;
    let alive = true;
    projectMembers(id).then(
      (items) => alive && setState({ id, items, error: null }),
      (e: unknown) => alive && setState({ id, items: null, error: errorMessage(e) }),
    );
    return () => {
      alive = false;
    };
  }, [id]);
  return state.id === id ? state : { items: null, error: null };
}

const userKey = (u: GlUser) => String(u.id);
const userText = (u: GlUser) => u.username;
const userDetail = (u: GlUser) => u.name;
const userAvatar = (u: GlUser) => u.avatar_url;

function ParticipantChooser({
  anchor,
  title,
  done,
}: {
  anchor: HTMLElement;
  title: string;
  done: (m: MemberFilter | undefined) => void;
}) {
  const members = useMembers();
  return (
    <Chooser<GlUser>
      anchor={anchor}
      title={title}
      items={members.items}
      error={members.error ? tx("Failed to load data") : null}
      getKey={userKey}
      text={userText}
      detail={userDetail}
      avatar={userAvatar}
      done={(u) => done(u ? { username: u.username, name: u.name } : undefined)}
    />
  );
}

const labelKey = (l: GlLabel) => String(l.id);
const labelText = (l: GlLabel) => l.name;

function LabelChooser({ anchor, done }: { anchor: HTMLElement; done: (label: string | undefined) => void }) {
  const project = useGlConnection((s) => s.project);
  const [labels, setLabels] = useState<GlLabel[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!project) return;
    let alive = true;
    api.labels(project.id).then(
      (l) => alive && setLabels(l ?? []),
      (e: unknown) => alive && setError(errorMessage(e)),
    );
    return () => {
      alive = false;
    };
  }, [project]);
  return (
    <Chooser<GlLabel>
      anchor={anchor}
      title="Label"
      items={labels}
      error={error ? tx("Failed to load data") : null}
      getKey={labelKey}
      text={labelText}
      leading={(l) => <span className={styles.labelSwatch} style={{ background: l.color }} />}
      done={(l) => done(l?.name)}
    />
  );
}

const stateKey = (s: (typeof STATES)[number]) => s.value;
const stateLabel = (s: (typeof STATES)[number]) => tx(s.label);

export function SearchPanel() {
  const filters = useMrList((s) => s.filters);
  const state = STATES.find((x) => x.value === filters.state);
  const member = (key: "author" | "assignee" | "reviewer", title: string) => (
    <FilterChip
      title={title}
      text={filters[key]?.name}
      onReset={() => setFilters({ [key]: null })}
      popup={(anchor, close) => (
        <ParticipantChooser
          anchor={anchor}
          title={title}
          done={(m) => {
            close();
            if (m) setFilters({ [key]: m });
          }}
        />
      )}
    />
  );
  return (
    <div className={styles.search}>
      <SearchText value={filters.search} onApply={(search) => search !== filters.search && setFilters({ search })} />
      <div className={styles.filterRow}>
        <QuickFilterButton filters={filters} />
        <div className={styles.chips} role="toolbar" aria-label="Filters">
          <ProjectPicker />
          <FilterChip
            title="State"
            text={state ? stateLabel(state) : undefined}
            onReset={() => setFilters({ state: null })}
            popup={(anchor, close) => (
              <Chooser<(typeof STATES)[number]>
                anchor={anchor}
                title="State"
                items={STATES}
                searchable={false}
                getKey={stateKey}
                text={stateLabel}
                done={(s) => {
                  close();
                  if (s) setFilters({ state: s.value });
                }}
              />
            )}
          />
          {member("author", "Author")}
          {member("assignee", "Assignee")}
          {member("reviewer", "Reviewer")}
          <FilterChip
            title="Label"
            text={filters.label ?? undefined}
            onReset={() => setFilters({ label: null })}
            popup={(anchor, close) => (
              <LabelChooser
                anchor={anchor}
                done={(l) => {
                  close();
                  if (l) setFilters({ label: l });
                }}
              />
            )}
          />
        </div>
      </div>
    </div>
  );
}

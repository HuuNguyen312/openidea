/**
 * The changes tree (`GitLabMergeRequestDetailsChangesComponentFactory` →
 * `CodeReviewChangeListComponentFactory` with `CodeReviewProgressTreeModelFromDetails`): file names
 * in their VCS status colour under the repository node, grouped by directory or flat; on the right
 * the unresolved thread counter and the unread dot of files not viewed, and — for all commits —
 * the viewed checkbox on hover. Double-click / Enter opens the diff ("No changes" when empty).
 * Right-click: `GitLab.Merge.Request.Changes.Popup`.
 */
import { useMemo, useRef, useState, type MouseEvent } from "react";
import clsx from "clsx";
import { create } from "zustand";
import { useDiffSource } from "@/features/vcs/diffSource";
import { dirKeys, type FileTreeNode } from "@/features/vcs/fileTree";
import { filesUnder } from "@/features/vcs/logChanges";
import { dirName, fileCount, KIND_COLOR, renameFrom } from "@/features/vcs/model";
import { useVcs } from "@/features/vcs/store";
import { useTx } from "@/platform/i18n";
import { basename } from "@/platform/project";
import { Icon, Tree, fileIconName, showContextMenu, T, type MenuItem } from "@/ui";
import { editorService } from "@/workbench/contributions";
import type { GlCommit, GlDiffFile, GlDiscussion } from "../api";
import {
  isFileViewed,
  isLocalProject,
  openFileDiff,
  projectName,
  setFilesViewed,
  useViewed,
  type MrRef,
} from "../store";
import {
  changeKind,
  changesTree,
  progressOf,
  selectedFiles,
  unresolvedByPath,
  viewedToggleText,
  withTreeRoot,
  type ProgressState,
} from "./model";
import styles from "./Details.module.css";

type Node = FileTreeNode<GlDiffFile>;

const NONE: ReadonlySet<string> = new Set();
const GROUPING_KEY = "openidea.gitlab.changesGroupByDirectory";

const readGrouping = () => {
  try {
    return localStorage.getItem(GROUPING_KEY) !== "false";
  } catch {
    return true;
  }
};

/** View Options › Group By › Directory, shared by every merge request. */
const useGrouping = create<{ byDirectory: boolean }>(() => ({ byDirectory: readGrouping() }));

function setGroupByDirectory(byDirectory: boolean) {
  useGrouping.setState({ byDirectory });
  try {
    localStorage.setItem(GROUPING_KEY, String(byDirectory));
  } catch {
    // Kept for this session only.
  }
}

export interface ChangesTreeProps {
  mrRef: MrRef;
  files: readonly GlDiffFile[];
  /** The commit whose changes these are; null for all commits (the list with the viewed state). */
  commit: GlCommit | null;
  discussions: readonly GlDiscussion[];
}

const MENU_TAIL = (mrRef: MrRef): MenuItem[] => [
  { kind: "action", action: "gitlab.mergeRequest.refresh", arg: mrRef },
  { kind: "action", action: "gitlab.mergeRequest.openInBrowser", arg: mrRef },
  { kind: "action", action: "gitlab.mergeRequest.copyUrl", arg: mrRef },
];

export function ChangesTree({ mrRef, files, commit, discussions }: ChangesTreeProps) {
  const tx = useTx();
  const grouped = useGrouping((s) => s.byDirectory);
  const hasViewedState = commit === null;
  const viewed = useViewed(mrRef);
  const root = useVcs((s) => s.root);
  const local = isLocalProject(mrRef);
  const rootName = local ? basename(root ?? "") : projectName(mrRef.project);
  const inner = useMemo(() => changesTree(files, grouped), [files, grouped]);
  const roots = useMemo(() => {
    const r = withTreeRoot(inner, rootName);
    return r ? [r] : [];
  }, [inner, rootName]);
  const allDirs = useMemo(() => dirKeys(roots), [roots]);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(NONE);
  const expanded = useMemo(() => new Set(allDirs.filter((k) => !collapsed.has(k))), [allDirs, collapsed]);
  const setExpanded = (next: ReadonlySet<string>) => setCollapsed(new Set(allDirs.filter((k) => !next.has(k))));
  const [selection, setSelection] = useState<ReadonlySet<string>>(NONE);

  const unresolved = useMemo(() => unresolvedByPath(discussions), [discussions]);
  const leaf = (f: GlDiffFile): ProgressState => ({
    isRead: hasViewedState ? isFileViewed(viewed, f) : true,
    discussions: commit ? 0 : (unresolved.get(f.new_path) ?? 0),
  });

  // F7 walks the files in the tree's order.
  const order = useMemo(() => filesUnder(roots), [roots]);
  const openDiff = (f: GlDiffFile) =>
    void openFileDiff(mrRef, f.new_path, { files: order, preview: true, ...(commit ? { commit } : {}) });
  const jumpToSource = (f: GlDiffFile) => {
    if (root) void editorService().openFile(`${root.replace(/[\\/]+$/, "")}/${f.new_path}`, { focus: true });
  };
  const canEdit = (f: GlDiffFile) => local && !f.deleted_file;
  const toggle = (chosen: readonly GlDiffFile[]) => {
    if (!hasViewedState || !chosen.length) return;
    setFilesViewed(mrRef, chosen, !chosen.every((f) => isFileViewed(viewed, f)));
  };

  const content = useRef<HTMLDivElement>(null);
  const lead = filesUnder(roots, selection)[0] ?? order[0];
  useDiffSource(content, lead ? { show: () => openDiff(lead) } : null);

  const onContextMenu = (_node: Node | null, keys: Set<string>, e: MouseEvent) => {
    setSelection(keys);
    const chosen = selectedFiles(roots, keys);
    const first = chosen[0];
    const allViewed = chosen.every((f) => isFileViewed(viewed, f));
    const items: MenuItem[] = [
      { label: "Show Diff", icon: "diff", disabled: !first, run: () => first && openDiff(first) },
      {
        label: "Jump to Source",
        icon: "edit-source",
        disabled: !first || !canEdit(first),
        run: () => first && jumpToSource(first),
      },
      ...(hasViewedState && chosen.length
        ? [{ label: viewedToggleText(allViewed), run: () => setFilesViewed(mrRef, chosen, !allViewed) }]
        : []),
      {
        label: "View Options",
        icon: "eye",
        submenu: [
          { kind: "header", label: "Group By" },
          { label: "Directory", checked: grouped, run: () => setGroupByDirectory(!grouped) },
        ],
      },
      { kind: "separator" },
      { label: "Expand All", icon: "expand-all", run: () => setExpanded(new Set(allDirs)) },
      { label: "Collapse All", icon: "collapse-all", run: () => setExpanded(new Set()) },
      { kind: "separator" },
      ...MENU_TAIL(mrRef),
    ];
    e.stopPropagation();
    showContextMenu(e, items);
  };

  if (!files.length)
    return (
      <div className={styles.treeEmpty}>
        <T>No changes</T>
      </div>
    );

  return (
    <div ref={content} className={styles.treePane}>
      <Tree<Node>
        roots={roots}
        getKey={(n) => n.key}
        getLabel={(n) => n.name}
        getChildren={(n) => (n.file ? undefined : n.children)}
        isExpandable={(n) => !n.file}
        expanded={expanded}
        onExpandedChange={setExpanded}
        selected={selection}
        onSelectionChange={(s) => setSelection(s)}
        rowClassName={() => styles.changeRow}
        renderNode={(n, state) => (
          <ChangeRow
            node={n}
            flat={!grouped}
            progress={!n.file && state.expanded ? null : progressOf(n, leaf)}
            hasViewedState={hasViewedState}
            canEdit={!!n.file && canEdit(n.file)}
            onToggleViewed={() => n.file && toggle([n.file])}
            onEdit={() => n.file && jumpToSource(n.file)}
          />
        )}
        onActivate={(n) => n.file && openDiff(n.file)}
        onContextMenu={onContextMenu}
        speedSearch
        aria-label={tx("Changes")}
        className={styles.tree}
      />
    </div>
  );
}

function ChangeRow(props: {
  node: Node;
  flat: boolean;
  progress: ProgressState | null;
  hasViewedState: boolean;
  canEdit: boolean;
  onToggleViewed: () => void;
  onEdit: () => void;
}) {
  const { node, flat, progress } = props;
  const tx = useTx();
  const f = node.file;
  const name = f ? (
    <>
      <Icon name={fileIconName(node.name)} size={16} className={styles.fileIcon} />
      <span className={styles.fileName} style={{ color: KIND_COLOR[changeKind(f)] }}>
        {node.name}
      </span>
      {flat && dirName(f.new_path) && <span className={styles.fileDir}>{dirName(f.new_path)}</span>}
      {f.renamed_file && <span className={styles.fileDir}>{renameFrom(f.new_path, f.old_path)}</span>}
    </>
  ) : (
    <>
      <Icon name="folder" size={16} className={styles.fileIcon} />
      <span className={styles.fileName}>{node.name}</span>
      <span className={styles.fileDir}>{fileCount(node.count)}</span>
    </>
  );
  const counter = progress && progress.discussions > 0 && (
    <span className={styles.counter}>
      <Icon name={progress.isRead ? "review-comment" : "review-comment-unread"} size={16} />
      {progress.discussions}
    </span>
  );
  const toggleable = !!f && props.hasViewedState;
  const checkbox = toggleable && progress && (
    <span
      role="checkbox"
      aria-checked={progress.isRead}
      aria-label={tx(progress.isRead ? "Mark as Not Viewed" : "Mark as Viewed")}
      className={clsx(styles.viewedBox, progress.isRead && styles.viewedChecked)}
      onClick={(e) => {
        e.stopPropagation();
        props.onToggleViewed();
      }}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {progress.isRead && <Icon name="check" size={12} />}
    </span>
  );
  const dot = progress && !progress.isRead && <Icon name="review-file-unread" size={16} />;
  return (
    <span
      className={styles.fileRow}
      title={f ? (f.renamed_file ? `${f.old_path} → ${f.new_path}` : f.new_path) : undefined}
    >
      {name}
      {progress && (
        <span className={styles.progress}>
          {props.canEdit ? (
            <>
              <span className={styles.noHover}>{counter}</span>
              <span
                className={clsx(styles.onHover, styles.editSource)}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onEdit();
                }}
                onDoubleClick={(e) => e.stopPropagation()}
              >
                <Icon name="edit-source" size={16} />
              </span>
            </>
          ) : (
            counter
          )}
          {(counter || checkbox || dot) && (
            <span className={styles.readSlot}>
              {toggleable && progress.isRead ? (
                checkbox
              ) : (
                <>
                  {dot && <span className={toggleable ? styles.noHover : undefined}>{dot}</span>}
                  {toggleable && <span className={styles.onHover}>{checkbox}</span>}
                </>
              )}
            </span>
          )}
        </span>
      )}
    </span>
  );
}

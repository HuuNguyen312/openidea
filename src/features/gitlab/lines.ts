/**
 * Line bookkeeping for reviewing a merge request in an editor:
 *
 * - `parseUnifiedDiff` reads a file's GitLab diff: the commentable lines of its new side (every
 *   line of a hunk, as GitLab lets you comment on context lines too) and, for each of them, the
 *   old line it matches (null for an added line) — a context line's comment needs both.
 * - `toDoc` / `fromDoc` carry lines between the merge request's head text and the document as
 *   edited locally, through the hunks of their diff (`vcsDiffHunks`).
 *
 * Lines are 0-based throughout; GitLab's are 1-based.
 */

export interface LineRange {
  start: number;
  /** Exclusive. */
  end: number;
}

export interface FileHunks {
  /** New-side lines inside the diff's hunks, as half-open ranges. */
  commentable: LineRange[];
  /** New-side line → its old-side line (null: added), for lines inside hunks. */
  newToOld: Map<number, number | null>;
  /** Old-side lines inside the diff's hunks (the left pane's commentable lines). */
  oldCommentable: LineRange[];
  /** Old-side line → its new-side line (null: removed), for lines inside hunks. */
  oldToNew: Map<number, number | null>;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

export function parseUnifiedDiff(diff: string | null | undefined): FileHunks {
  const commentable: LineRange[] = [];
  const newToOld = new Map<number, number | null>();
  const oldCommentable: LineRange[] = [];
  const oldToNew = new Map<number, number | null>();
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;
  for (const text of (diff ?? "").split("\n")) {
    const m = HUNK.exec(text);
    if (m) {
      oldLine = Number(m[1]) - 1;
      newLine = Number(m[3]) - 1;
      const oldCount = m[2] === undefined ? 1 : Number(m[2]);
      const count = m[4] === undefined ? 1 : Number(m[4]);
      if (count > 0) commentable.push({ start: newLine, end: newLine + count });
      if (oldCount > 0) oldCommentable.push({ start: oldLine, end: oldLine + oldCount });
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    const kind = text[0];
    if (kind === "+") {
      newToOld.set(newLine, null);
      newLine++;
    } else if (kind === "-") {
      oldToNew.set(oldLine, null);
      oldLine++;
    } else if (kind === " ") {
      newToOld.set(newLine, oldLine);
      oldToNew.set(oldLine, newLine);
      newLine++;
      oldLine++;
    }
    // "\ No newline at end of file" and anything else: no line.
  }
  return { commentable: merge(commentable), newToOld, oldCommentable: merge(oldCommentable), oldToNew };
}

function merge(ranges: LineRange[]): LineRange[] {
  const sorted = [...ranges].sort((a, b) => a.start - b.start);
  const out: LineRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}

/** A change between the head text (1) and the document (2). */
export interface Change {
  start1: number;
  end1: number;
  start2: number;
  end2: number;
}

export function changesFromHunks(
  hunks: readonly { start: number; lines: number; oldStart: number; oldLines: number }[],
): Change[] {
  return hunks
    .map((h) => ({ start1: h.oldStart, end1: h.oldStart + h.oldLines, start2: h.start, end2: h.start + h.lines }))
    .sort((a, b) => a.start1 - b.start1);
}

/** `line` of the head text in the document; a line changed locally goes to the change's last line. */
export function toDoc(changes: readonly Change[], line: number): number {
  let result = line;
  for (const c of changes) {
    if (line >= c.start1 && line < c.end1) return Math.max(0, c.end2 - 1);
    if (c.end1 > line) return result;
    result += c.end2 - c.start2 - (c.end1 - c.start1);
  }
  return result;
}

/** `line` of the document in the head text; null when it was added or changed locally. */
export function fromDoc(changes: readonly Change[], line: number): number | null {
  let result = line;
  for (const c of changes) {
    if (line >= c.start2 && line < c.end2) return null;
    if (c.end2 > line) return result;
    result += c.end1 - c.start1 - (c.end2 - c.start2);
  }
  return result;
}

/** `ranges` of the head text in the document (each end mapped on its own; empty results dropped). */
export function rangesToDoc(changes: readonly Change[], ranges: readonly LineRange[]): LineRange[] {
  if (!changes.length) return ranges.map((r) => ({ ...r }));
  const out: LineRange[] = [];
  for (const r of ranges) {
    const start = toDoc(changes, r.start);
    const end = toDoc(changes, r.end - 1) + 1;
    if (end > start) out.push({ start, end });
  }
  return merge(out);
}

export interface HunkLine {
  kind: "add" | "del" | "context";
  /** The line numbers on both sides (old:new), unique in the hunk. */
  key: string;
  text: string;
}

/**
 * The diff lines a thread is on, as the timeline shows them (`GitLabDiscussionDiffViewModel`): the
 * thread's line (1-based, on the new side unless `side` is "old") and up to `before` lines above it
 * within its hunk. Empty when the diff doesn't hold the line.
 */
export function hunkAround(diff: string | null | undefined, side: "new" | "old", line: number, before = 3): HunkLine[] {
  if (!diff) return [];
  let oldLine = 0;
  let newLine = 0;
  let hunk: HunkLine[] = [];
  for (const raw of diff.split("\n")) {
    const m = HUNK.exec(raw);
    if (m) {
      oldLine = Number(m[1]);
      newLine = Number(m[3]);
      hunk = [];
      continue;
    }
    if (raw.startsWith("\\")) continue;
    const kind = raw.startsWith("+") ? "add" : raw.startsWith("-") ? "del" : "context";
    hunk.push({ kind, text: raw.slice(1), key: `${oldLine}:${newLine}:${kind}` });
    const hit = side === "new" ? kind !== "del" && newLine === line : kind !== "add" && oldLine === line;
    if (hit) return hunk.slice(-(before + 1));
    if (kind !== "add") oldLine++;
    if (kind !== "del") newLine++;
  }
  return [];
}

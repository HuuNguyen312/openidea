import { describe, expect, it } from "vitest";
import { changesFromHunks, fromDoc, parseUnifiedDiff, rangesToDoc, toDoc } from "./lines";

const DIFF = [
  "@@ -10,4 +10,5 @@ function a() {",
  " ctx10",
  "-old11",
  "+new11",
  "+new12",
  " ctx13",
  " ctx14",
  "@@ -30,2 +31,1 @@",
  "-gone30",
  " ctx31",
  "\\ No newline at end of file",
].join("\n");

describe("parseUnifiedDiff", () => {
  it("lists every hunk line of the new side as commentable", () => {
    expect(parseUnifiedDiff(DIFF).commentable).toEqual([
      { start: 9, end: 14 },
      { start: 30, end: 31 },
    ]);
  });

  it("pairs context lines with their old line and marks added ones", () => {
    const { newToOld } = parseUnifiedDiff(DIFF);
    expect(newToOld.get(9)).toBe(9);
    expect(newToOld.get(10)).toBeNull();
    expect(newToOld.get(11)).toBeNull();
    expect(newToOld.get(12)).toBe(11);
    expect(newToOld.get(13)).toBe(12);
    expect(newToOld.get(30)).toBe(30);
    expect(newToOld.has(31)).toBe(false);
  });

  it("lists the old side's hunk lines and pairs removed and context lines", () => {
    const { oldCommentable, oldToNew } = parseUnifiedDiff(DIFF);
    expect(oldCommentable).toEqual([
      { start: 9, end: 13 },
      { start: 29, end: 31 },
    ]);
    expect(oldToNew.get(9)).toBe(9);
    expect(oldToNew.get(10)).toBeNull();
    expect(oldToNew.get(11)).toBe(12);
    expect(oldToNew.get(29)).toBeNull();
    expect(oldToNew.get(30)).toBe(30);
  });

  it("reads a new file's single-line hunk and nothing from an empty diff", () => {
    expect(parseUnifiedDiff("@@ -0,0 +1 @@\n+only").commentable).toEqual([{ start: 0, end: 1 }]);
    expect(parseUnifiedDiff(null)).toEqual({
      commentable: [],
      newToOld: new Map(),
      oldCommentable: [],
      oldToNew: new Map(),
    });
  });
});

describe("head ↔ document lines", () => {
  // Two lines inserted locally after head line 4 (document lines 5–6), head line 9 changed (document 11).
  const changes = changesFromHunks([
    { start: 5, lines: 2, oldStart: 5, oldLines: 0 },
    { start: 11, lines: 1, oldStart: 9, oldLines: 1 },
  ]);

  it("carries head lines into the document", () => {
    expect(toDoc(changes, 3)).toBe(3);
    expect(toDoc(changes, 5)).toBe(7);
    expect(toDoc(changes, 9)).toBe(11);
    expect(toDoc(changes, 12)).toBe(14);
    expect(toDoc([], 7)).toBe(7);
  });

  it("carries document lines back, except those changed locally", () => {
    expect(fromDoc(changes, 3)).toBe(3);
    expect(fromDoc(changes, 5)).toBeNull();
    expect(fromDoc(changes, 7)).toBe(5);
    expect(fromDoc(changes, 11)).toBeNull();
    expect(fromDoc(changes, 14)).toBe(12);
  });

  it("maps commentable ranges into the document", () => {
    expect(rangesToDoc(changes, [{ start: 2, end: 7 }])).toEqual([{ start: 2, end: 9 }]);
    expect(rangesToDoc([], [{ start: 1, end: 3 }])).toEqual([{ start: 1, end: 3 }]);
  });
});

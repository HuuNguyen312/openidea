import { describe, expect, it } from "vitest";
import { draftTitle, parseRest, query } from "./api";
import { discussionLocation, notePosition } from "./diffReview";
import { canCreate, defaultTitle, isPerson, titleFromBranch, useCreateMr } from "./create";
import { repositoryPath } from "./reviewMode";
import { mergeItems, mrKey, parseMrKey, refOf, shownProjectIds, useGlConnection } from "./store";
import type { GlProject } from "@/platform/ipc";
import { mergeBlocker } from "./ui";
import type { GlDiscussion, GlMergeRequest } from "./api";

describe("parseRest", () => {
  it("reads one body, nothing, or concatenated pages", () => {
    expect(parseRest<{ a: number }>('{"a":1}')).toEqual({ a: 1 });
    expect(parseRest("  ")).toBeNull();
    expect(parseRest<number[]>("[1,2]\n[3]\n[4,5]")).toEqual([1, 2, 3, 4, 5]);
  });
});

describe("query", () => {
  it("drops empty values and encodes the rest", () => {
    expect(query({ state: "opened", search: "a b", labels: "", reviewer: null, page: 2 })).toBe(
      "?state=opened&search=a%20b&page=2",
    );
    expect(query({ x: undefined })).toBe("");
  });
});

describe("draftTitle", () => {
  it("adds and removes GitLab's draft prefixes", () => {
    expect(draftTitle("Fix it", true)).toBe("Draft: Fix it");
    expect(draftTitle("Draft: Fix it", false)).toBe("Fix it");
    expect(draftTitle("[WIP] Fix it", false)).toBe("Fix it");
    expect(draftTitle("Draft: Fix it", true)).toBe("Draft: Fix it");
  });
});

describe("mergeBlocker", () => {
  const mr = (patch: Partial<GlMergeRequest>) => ({ has_conflicts: false, ...patch }) as GlMergeRequest;
  it("explains what blocks the merge", () => {
    expect(mergeBlocker(mr({ detailed_merge_status: "mergeable" }))).toBeNull();
    expect(mergeBlocker(mr({ has_conflicts: true }))).toMatch(/conflicts/);
    expect(mergeBlocker(mr({ detailed_merge_status: "not_approved" }))).toMatch(/Approvals/);
    expect(mergeBlocker(mr({ detailed_merge_status: "some_new_state" }))).toBe("some new state");
  });
});

describe("diff review positions", () => {
  const refs = { base_sha: "b", start_sha: "s", head_sha: "h" };
  const file = { new_path: "src/a.ts", old_path: "src/old.ts" };
  const diff = ["@@ -10,4 +10,5 @@", " ctx10", "-old11", "+new11", "+new12", " ctx13", " ctx14"].join("\n");

  it("puts both lines on an unchanged line and one on an added or removed one, 1-based", () => {
    expect(notePosition("right", 9, diff, refs, file)).toEqual({
      base_sha: "b",
      start_sha: "s",
      head_sha: "h",
      position_type: "text",
      old_path: "src/old.ts",
      new_path: "src/a.ts",
      old_line: 10,
      new_line: 10,
    });
    const added = notePosition("right", 10, diff, refs, file);
    expect([added.old_line, added.new_line]).toEqual([null, 11]);
    const removed = notePosition("left", 10, diff, refs, file);
    expect([removed.old_line, removed.new_line]).toEqual([11, null]);
  });

  it("shows a thread on the new side unless it is on a removed line", () => {
    const at = (position: object) =>
      discussionLocation(
        { id: "d", individual_note: false, notes: [{ system: false, position } as GlDiscussion["notes"][number]] },
        file,
      );
    expect(at({ new_path: "src/a.ts", old_path: "src/old.ts", new_line: 10, old_line: 10 })).toEqual({
      side: "right",
      line: 9,
    });
    expect(at({ new_path: "src/a.ts", old_path: "src/old.ts", new_line: null, old_line: 11 })).toEqual({
      side: "left",
      line: 10,
    });
    expect(at({ new_path: "other.ts", old_path: "other.ts", new_line: 1, old_line: null })).toBeNull();
  });
});

describe("create merge request", () => {
  it("words a branch name as GitLab does and prefers the only commit's subject", () => {
    expect(titleFromBranch("feature/heyyo-4317_connect-disable")).toBe("Feature/heyyo 4317 connect disable");
    expect(titleFromBranch("")).toBe("");
    const commit = (title: string) => ({ id: title, short_id: title, title, author_name: "a", created_at: "" });
    expect(defaultTitle("fix-login", [commit("Fix the login page")])).toBe("Fix the login page");
    expect(defaultTitle("fix-login", [commit("a"), commit("b")])).toBe("Fix login");
  });

  it("only allows creating a complete, new merge request between two branches", () => {
    const base = {
      ...useCreateMr.getInitialState(),
      source: "fix",
      target: "main",
      title: "Fix",
      sourceOnRemote: true,
    };
    expect(canCreate(base)).toBe(true);
    expect(canCreate({ ...base, target: "fix" })).toBe(false);
    expect(canCreate({ ...base, title: "  " })).toBe(false);
    expect(canCreate({ ...base, sourceOnRemote: null })).toBe(false);
    expect(canCreate({ ...base, existing: { iid: 3 } as GlMergeRequest })).toBe(false);
    expect(canCreate({ ...base, status: { kind: "pushing" } })).toBe(false);
    expect(canCreate({ ...base, status: { kind: "error", message: "x" } })).toBe(true);
  });
});

describe("repositoryPath", () => {
  it("makes editor paths relative to the repository, on Windows case-insensitively", () => {
    expect(repositoryPath("C:/work/app/src/a.ts", "c:/Work/app")).toBe("src/a.ts");
    expect(repositoryPath(String.raw`C:\work\app\src\a.ts`, "C:/work/app/")).toBe("src/a.ts");
    expect(repositoryPath("/home/me/app/src/a.ts", "/home/me/app")).toBe("src/a.ts");
    expect(repositoryPath("/home/me/APP/src/a.ts", "/home/me/app")).toBeNull();
    expect(repositoryPath("/home/me/app2/a.ts", "/home/me/app")).toBeNull();
    expect(repositoryPath("/x/a.ts", null)).toBeNull();
  });
});

describe("isPerson", () => {
  const user = (username: string, extra = {}) => ({ id: 1, username, name: username, avatar_url: null, ...extra });
  it("leaves out blocked users and access-token bots", () => {
    expect(isPerson(user("huunn.vn"))).toBe(true);
    expect(isPerson(user("project_64607214_bot_fb86e74d"))).toBe(false);
    expect(isPerson(user("group_12_bot_ab"))).toBe(false);
    expect(isPerson(user("ci", { bot: true }))).toBe(false);
    expect(isPerson(user("old", { state: "blocked" }))).toBe(false);
  });
});

describe("several projects", () => {
  const mr = (project_id: number, iid: number, updated_at: string) =>
    ({ project_id, iid, updated_at }) as GlMergeRequest;

  it("identifies a merge request by project and iid", () => {
    expect(mrKey({ project: 7, iid: 12 })).toBe("7!12");
    expect(parseMrKey("7!12")).toEqual({ project: 7, iid: 12 });
    expect(parseMrKey("list")).toBeNull();
    expect(parseMrKey("create")).toBeNull();
  });

  it("interleaves projects newest first and keeps the same iid of two projects apart", () => {
    const merged = mergeItems(
      [mr(1, 5, "2026-12-20T10:00:00Z"), mr(1, 4, "2026-12-18T10:00:00Z")],
      [mr(2, 5, "2026-12-19T10:00:00Z"), mr(1, 5, "2026-12-20T10:00:00Z")],
    );
    expect(merged.map((m) => mrKey(refOf(m)))).toEqual(["1!5", "2!5", "1!4"]);
  });

  it("shows the repository's project by default, the chosen ones, or all", () => {
    useGlConnection.setState({ project: { id: 1 } as GlProject });
    const available = [1, 2, 3].map((id) => ({ id, name: `p${id}`, path_with_namespace: `g/p${id}`, web_url: "" }));
    expect(shownProjectIds({ available, selected: [], all: false, loading: false })).toEqual([1]);
    expect(shownProjectIds({ available, selected: [2, 3], all: false, loading: false })).toEqual([2, 3]);
    expect(shownProjectIds({ available, selected: [2], all: true, loading: false })).toEqual([1, 2, 3]);
    useGlConnection.setState({ project: null });
  });
});

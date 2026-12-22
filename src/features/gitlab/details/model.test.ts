import { describe, expect, it } from "vitest";
import type { GlApprovals, GlJob, GlMergeRequest, GlUser } from "../api";
import { hunkAround } from "../lines";
import {
  ciSummary,
  hasConflicts,
  openedActions,
  overallReviewState,
  reviewRequestState,
  reviewRole,
  reviewersStates,
} from "./model";

const user = (id: number, username: string): GlUser => ({ id, username, name: username, avatar_url: null });
const approvals = (patch: Partial<GlApprovals> = {}): GlApprovals => ({
  approved: false,
  approved_by: [],
  user_has_approved: false,
  user_can_approve: true,
  ...patch,
});
const job = (status: string, allow_failure = false): GlJob => ({
  id: 1,
  name: "j",
  status,
  allow_failure,
  web_url: "",
});

describe("review flow (GitLabMergeRequestReviewFlowViewModel)", () => {
  const mr = { author: user(1, "me"), reviewers: [user(2, "rev")], state: "opened", draft: false } as GlMergeRequest;

  it("tags drafts, closed and merged merge requests", () => {
    expect(reviewRequestState(mr)).toBe("OPENED");
    expect(reviewRequestState({ ...mr, draft: true })).toBe("DRAFT");
    expect(reviewRequestState({ ...mr, state: "merged" })).toBe("MERGED");
    expect(reviewRequestState({ ...mr, state: "closed" })).toBe("CLOSED");
  });

  it("is the author's, a reviewer's or a guest's", () => {
    expect(reviewRole(mr, "me")).toBe("AUTHOR");
    expect(reviewRole(mr, "rev")).toBe("REVIEWER");
    expect(reviewRole(mr, "other")).toBe("GUEST");
  });

  it("reads each reviewer's state and the overall one", () => {
    const reviewed = reviewersStates(mr, [{ user: user(2, "rev"), state: "reviewed" }], approvals());
    expect(reviewed[0]!.state).toBe("WAIT_FOR_UPDATES");
    expect(overallReviewState(reviewed, approvals())).toBe("WAIT_FOR_UPDATES");
    const approved = approvals({ approved: true, approved_by: [{ user: user(2, "rev") }] });
    expect(reviewersStates(mr, null, approved)[0]!.state).toBe("ACCEPTED");
    expect(overallReviewState([], approved)).toBe("ACCEPTED");
    expect(overallReviewState(reviewersStates(mr, null, null), null)).toBe("NEED_REVIEW");
  });

  it("offers the author Request Review…, Re-request Review… or Merge… with the matching ⋯ menu", () => {
    const waiting = [{ user: user(2, "rev"), state: "NEED_REVIEW" as const }];
    const reviewed = [{ user: user(2, "rev"), state: "WAIT_FOR_UPDATES" as const }];
    expect(openedActions("AUTHOR", "NEED_REVIEW", waiting)).toMatchObject({
      requestReview: true,
      reRequestReview: false,
      merge: false,
      more: ["merge", "rebase", "close"],
    });
    expect(openedActions("AUTHOR", "WAIT_FOR_UPDATES", reviewed)).toMatchObject({
      requestReview: false,
      reRequestReview: true,
    });
    expect(openedActions("AUTHOR", "ACCEPTED", reviewed)).toMatchObject({
      merge: true,
      more: ["requestReview", "rebase", "close"],
    });
    expect(openedActions("REVIEWER", "NEED_REVIEW", waiting)).toMatchObject({
      submitReview: true,
      more: ["requestReview", "merge", "rebase", "close"],
    });
    expect(openedActions("GUEST", "NEED_REVIEW", waiting).setMyselfAsReviewer).toBe(true);
  });
});

describe("statuses", () => {
  it("summarises the pipeline's jobs as WebStorm does", () => {
    expect(ciSummary([])).toBeNull();
    expect(ciSummary([job("success"), job("failed", true)])!.text).toBe("All required checks have passed");
    expect(ciSummary([job("running"), job("failed")])!.text).toBe("Checks in progress, and some already failed…");
    expect(ciSummary([job("pending")])!.text).toBe("Checks in progress…");
    expect(ciSummary([job("canceled")])!.text).toBe("Checks failed");
  });

  it("tells conflicts, none, and still checking apart", () => {
    expect(hasConflicts({ has_conflicts: true })).toBe(true);
    expect(hasConflicts({ has_conflicts: false, detailed_merge_status: "checking" })).toBeNull();
    expect(hasConflicts({ has_conflicts: false, detailed_merge_status: "mergeable" })).toBe(false);
  });
});

describe("hunkAround", () => {
  const diff = "@@ -1,4 +1,5 @@\n a\n-b\n+B\n+C\n c\n d\n";
  it("returns the thread's line with the lines above it in its hunk", () => {
    expect(hunkAround(diff, "new", 3).map((l) => `${l.kind}:${l.text}`)).toEqual([
      "context:a",
      "del:b",
      "add:B",
      "add:C",
    ]);
    expect(hunkAround(diff, "old", 2).map((l) => l.text)).toEqual(["a", "b"]);
    expect(hunkAround(diff, "new", 99)).toEqual([]);
  });
});

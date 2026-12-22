/**
 * GitLab merge requests, modelled on IntelliJ's GitLab plugin: the Merge Requests tool
 * window (list, `!N` details tabs with approvals, merge, threads, changes) and review in
 * the diff viewer. GitLab is reached through the `glab` CLI (`glab auth login`), so
 * self-managed instances work as glab is configured for them.
 */
import { registerActions, type Action } from "@/platform/actions";
import { writeClipboardText } from "@/platform/clipboard";
import { setContext } from "@/platform/context";
import { whileGitEnabled } from "@/platform/gitEnabled";
import { openExternalUrl } from "@/platform/openUrl";
import { useProject } from "@/platform/project";
import { lazyComponent } from "@/ui";
import { registerEditorKind, registerToolWindow, toolWindowService } from "@/workbench/contributions";
import { activateDiffReview } from "./diffReview";
import { TIMELINE_KIND, openTimeline, timelineTitle } from "./timeline/input";
import { activateReviewMode } from "./reviewMode";
import {
  asRef,
  cachedMergeRequest,
  checkoutMergeRequest,
  contextMergeRequest,
  isLocalProject,
  loadDetails,
  openCreateTab,
  openTab,
  refreshConnection,
  reloadList,
  resetAll,
  useGlConnection,
  type MrRef,
} from "./store";

const WINDOW = "mergeRequests";
const WHEN = "projectOpen";
const CONNECTED = "projectOpen && gitlabConnected";

const lazyView = (name: "MergeRequestsToolWindow" | "MergeRequestsTabs" | "MergeRequestsHeaderActions") =>
  lazyComponent<{ id: string }>(() => import("./MergeRequestsToolWindow").then((m) => m[name]));

/** The merge request an action applies to: its argument (a ref, or an iid of this project), else the tool window's. */
const target = (arg: unknown): MrRef | null => asRef(arg) ?? contextMergeRequest();

async function mrUrl(ref: MrRef): Promise<string | null> {
  if (!cachedMergeRequest(ref)) await loadDetails(ref);
  return cachedMergeRequest(ref)?.web_url ?? null;
}

function showWindow() {
  toolWindowService().show(WINDOW, true);
}

function actions(): Action[] {
  return [
    {
      id: "gitlab.mergeRequests",
      title: "View Merge Requests",
      category: "GitLab",
      icon: "toolwindow-pull-requests",
      keywords: ["gitlab", "mr", "merge request", "review", "code review"],
      when: WHEN,
      run: () => showWindow(),
    },
    {
      id: "gitlab.createMergeRequest",
      title: "Create Merge Request…",
      category: "GitLab",
      icon: "plus",
      keywords: ["gitlab", "mr", "new merge request", "open merge request", "pull request"],
      when: WHEN,
      run: () => {
        showWindow();
        openCreateTab();
      },
    },
    {
      id: "gitlab.refresh",
      title: "Refresh List",
      category: "GitLab",
      icon: "refresh",
      keywords: ["refresh list", "reload"],
      when: WHEN,
      run: async () => {
        await refreshConnection();
        if (!useGlConnection.getState().project) return;
        const active = contextMergeRequest();
        await Promise.all([reloadList(), active !== null ? loadDetails(active) : null]);
      },
    },
    {
      id: "gitlab.openInBrowser",
      title: "Open on GitLab",
      category: "GitLab",
      icon: "external-link",
      when: CONNECTED,
      run: async () => {
        const ref = contextMergeRequest();
        const url = ref !== null ? await mrUrl(ref) : useGlConnection.getState().project?.webUrl;
        if (url) await openExternalUrl(url);
      },
    },
    {
      id: "gitlab.openUrl",
      title: "Open GitLab Link",
      category: "GitLab",
      hidden: true,
      when: WHEN,
      run: ({ arg }) => (typeof arg === "string" && /^https?:/i.test(arg) ? openExternalUrl(arg) : undefined),
    },
    {
      id: "gitlab.mergeRequest.refresh",
      title: "Refresh Merge Request",
      category: "GitLab",
      icon: "refresh",
      when: CONNECTED,
      run: async ({ arg }) => {
        const ref = target(arg);
        if (ref !== null) await loadDetails(ref);
      },
    },
    {
      id: "gitlab.mergeRequest.timeline",
      title: "View Timeline",
      category: "GitLab",
      when: CONNECTED,
      run: async ({ arg }) => {
        const ref = target(arg);
        if (ref !== null) await openTimeline(ref);
      },
    },
    {
      id: "gitlab.mergeRequest.show",
      title: "Show Merge Request",
      description: "Show merge request details",
      category: "GitLab",
      when: CONNECTED,
      run: ({ arg }) => {
        const ref = target(arg);
        if (ref === null) return;
        showWindow();
        openTab(ref);
      },
    },
    {
      id: "gitlab.mergeRequest.checkoutBranch",
      title: "Checkout Branch",
      description: "Fetch and checkout the merge request branch",
      category: "GitLab",
      icon: "branch",
      when: CONNECTED,
      // Only the repository's own project has a local clone to check out in.
      enabled: ({ arg }) => {
        const ref = target(arg);
        return ref === null || isLocalProject(ref);
      },
      run: async ({ arg }) => {
        const ref = target(arg);
        if (ref !== null) await checkoutMergeRequest(ref);
      },
    },
    {
      id: "gitlab.mergeRequest.openInBrowser",
      title: "View Merge Request in Browser",
      category: "GitLab",
      icon: "external-link",
      when: CONNECTED,
      run: async ({ arg }) => {
        const ref = target(arg);
        const url = ref !== null ? await mrUrl(ref) : null;
        if (url) await openExternalUrl(url);
      },
    },
    {
      id: "gitlab.mergeRequest.copyUrl",
      title: "Copy Merge Request URL",
      category: "GitLab",
      icon: "copy",
      when: CONNECTED,
      run: async ({ arg }) => {
        const ref = target(arg);
        const url = ref !== null ? await mrUrl(ref) : null;
        if (url) await writeClipboardText(url);
      },
    },
  ];
}

export function activate(): () => void {
  setContext("gitlabConnected", false);
  const disposers = [
    whileGitEnabled(() => {
      const git = [
        registerToolWindow({
          id: WINDOW,
          title: "Merge Requests",
          icon: "toolwindow-pull-requests",
          anchor: "left",
          order: 4,
          stripe: "onUse",
          component: lazyView("MergeRequestsToolWindow"),
          headerContent: lazyView("MergeRequestsTabs"),
          headerActions: lazyView("MergeRequestsHeaderActions"),
        }),
        registerActions(actions()),
        registerEditorKind({
          kind: TIMELINE_KIND,
          component: lazyComponent(() => import("./timeline/TimelineEditor").then((m) => m.TimelineEditor)),
          title: timelineTitle,
          icon: () => "github-timeline",
        }),
        activateDiffReview(),
        activateReviewMode(),
      ];
      return () => {
        git.reverse().forEach((d) => d());
        resetAll();
      };
    }),
    useProject.subscribe((s, prev) => {
      if (s.project?.root !== prev.project?.root) resetAll();
    }),
  ];
  return () => disposers.reverse().forEach((d) => d());
}

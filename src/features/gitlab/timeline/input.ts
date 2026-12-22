/**
 * The merge request timeline editor tab (WebStorm's `GitLabMergeRequestTimelineFile`): its input and
 * title, "Timeline for !N" (`merge.request.timeline.file.name`).
 */
import { tx } from "@/platform/i18n";
import { editorService, type EditorInput } from "@/workbench/contributions";
import { mrKey, type MrRef } from "../store";

export const TIMELINE_KIND = "gitlab.timeline";

export function timelineInput(ref: MrRef): EditorInput {
  return { kind: TIMELINE_KIND, key: `${TIMELINE_KIND}:${mrKey(ref)}`, data: { ...ref } };
}

/** The tab's merge request, or null for another kind of input. */
export function timelineRef(input: EditorInput | null | undefined): MrRef | null {
  if (input?.kind !== TIMELINE_KIND) return null;
  const d = input.data as Partial<MrRef> | undefined;
  return d && typeof d.project === "number" && typeof d.iid === "number" ? { project: d.project, iid: d.iid } : null;
}

export function timelineTitle(input: EditorInput): string {
  const iid = timelineRef(input)?.iid ?? "?";
  return tx`Timeline for !${iid}`;
}

/** "View Timeline". */
export async function openTimeline(ref: MrRef, opts: { focus?: boolean } = {}): Promise<void> {
  await editorService().openInput(timelineInput(ref), { focus: opts.focus ?? true });
}

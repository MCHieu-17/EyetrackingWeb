import type { GazeBatchLayout } from "@/lib/api/student";
import { apiFetch } from "./client";

type AoiKind =
  | "text"
  | "image"
  | "table"
  | "drawing"
  | "custom"
  | "ui"
  | "system";

export interface AoiDefinition {
  id: string;
  code: string;
  name: string;
  label?: string | null;
  parentId: string | null;
  geometry: Record<string, unknown>;
  isContainer: boolean;
  kind: AoiKind;
  isActive: boolean;
}

export interface AoiCollection {
  id: string;
  scope: "slide" | "ui";
  slideId: string | null;
  uiSchema: string | null;
  definitions: AoiDefinition[];
}

export interface AoiDefinitionInput {
  code: string;
  name: string;
  label?: string | null;
  parentId?: string | null;
  geometry: Record<string, unknown>;
  isContainer?: boolean;
  kind?: AoiKind;
  isActive?: boolean;
}

interface AoiSaveInput {
  definitions: AoiDefinitionInput[];
}

export interface AoiUiComponent {
  code: string;
  name: string;
}

export interface AoiRect {
  code: string;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
}

interface ContentPresentation {
  id: string;
  sessionId: string;
  slideId: string | null;
  surface: "lesson" | "quiz";
  sequenceNo: number;
  startedAt: string;
}

export function fetchAois(params: {
  slideId?: string;
  uiSchema?: string;
} = {}): Promise<AoiCollection[]> {
  return apiFetch<AoiCollection[]>("/api/aois", { params });
}

export function saveSlideAois(
  slideId: string,
  input: AoiSaveInput,
): Promise<AoiCollection> {
  return apiFetch<AoiCollection>(`/api/aois/slides/${slideId}`, {
    method: "PUT",
    body: input,
  });
}

export function generateUiAois(
  uiSchema: string,
  components: AoiUiComponent[],
  merge = true,
): Promise<AoiCollection> {
  return apiFetch<AoiCollection>(`/api/aois/ui/${uiSchema}/generate`, {
    method: "POST",
    body: { components, merge },
    timeoutMs: 120_000,
  });
}

export function saveUiAois(
  uiSchema: string,
  input: AoiSaveInput,
): Promise<AoiCollection> {
  return apiFetch<AoiCollection>(`/api/aois/ui/${uiSchema}`, {
    method: "PUT",
    body: input,
  });
}

export function rebuildAoiHits(input: {
  courseId: string;
  lessonId?: string;
}): Promise<{ ok: boolean; runs: number; completed: number; failed: number }> {
  return apiFetch("/api/aoi/rebuild", {
    method: "POST",
    body: { courseId: input.courseId, lessonId: input.lessonId },
    timeoutMs: 120_000,
  });
}

export function createPresentation(
  sessionId: string,
  input: {
    slideId?: string | null;
    surface: "lesson" | "quiz";
    sequenceNo: number;
    /** UUID sinh mỗi lần vào slide; retry cùng UUID là idempotent. */
    clientPresentationId?: string;
    /** Thời điểm slide trở thành context hiện tại. */
    enteredAt?: string;
  },
): Promise<ContentPresentation> {
  return apiFetch<ContentPresentation>(
    `/api/learning-sessions/${sessionId}/presentations`,
    { method: "POST", body: input },
  );
}

export function savePresentationLayout(
  presentationId: string,
  layout: GazeBatchLayout,
): Promise<{ id: string }> {
  return apiFetch(`/api/presentations/${presentationId}/layouts`, {
    method: "POST",
    body: {
      layoutId: layout.id,
      sequenceNo: 0,
      layoutGeneration: layout.layoutNo,
      imageTransform: layout.imageTransform,
      rects: layout.rects,
    },
    timeoutMs: 5_000,
  });
}

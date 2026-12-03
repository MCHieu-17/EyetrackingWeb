import { apiFetch } from "./client";

export interface CourseVisit {
  id: string;
  enrollmentId: string;
  startedAt: string;
  endedAt: string | null;
  lastSeenAt: string;
  status: "active" | "ended" | "expired";
  visitKey: string | null;
}

export interface CourseVisitRow {
  id: string;
  enrollmentId: string;
  studentId: string;
  studentName: string;
  studentCode: string;
  courseId: string;
  startedAt: string;
  endedAt: string | null;
  lastSeenAt: string;
  status: "active" | "ended" | "expired";
  lessonSessionCount: number;
  gazeCount: number;
  onSlideGazeCount: number;
  trackedDurationMs: number;
}

export function createCourseVisit(input: {
  enrollmentId: string;
  visitKey?: string | null;
}): Promise<CourseVisit> {
  return apiFetch<CourseVisit>("/api/course-visits", {
    method: "POST",
    body: input,
  });
}

export function endCourseVisit(
  visitId: string,
  keepalive = false,
): Promise<CourseVisit> {
  return apiFetch<CourseVisit>(`/api/course-visits/${visitId}`, {
    method: "PATCH",
    body: { status: "ended" },
    keepalive,
  });
}

export function heartbeatCourseVisit(
  visitId: string,
): Promise<{ id: string; lastSeenAt: string }> {
  return apiFetch(`/api/course-visits/${visitId}/heartbeat`, {
    method: "POST",
  });
}

export function fetchStudentVisits(
  studentId: string,
  courseId: string,
): Promise<CourseVisitRow[]> {
  return apiFetch<CourseVisitRow[]>(`/api/teacher/students/${studentId}/visits`, {
    params: { courseId },
  });
}

export type CourseVisitStatus = "active" | "ended" | "expired";

export type CourseVisitSort =
  | "recent"
  | "oldest"
  | "gaze"
  | "duration"
  | "student";

export interface CourseVisitsQuery {
  studentId?: string;
  from?: string;
  to?: string;
  /** Tìm theo tên, mã sinh viên hoặc email. */
  q?: string;
  status?: CourseVisitStatus;
  sort?: CourseVisitSort;
  /** Chỉ ca có ít nhất một mẫu gaze. */
  hasData?: boolean;
  includeShort?: boolean;
  limit?: number;
}

export function fetchCourseVisits(
  courseId: string,
  query: CourseVisitsQuery = {},
): Promise<CourseVisitRow[]> {
  return apiFetch<CourseVisitRow[]>(`/api/teacher/courses/${courseId}/visits`, {
    params: {
      studentId: query.studentId,
      from: query.from,
      to: query.to,
      q: query.q || undefined,
      status: query.status,
      sort: query.sort,
      hasData: query.hasData === true ? true : undefined,
      includeShort: query.includeShort === false ? false : undefined,
      limit: query.limit ?? 1000,
    },
  });
}

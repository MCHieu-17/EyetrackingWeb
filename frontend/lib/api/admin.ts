import { apiFetch } from "./client";

export interface AdminStudent {
  id: string;
  name: string;
  email: string;
  studentCode?: string | null;
  program?: string | null;
  avatarUrl?: string | null;
  createdAt: string;
}

interface PromoteStudentResult {
  ok: boolean;
  teacherCode: string;
}

export function fetchAdminStudents(q?: string): Promise<AdminStudent[]> {
  return apiFetch<AdminStudent[]>("/api/admin/students", { params: { q } });
}

export function promoteStudent(
  userId: string,
  payload: { teacherCode?: string | null; department?: string | null },
): Promise<PromoteStudentResult> {
  return apiFetch<PromoteStudentResult>(`/api/admin/students/${userId}/promote`, {
    method: "POST",
    body: payload,
  });
}

export interface AdminTeacher {
  id: string;
  name: string;
  email: string;
  teacherCode?: string | null;
  department?: string | null;
}

export interface AdminCourse {
  id: string;
  title: string;
  status: "draft" | "published" | "archived";
  owner: AdminTeacher | null;
  teacherCount: number;
  updatedAt: string;
}

export interface AdminCourseTeachers {
  courseId: string;
  courseTitle: string;
  status: "draft" | "published" | "archived";
  owner: AdminTeacher | null;
  teachers: AdminTeacher[];
}

export function fetchAdminCourses(q?: string): Promise<AdminCourse[]> {
  return apiFetch<AdminCourse[]>("/api/admin/courses", { params: { q } });
}

export function fetchAdminTeachers(q?: string): Promise<AdminTeacher[]> {
  return apiFetch<AdminTeacher[]>("/api/admin/teachers", { params: { q } });
}

export function fetchCourseTeachers(courseId: string): Promise<AdminCourseTeachers> {
  return apiFetch<AdminCourseTeachers>(`/api/admin/courses/${courseId}/teachers`);
}

export function assignCourseTeacher(
  courseId: string,
  teacherId: string,
): Promise<AdminCourseTeachers> {
  return apiFetch<AdminCourseTeachers>(`/api/admin/courses/${courseId}/teachers`, {
    method: "POST",
    body: { teacherId },
  });
}

export function removeCourseTeacher(
  courseId: string,
  teacherId: string,
): Promise<AdminCourseTeachers> {
  return apiFetch<AdminCourseTeachers>(
    `/api/admin/courses/${courseId}/teachers/${teacherId}`,
    { method: "DELETE" },
  );
}

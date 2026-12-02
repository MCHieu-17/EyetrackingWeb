"use client";

import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  assignCourseTeacher,
  fetchAdminCourses,
  fetchAdminStudents,
  fetchAdminTeachers,
  fetchCourseTeachers,
  promoteStudent,
  removeCourseTeacher,
  type AdminStudent,
} from "@/lib/api/admin";
import { queryKeys } from "@/lib/query-keys";

function useDebounced(value: string, delay = 300): string {
  const normalized = value.trim();
  const [debounced, setDebounced] = useState(normalized);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebounced(normalized), delay);
    return () => window.clearTimeout(timeout);
  }, [normalized, delay]);

  return debounced;
}

export function useAdminStudents(query = "") {
  const debouncedQuery = useDebounced(query);

  return useQuery({
    queryKey: queryKeys.admin.students(debouncedQuery),
    queryFn: () => fetchAdminStudents(debouncedQuery),
    staleTime: 30_000,
  });
}

export function usePromoteStudent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      student,
      teacherCode,
      department,
    }: {
      student: AdminStudent;
      teacherCode?: string | null;
      department?: string | null;
    }) => promoteStudent(student.id, { teacherCode, department }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: queryKeys.admin.studentsRoot });
      queryClient.invalidateQueries({ queryKey: queryKeys.admin.teachersRoot });
    },
  });
}

export function useAdminCourses(query = "") {
  const debouncedQuery = useDebounced(query);

  return useQuery({
    queryKey: queryKeys.admin.courses(debouncedQuery),
    queryFn: () => fetchAdminCourses(debouncedQuery),
    staleTime: 30_000,
  });
}

export function useAdminTeachers(query = "") {
  const debouncedQuery = useDebounced(query);

  return useQuery({
    queryKey: queryKeys.admin.teachers(debouncedQuery),
    queryFn: () => fetchAdminTeachers(debouncedQuery),
    staleTime: 30_000,
  });
}

export function useCourseTeachers(courseId: string | null) {
  return useQuery({
    queryKey: queryKeys.admin.courseTeachers(courseId ?? ""),
    queryFn: () => fetchCourseTeachers(courseId as string),
    enabled: courseId !== null,
    staleTime: 15_000,
  });
}

function useInvalidateAssignments(courseId: string) {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({
      queryKey: queryKeys.admin.courseTeachers(courseId),
    });
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.coursesRoot });
    // Giáo viên vừa được gán/bỏ phải thấy thay đổi ở danh sách khóa của họ.
    queryClient.invalidateQueries({ queryKey: queryKeys.teacher.coursesRoot });
  };
}

export function useAssignCourseTeacher(courseId: string) {
  const invalidate = useInvalidateAssignments(courseId);
  return useMutation({
    mutationFn: (teacherId: string) => assignCourseTeacher(courseId, teacherId),
    onSuccess: invalidate,
  });
}

export function useRemoveCourseTeacher(courseId: string) {
  const invalidate = useInvalidateAssignments(courseId);
  return useMutation({
    mutationFn: (teacherId: string) => removeCourseTeacher(courseId, teacherId),
    onSuccess: invalidate,
  });
}

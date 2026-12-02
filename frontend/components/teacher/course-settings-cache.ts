import type { QueryClient } from "@tanstack/react-query";

import { queryKeys } from "@/lib/query-keys";
import type { SlideDwellScope, TeacherCourse } from "@/lib/types/domain";

export type CourseSettingField =
  | "showGazeDot"
  | "showCameraPreview"
  | "requireCalibration"
  | "showChatbot"
  | "slideMinDwellEnabled"
  | "slideMinDwellSeconds"
  | "slideMinDwellScope";

/** Cờ bool hoặc giá trị số/chuỗi của thiết lập thời gian mỗi slide. */
export type CourseSettingValue = boolean | number | SlideDwellScope;

/**
 * Optimistic update một thiết lập cấp khóa trong danh sách khóa học.
 *
 * Luôn dùng đúng query key có tham số mặc định `{}` mà `useTeacherCourses()`
 * đang đọc; invalidate toàn bộ prefix sau khi mutation kết thúc.
 */
export async function updateCourseSetting({
  queryClient,
  courseId,
  field,
  value,
  request,
}: {
  queryClient: QueryClient;
  courseId: string;
  field: CourseSettingField;
  value: CourseSettingValue;
  request: () => Promise<unknown>;
}): Promise<string | null> {
  const key = queryKeys.teacher.courses();
  const previous = queryClient.getQueryData<TeacherCourse[]>(key);
  queryClient.setQueryData<TeacherCourse[]>(key, (list) =>
    list?.map((item) =>
      item.id === courseId ? { ...item, [field]: value } : item,
    ),
  );
  try {
    await request();
    return null;
  } catch (error) {
    if (previous) queryClient.setQueryData(key, previous);
    return error instanceof Error ? error.message : "lỗi không xác định";
  } finally {
    queryClient.invalidateQueries({ queryKey: queryKeys.teacher.coursesRoot });
  }
}

"use client";

import * as React from "react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminCourses } from "@/hooks/use-admin";
import type { AdminCourse } from "@/lib/api/admin";
import { STATUS_LABEL } from "@/lib/constants";
import { cn } from "@/lib/utils";
import { CourseTeacherPanel } from "./course-teacher-panel";

function statusVariant(status: AdminCourse["status"]) {
  if (status === "published") return "success" as const;
  if (status === "archived") return "warning" as const;
  return "outline" as const;
}

export function CourseTeacherAssignment() {
  const [query, setQuery] = React.useState("");
  const [selectedId, setSelectedId] = React.useState<string | null>(null);
  const {
    data: courses = [],
    isLoading,
    isError,
    error,
    refetch,
  } = useAdminCourses(query);

  const fallbackId = courses[0]?.id ?? null;
  // Giữ khóa đang chọn kể cả khi danh sách đang tải lại (đổi từ khóa tìm
  // kiếm) — panel không bị unmount làm mất thông báo/trạng thái.
  const activeId = selectedId ?? fallbackId;
  const activeTitle =
    courses.find((course) => course.id === activeId)?.title ?? "";

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,340px)_minmax(0,1fr)] lg:items-start">
      <section className="space-y-3" aria-label="Danh sách khóa học">
        <div className="rounded-[18px] border border-border bg-card p-2 shadow-xs">
          <div className="relative">
            <Icon
              name="ri-search-line"
              className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Tìm khóa học hoặc chủ khóa"
              className="h-10 rounded-full border-transparent bg-muted pl-10 shadow-none focus-visible:border-border"
              aria-label="Tìm khóa học"
            />
          </div>
        </div>

        {isLoading ? (
          <div className="space-y-2.5">
            {Array.from({ length: 4 }).map((_, index) => (
              <Skeleton key={index} className="h-[74px] rounded-[18px]" />
            ))}
          </div>
        ) : isError ? (
          <ErrorState
            title="Không tải được danh sách khóa học"
            description={
              error instanceof Error ? error.message : "Vui lòng thử lại."
            }
            onRetry={() => refetch()}
          />
        ) : courses.length === 0 ? (
          <EmptyState
            icon="ri-book-open-line"
            title="Không có khóa học phù hợp"
            description={
              query.trim()
                ? "Thử từ khóa khác."
                : "Chưa có khóa học nào trong hệ thống."
            }
          />
        ) : (
          <ul className="space-y-2.5 lg:max-h-[560px] lg:overflow-y-auto lg:pr-1">
            {courses.map((course) => {
              const isSelected = course.id === activeId;
              return (
                <li key={course.id}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(course.id)}
                    aria-current={isSelected ? "true" : undefined}
                    className={cn(
                      "w-full rounded-[18px] border bg-card p-3.5 text-left shadow-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isSelected
                        ? "border-primary/40 bg-muted/60"
                        : "border-border hover:bg-muted/40",
                    )}
                  >
                    <span className="flex items-start justify-between gap-2">
                      <span className="line-clamp-2 text-sm font-semibold text-foreground">
                        {course.title}
                      </span>
                      <Badge variant={statusVariant(course.status)}>
                        {STATUS_LABEL[course.status] ?? course.status}
                      </Badge>
                    </span>
                    <span className="mt-1.5 block truncate text-xs text-muted-foreground">
                      Chủ khóa: {course.owner?.name ?? "—"}
                    </span>
                    <span className="mt-1 block text-[11px] font-medium text-muted-foreground">
                      {course.teacherCount > 0
                        ? `${course.teacherCount} giáo viên được phân công`
                        : "Chưa phân công giáo viên"}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {activeId ? (
        <CourseTeacherPanel
          key={activeId}
          courseId={activeId}
          fallbackTitle={activeTitle}
        />
      ) : (
        <EmptyState
          icon="ri-group-line"
          title="Chọn một khóa học"
          description="Chọn khóa ở cột bên trái để xem và phân công giáo viên."
          className="lg:sticky lg:top-24"
        />
      )}
    </div>
  );
}

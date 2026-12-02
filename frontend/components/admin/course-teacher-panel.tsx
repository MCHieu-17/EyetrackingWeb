"use client";

import * as React from "react";
import { Alert } from "@/components/ui/alert";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ErrorState } from "@/components/ui/error-state";
import { Icon } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import {
  useAdminTeachers,
  useAssignCourseTeacher,
  useCourseTeachers,
  useRemoveCourseTeacher,
} from "@/hooks/use-admin";
import type { AdminTeacher } from "@/lib/api/admin";
import { STATUS_LABEL } from "@/lib/constants";
import { initialsOf } from "@/lib/utils";

function statusVariant(status: string) {
  if (status === "published") return "success" as const;
  if (status === "archived") return "warning" as const;
  return "outline" as const;
}

function TeacherIdentity({ teacher }: { teacher: AdminTeacher }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      <Avatar className="size-10">
        <AvatarFallback>{initialsOf(teacher.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0">
        <p className="truncate text-sm font-semibold text-foreground">
          {teacher.name}
        </p>
        <p className="truncate text-xs text-muted-foreground">{teacher.email}</p>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
          {teacher.teacherCode ? (
            <Badge variant="outline">{teacher.teacherCode}</Badge>
          ) : null}
          {teacher.department ? (
            <span className="truncate">{teacher.department}</span>
          ) : null}
        </div>
      </div>
    </div>
  );
}

export function CourseTeacherPanel({
  courseId,
  fallbackTitle,
}: {
  courseId: string;
  fallbackTitle: string;
}) {
  const { data, isLoading, isError, error, refetch } =
    useCourseTeachers(courseId);
  const assign = useAssignCourseTeacher(courseId);
  const remove = useRemoveCourseTeacher(courseId);

  const [teacherQuery, setTeacherQuery] = React.useState("");
  const [notice, setNotice] = React.useState<string | null>(null);
  const [pendingRemove, setPendingRemove] = React.useState<AdminTeacher | null>(
    null,
  );

  const ownerId = data?.owner?.id ?? null;
  const assigned = data?.teachers ?? [];
  const assignedIds = new Set(assigned.map((teacher) => teacher.id));

  const { data: teachers = [], isLoading: isLoadingTeachers } =
    useAdminTeachers(teacherQuery);
  const candidates = teachers.filter(
    (teacher) => teacher.id !== ownerId && !assignedIds.has(teacher.id),
  );

  const handleAssign = async (teacher: AdminTeacher) => {
    setNotice(null);
    try {
      await assign.mutateAsync(teacher.id);
      setNotice(`Đã phân công ${teacher.name} vào khóa học.`);
    } catch {
      /* lỗi hiển thị bên dưới */
    }
  };

  const handleRemove = async () => {
    if (!pendingRemove) return;
    setNotice(null);
    try {
      await remove.mutateAsync(pendingRemove.id);
      setNotice(`Đã bỏ phân công ${pendingRemove.name}.`);
      setPendingRemove(null);
    } catch {
      /* lỗi hiển thị bên dưới */
    }
  };

  if (isLoading) {
    return <Skeleton className="h-[420px] rounded-[18px]" />;
  }

  if (isError || !data) {
    return (
      <ErrorState
        title="Không tải được thông tin phân công"
        description={error instanceof Error ? error.message : "Vui lòng thử lại."}
        onRetry={() => refetch()}
      />
    );
  }

  const mutationError = assign.error ?? remove.error;

  return (
    <section className="space-y-4 rounded-[18px] border border-border bg-card p-5 shadow-xs">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-lg font-semibold text-foreground">
            {data.courseTitle || fallbackTitle}
          </h2>
          <Badge variant={statusVariant(data.status)}>
            {STATUS_LABEL[data.status] ?? data.status}
          </Badge>
        </div>
        {data.owner ? (
          <p className="text-xs text-muted-foreground">
            Chủ khóa: <span className="font-medium">{data.owner.name}</span>
            {data.owner.teacherCode ? ` · ${data.owner.teacherCode}` : ""}
          </p>
        ) : null}
      </header>

      {notice && <Alert variant="success" title={notice} />}
      {mutationError && (
        <Alert variant="destructive" title="Không thực hiện được">
          {mutationError instanceof Error
            ? mutationError.message
            : "Vui lòng thử lại."}
        </Alert>
      )}

      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[10px] font-bold uppercase tracking-[0.15em] text-muted-foreground">
            Giáo viên được phân công
          </h3>
          <span className="rounded-full bg-muted px-2.5 py-1 font-mono text-[10px] font-semibold tabular-nums text-muted-foreground">
            {assigned.length}
          </span>
        </div>

        {assigned.length === 0 ? (
          <p className="rounded-[14px] border border-dashed border-border px-4 py-5 text-sm text-muted-foreground">
            Khóa học chưa có giáo viên nào được phân công. Thêm giáo viên bên
            dưới để họ quản lý khóa như chủ khóa.
          </p>
        ) : (
          <ul className="space-y-2">
            {assigned.map((teacher) => (
              <li
                key={teacher.id}
                className="flex flex-col gap-3 rounded-[14px] border border-border bg-background/60 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <TeacherIdentity teacher={teacher} />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="w-full sm:w-auto"
                  onClick={() => {
                    setNotice(null);
                    setPendingRemove(teacher);
                  }}
                  disabled={remove.isPending}
                >
                  <Icon name="ri-delete-bin-line" />
                  Bỏ phân công
                </Button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-2.5 border-t border-border pt-4">
        <h3 className="text-[10px] font-bold uppercase tracking-[0.15em] text-muted-foreground">
          Thêm giáo viên
        </h3>
        <Input
          value={teacherQuery}
          onChange={(event) => setTeacherQuery(event.target.value)}
          placeholder="Tìm theo tên, email hoặc mã giảng viên"
          aria-label="Tìm giáo viên để phân công"
        />

        {isLoadingTeachers ? (
          <Skeleton className="h-16 rounded-[14px]" />
        ) : candidates.length === 0 ? (
          <p className="px-1 text-sm text-muted-foreground">
            {teacherQuery.trim()
              ? "Không còn giáo viên phù hợp để thêm."
              : "Tất cả giáo viên đã được phân công vào khóa này."}
          </p>
        ) : (
          <ul className="space-y-2">
            {candidates.map((teacher) => {
              const isPending =
                assign.isPending && assign.variables === teacher.id;
              return (
                <li
                  key={teacher.id}
                  className="flex flex-col gap-3 rounded-[14px] border border-border bg-background/60 p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <TeacherIdentity teacher={teacher} />
                  <Button
                    type="button"
                    size="sm"
                    className="w-full sm:w-auto"
                    onClick={() => void handleAssign(teacher)}
                    disabled={assign.isPending || remove.isPending}
                  >
                    <Icon name="ri-user-add-line" />
                    {isPending ? "Đang thêm..." : "Thêm"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <ConfirmDialog
        open={pendingRemove !== null}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setPendingRemove(null);
        }}
        title="Bỏ phân công giáo viên?"
        description={
          pendingRemove
            ? `${pendingRemove.name} sẽ không còn quyền quản lý khóa học này.`
            : undefined
        }
        confirmLabel="Bỏ phân công"
        destructive
        loading={remove.isPending}
        onConfirm={() => void handleRemove()}
      />
    </section>
  );
}

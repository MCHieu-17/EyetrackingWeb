"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EmptyState } from "@/components/ui/empty-state";
import { ErrorState } from "@/components/ui/error-state";
import { Icon } from "@/components/ui/icon";
import { Skeleton } from "@/components/ui/skeleton";
import { useCourseVisits, useVisitReplay } from "@/hooks/use-visualization";
import { cn } from "@/lib/utils";
import { ReplayPlayer } from "./replay-player";
import { VisitFilters } from "./visit-filters";
import { VisitList } from "./visit-list";
import { useVisitBrowser, VISIT_LIMIT } from "./use-visit-browser";

export function ReplayPanel({
  courseId,
  initialStudentId,
  initialVisitId,
}: {
  courseId: string;
  initialStudentId?: string | null;
  initialVisitId?: string | null;
}) {
  const browser = useVisitBrowser({ courseId, initialStudentId });
  const { data: visits = [], isPending, isFetching, isError, refetch } =
    useCourseVisits(courseId, browser.query);
  const [listOpen, setListOpen] = useState(true);

  const selectedVisitId = browser.selectedVisitId || initialVisitId || "";
  const replay = useVisitReplay(selectedVisitId || null);

  // Chưa có ca nào được chọn: mở ca mới nhất trong kết quả lọc (replace để
  // nút Back không bị đẩy qua từng lần mở tab).
  const autoSelected = useRef(false);
  useEffect(() => {
    if (selectedVisitId || isPending || autoSelected.current) return;
    const newest = visits[0];
    if (!newest) return;
    autoSelected.current = true;
    browser.replaceVisit(newest.id);
  }, [browser, isPending, selectedVisitId, visits]);

  const selectedIndex = visits.findIndex(
    (visit) => visit.id === selectedVisitId,
  );
  const canPrev = selectedIndex > 0;
  const canNext = selectedIndex >= 0 && selectedIndex < visits.length - 1;
  const outsideFilter = Boolean(selectedVisitId) && selectedIndex === -1;

  const studentName = useMemo(() => {
    const id = browser.studentId;
    if (!id) return "";
    return (
      replay.data?.student.id === id
        ? replay.data.student.name
        : visits.find((visit) => visit.studentId === id)?.studentName
    ) ?? "";
  }, [browser.studentId, replay.data, visits]);

  const studentCount = useMemo(
    () => new Set(visits.map((visit) => visit.studentId)).size,
    [visits],
  );

  const goToVisit = useCallback(
    (visitId: string) => {
      browser.selectVisit(visitId);
      setListOpen(false);
    },
    [browser],
  );

  // `[` / `]` nhảy ca liền kề trong danh sách đã lọc.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)
      ) {
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "[") {
        if (!canPrev) return;
        event.preventDefault();
        goToVisit(visits[selectedIndex - 1].id);
      } else if (event.key === "]") {
        if (!canNext) return;
        event.preventDefault();
        goToVisit(visits[selectedIndex + 1].id);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canNext, canPrev, goToVisit, selectedIndex, visits]);

  if (isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-32 rounded-[20px]" />
        <Skeleton className="h-16 rounded-[18px]" />
        <Skeleton className="h-[420px] rounded-[20px]" />
      </div>
    );
  }

  if (isError) {
    return (
      <ErrorState
        title="Không tải được danh sách ca học"
        description="Vui lòng kiểm tra kết nối và thử lại."
        onRetry={() => void refetch()}
      />
    );
  }

  return (
    <div className="space-y-4">
      <VisitFilters
        search={browser.search}
        onSearch={browser.setSearch}
        searchRef={browser.searchRef}
        from={browser.from}
        to={browser.to}
        onFrom={browser.setFrom}
        onTo={browser.setTo}
        activePreset={browser.activePreset}
        onPreset={browser.applyPreset}
        status={browser.status}
        onStatus={browser.setStatus}
        sort={browser.sort}
        onSort={browser.setSort}
        hasData={browser.hasData}
        onHasData={browser.setHasData}
        hasActiveFilters={browser.hasActiveFilters}
        onReset={browser.reset}
        studentName={
          browser.studentId
            ? studentName || "Đã lọc theo học viên"
            : ""
        }
        onClearStudent={browser.clearStudent}
        visitCount={visits.length}
        studentCount={studentCount}
        limit={VISIT_LIMIT}
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setListOpen((open) => !open)}
          aria-expanded={listOpen}
          className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:text-foreground"
        >
          <Icon
            name={listOpen ? "ri-arrow-up-s-line" : "ri-list-unordered"}
            className="size-3.5"
          />
          {listOpen ? "Ẩn danh sách ca" : "Đổi ca học"}
        </button>
        {isFetching && (
          <span className="text-[11px] text-muted-foreground">
            Đang cập nhật danh sách…
          </span>
        )}
        {selectedIndex >= 0 && (
          <span className="ml-auto text-[11px] text-muted-foreground">
            Ca {selectedIndex + 1}/{visits.length}
          </span>
        )}
      </div>

      {listOpen && (
        <VisitList
          key={selectedVisitId}
          visits={visits}
          selectedVisitId={selectedVisitId}
          onSelect={goToVisit}
          onReset={browser.reset}
          hasActiveFilters={browser.hasActiveFilters}
          className="max-h-[320px]"
        />
      )}

      {outsideFilter && (
        <div className="flex flex-wrap items-center gap-2 rounded-[16px] border border-warning/30 bg-warning/10 px-4 py-2.5 text-xs text-warning">
          <Icon name="ri-information-line" className="size-4" />
          <span className="flex-1">
            Ca đang xem nằm ngoài bộ lọc hiện tại nên không có trong danh sách.
          </span>
          <button
            type="button"
            onClick={browser.reset}
            className="rounded-full border border-warning/40 px-3 py-1 font-semibold hover:bg-warning/10"
          >
            Xoá bộ lọc
          </button>
        </div>
      )}

      {!selectedVisitId ? (
        <EmptyState
          icon="ri-focus-2-line"
          title={browser.hasActiveFilters ? "Không có ca học khớp bộ lọc" : "Chưa có ca học nào"}
          description={
            browser.hasActiveFilters
              ? "Thử mở rộng khoảng ngày hoặc xoá từ khoá tìm kiếm."
              : "Dữ liệu gaze sẽ xuất hiện sau khi học viên vào khóa học và bật theo dõi điểm nhìn."
          }
          action={
            browser.hasActiveFilters ? (
              <button
                type="button"
                onClick={browser.reset}
                className="rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
              >
                Xoá bộ lọc
              </button>
            ) : undefined
          }
        />
      ) : replay.isLoading ? (
        <div className="space-y-4">
          <Skeleton className="h-12 w-64 rounded-xl" />
          <div className="grid gap-4 lg:grid-cols-[250px_minmax(0,1fr)_310px]">
            <Skeleton className="h-[360px] rounded-[18px]" />
            <Skeleton className="h-[420px] rounded-[20px]" />
            <Skeleton className="h-[360px] rounded-[18px]" />
          </div>
        </div>
      ) : replay.isError || !replay.data ? (
        <ErrorState
          title="Không tải được ca học"
          description="Ca học có thể không còn dữ liệu hoặc bạn không có quyền xem."
          onRetry={() => void replay.refetch()}
        />
      ) : (
        <div className={cn("space-y-4", !listOpen && "pt-1")}>
          <ReplayPlayer
            courseId={courseId}
            replay={replay.data}
            visitNav={{
              position:
                selectedIndex >= 0
                  ? `${selectedIndex + 1}/${visits.length}`
                  : null,
              canPrev,
              canNext,
              onPrev: () => {
                if (canPrev) goToVisit(visits[selectedIndex - 1].id);
              },
              onNext: () => {
                if (canNext) goToVisit(visits[selectedIndex + 1].id);
              },
              onChange: () => setListOpen(true),
            }}
          />
        </div>
      )}
    </div>
  );
}

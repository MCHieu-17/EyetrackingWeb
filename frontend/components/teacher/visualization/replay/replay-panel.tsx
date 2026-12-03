"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ErrorState } from "@/components/ui/error-state";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import { useCourseVisits, useVisitReplay } from "@/hooks/use-visualization";
import { fetchVisitReplay } from "@/lib/api/visualization";
import { queryKeys } from "@/lib/query-keys";
import { dateInputValue } from "../date-range";
import { ReplayPlayer } from "./replay-player";
import { ReplayToolbar } from "./replay-toolbar";
import type { StudentOption } from "./student-picker";
import { useReplayBrowser, VISIT_LIMIT, type ReplaySeed } from "./use-replay-browser";
import { VisitList } from "./visit-list";

export function ReplayPanel({
  courseId,
  seed,
  leading,
}: {
  courseId: string;
  seed: ReplaySeed;
  /** Công tắc Replay/Tổng hợp hiển thị cùng hàng với bộ lọc. */
  leading?: ReactNode;
}) {
  const browser = useReplayBrowser({ courseId, seed });
  const queryClient = useQueryClient();
  const [sheetOpen, setSheetOpen] = useState(false);

  // Hai truy vấn: danh sách đang lọc (server lọc theo học viên) và danh bạ
  // học viên trong cùng khoảng ngày (không lọc theo học viên) để picker luôn
  // liệt kê đủ lựa chọn. Khi chưa chọn ai, hai khoá trùng nhau nên chỉ 1 request.
  const listQuery = useCourseVisits(courseId, browser.listQuery);
  const directoryQuery = useCourseVisits(courseId, browser.baseQuery);
  const visits = useMemo(() => listQuery.data ?? [], [listQuery.data]);
  const directory = directoryQuery.data ?? visits;

  const replay = useVisitReplay(browser.visitId || null);

  const students = useMemo<StudentOption[]>(() => {
    const map = new Map<string, StudentOption>();
    for (const visit of directory) {
      const existing = map.get(visit.studentId);
      if (existing) {
        existing.visitCount += 1;
        continue;
      }
      map.set(visit.studentId, {
        id: visit.studentId,
        name: visit.studentName,
        code: visit.studentCode,
        visitCount: 1,
      });
    }
    return [...map.values()].sort((a, b) => a.name.localeCompare(b.name, "vi"));
  }, [directory]);

  const selectedStudentName = browser.studentId
    ? replay.data?.student.id === browser.studentId
      ? replay.data.student.name
      : directory.find((visit) => visit.studentId === browser.studentId)
          ?.studentName
    : undefined;

  // Deep link có `visitId`: nới khoảng ngày một lần nếu ca đó nằm ngoài cửa sổ
  // mặc định, để danh sách hiển thị đúng ca đang mở thay vì nhảy sang ca khác.
  const initialVisitId = seed.visitId;
  const seededRange = useRef(false);
  useEffect(() => {
    if (seededRange.current || !initialVisitId) return;
    if (replay.data?.visit.visitId !== initialVisitId) return;
    seededRange.current = true;
    const day = dateInputValue(new Date(replay.data.visit.startedAt));
    if (browser.from && day < browser.from) {
      browser.adjustRange(day, browser.to);
    } else if (browser.to && day > browser.to) {
      browser.adjustRange(browser.from, day);
    }
  }, [browser, initialVisitId, replay.data]);

  // Ca đang xem rơi khỏi bộ lọc (do người dùng đổi ngày/học viên) ⇒ mở ca mới
  // nhất của kết quả mới. Deep link chưa bị đổi bộ lọc thì giữ nguyên ca.
  useEffect(() => {
    if (browser.filterEpoch === 0 && initialVisitId) return;
    if (listQuery.isPending || visits.length === 0) return;
    if (browser.visitId && visits.some((visit) => visit.id === browser.visitId)) {
      return;
    }
    browser.selectVisit(visits[0].id);
  }, [browser, initialVisitId, listQuery.isPending, visits]);

  const prefetch = useCallback(
    (visitId: string) => {
      if (!visitId || visitId === browser.visitId) return;
      void queryClient.prefetchQuery({
        queryKey: queryKeys.visualization.visitReplay(visitId),
        queryFn: () => fetchVisitReplay(visitId),
        staleTime: 30_000,
      });
    },
    [browser.visitId, queryClient],
  );

  const selectedIndex = visits.findIndex(
    (visit) => visit.id === browser.visitId,
  );
  const canPrev = selectedIndex > 0;
  const canNext = selectedIndex >= 0 && selectedIndex < visits.length - 1;
  const goToVisit = browser.selectVisit;

  // Nạp trước ca liền kề để bấm ‹ › hoặc chuyển ca gần như tức thời.
  useEffect(() => {
    if (selectedIndex < 0) return;
    const previous = visits[selectedIndex - 1];
    const next = visits[selectedIndex + 1];
    if (previous) prefetch(previous.id);
    if (next) prefetch(next.id);
  }, [prefetch, selectedIndex, visits]);

  // `[` / `]` nhảy ca liền kề trong danh sách đã lọc.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) {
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

  const showSkeleton =
    !replay.data && (replay.isPending || replay.isFetching);

  const list = (
    <VisitList
      visits={visits}
      selectedVisitId={browser.visitId}
      onSelect={goToVisit}
      onPrefetch={prefetch}
      includeNoData={browser.includeNoData}
      onIncludeNoData={() => browser.setIncludeNoData(true)}
      className="h-full"
    />
  );

  return (
    <div className="flex flex-col gap-2 lg:-my-6 lg:h-[calc(100dvh-121px)] lg:min-h-[420px] lg:overflow-hidden">
      <ReplayToolbar
        leading={leading}
        from={browser.from}
        to={browser.to}
        activePreset={browser.activePreset}
        onPreset={browser.applyPreset}
        onCustomRange={browser.setCustomRange}
        includeNoData={browser.includeNoData}
        onIncludeNoData={browser.setIncludeNoData}
        students={students}
        studentId={browser.studentId}
        selectedStudentName={selectedStudentName}
        onStudent={browser.setStudent}
        visitCount={visits.length}
        studentCount={students.length}
        isFetching={listQuery.isFetching || directoryQuery.isFetching}
        limitReached={visits.length >= VISIT_LIMIT}
      />

      <div className="grid min-h-0 gap-3 lg:flex-1 lg:grid-cols-[160px_minmax(0,1fr)] lg:overflow-hidden">
        <aside className="hidden min-h-0 lg:block lg:overflow-hidden">
          {listQuery.isError ? null : list}
        </aside>

        <div className="flex min-h-0 min-w-0 flex-col gap-2">
          {listQuery.isError ? (
            <ErrorState
              title="Không tải được danh sách ca học"
              description="Vui lòng kiểm tra kết nối và thử lại."
              onRetry={() => void listQuery.refetch()}
            />
          ) : visits.length === 0 ? (
            listQuery.isPending ? (
              <div className="space-y-4">
                <Skeleton className="h-14 rounded-2xl" />
                <Skeleton className="h-[320px] rounded-[20px]" />
              </div>
            ) : (
              <div className="lg:hidden">{list}</div>
            )
          ) : !browser.visitId || showSkeleton ? (
            <div className="space-y-4">
              <Skeleton className="h-14 rounded-2xl" />
              <Skeleton className="h-[420px] rounded-[20px]" />
            </div>
          ) : replay.isError || !replay.data ? (
            <ErrorState
              title="Không tải được ca học"
              description="Ca học có thể không còn dữ liệu hoặc bạn không có quyền xem."
              onRetry={() => void replay.refetch()}
            />
          ) : (
            <ReplayPlayer
              courseId={courseId}
              replay={replay.data}
              loading={replay.isFetching}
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
                onOpenList: () => setSheetOpen(true),
              }}
            />
          )}
        </div>
      </div>

      <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
        <SheetContent side="bottom" className="pb-3">
          <SheetHeader>
            <SheetTitle>Chọn ca học</SheetTitle>
          </SheetHeader>
          <SheetBody className="p-3 pt-0">
            <VisitList
              visits={visits}
              selectedVisitId={browser.visitId}
              onSelect={(visitId) => {
                goToVisit(visitId);
                setSheetOpen(false);
              }}
              onPrefetch={prefetch}
              includeNoData={browser.includeNoData}
              onIncludeNoData={() => browser.setIncludeNoData(true)}
              className="max-h-[55vh]"
            />
          </SheetBody>
        </SheetContent>
      </Sheet>
    </div>
  );
}

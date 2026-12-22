"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Icon } from "@/components/ui/icon";
import { Switch } from "@/components/ui/switch";
import { useReplaySamples } from "@/hooks/use-visualization";
import { rebuildAoiHits } from "@/lib/api/aoi";
import { fetchVisitReplay } from "@/lib/api/visualization";
import { queryKeys } from "@/lib/query-keys";
import type { VisitReplay } from "@/lib/types/visualization";
import { cn } from "@/lib/utils";
import { ReplayControls } from "./replay-controls";
import { ReplaySidebar } from "./replay-sidebar";
import { ReplayStage } from "./replay-stage";
import { ReplayTimeline } from "./replay-timeline";
import {
  findSampleAt,
  firstSampleForLabel,
  formatDateTime,
} from "./replay-geometry";
import { useReplayPlayer } from "./use-replay-player";

/** Nạp trước 10s mẫu quanh vị trí phát để chấm gaze không bị hụt. */
const SAMPLE_PREFETCH_MS = 10_000;
/** Chờ worker phân tích lại tối đa 30s rồi làm mới dữ liệu. */
const REBUILD_POLL_TIMEOUT_MS = 30_000;
const REBUILD_POLL_INTERVAL_MS = 1_000;

export function ReplayPlayer({
  courseId,
  replay,
  loading = false,
  visitNav,
}: {
  courseId: string;
  replay: VisitReplay;
  /** Đang tải ca mới trong lúc vẫn giữ nội dung ca trước trên màn hình. */
  loading?: boolean;
  /** Điều hướng giữa các ca trong danh sách đã lọc (xem lại nhanh). */
  visitNav?: {
    position: string | null;
    canPrev: boolean;
    canNext: boolean;
    onPrev: () => void;
    onNext: () => void;
    onOpenList: () => void;
  };
}) {
  const allViews = replay.views;
  const minDwellMs = replay.visit.minDwellMs ?? 1000;
  const [onlyCounted, setOnlyCounted] = useState(false);
  const views = useMemo(
    () => (onlyCounted ? allViews.filter((view) => view.counted) : allViews),
    [allViews, onlyCounted],
  );
  // Tính trực tiếp từ views để header, timeline và badge luôn khớp nhau.
  const shortViewCount = useMemo(
    () => allViews.filter((view) => !view.counted).length,
    [allViews],
  );
  const queryClient = useQueryClient();
  const player = useReplayPlayer(views, replay.visit.visitId);
  const [rebuilding, setRebuilding] = useState(false);
  const [showAllAois, setShowAllAois] = useState(true);
  // Nhãn mặc định chỉ hiện ở vùng đang nhìn/ghim; bật nút mới hiện mọi vùng.
  const [showLabels, setShowLabels] = useState(false);
  const [showTrail, setShowTrail] = useState(false);
  const [pinned, setPinned] = useState<{
    viewId: string;
    label: string;
  } | null>(null);

  // Đo vùng trống của cột giữa để slide to nhất mà không đẩy trang cuộn.
  const [stageBox, setStageBox] = useState({ width: 0, height: 0 });
  const stageObserver = useRef<ResizeObserver | null>(null);
  const stageBoxRef = useCallback((element: HTMLDivElement | null) => {
    stageObserver.current?.disconnect();
    stageObserver.current = null;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (!rect) return;
      setStageBox((prev) =>
        Math.abs(prev.width - rect.width) < 1 &&
        Math.abs(prev.height - rect.height) < 1
          ? prev
          : { width: rect.width, height: rect.height },
      );
    });
    observer.observe(element);
    stageObserver.current = observer;
  }, []);

  const currentView = player.currentView;
  const pinnedLabel =
    pinned && pinned.viewId === currentView?.contentViewId ? pinned.label : null;
  const setPinnedLabel = useCallback(
    (label: string | null) => {
      setPinned(
        label && currentView
          ? { viewId: currentView.contentViewId, label }
          : null,
      );
    },
    [currentView],
  );
  const samplesQuery = useReplaySamples(
    replay.visit.visitId,
    currentView?.contentViewId ?? null,
  );

  const { hasNextPage, isFetchingNextPage, fetchNextPage } = samplesQuery;
  const samples = useMemo(
    () => samplesQuery.data?.pages.flatMap((page) => page.samples) ?? [],
    [samplesQuery.data],
  );
  // Chỉ nạp trước một cửa sổ quanh vị trí phát thay vì tải hết ca học (có ca
  // tới hàng chục nghìn mẫu). Tua xa hơn vùng đã nạp sẽ tự kéo trang tiếp.
  const loadedUntilMs =
    samples.length > 0 ? samples[samples.length - 1].offsetMs : -1;
  useEffect(() => {
    if (!hasNextPage || isFetchingNextPage) return;
    if (player.timeMs + SAMPLE_PREFETCH_MS < loadedUntilMs) return;
    void fetchNextPage();
  }, [
    fetchNextPage,
    hasNextPage,
    isFetchingNextPage,
    loadedUntilMs,
    player.timeMs,
  ]);

  const currentSample = findSampleAt(samples, player.timeMs);

  const playerRef = useRef(player);
  useEffect(() => {
    playerRef.current = player;
  });
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target &&
        ["INPUT", "SELECT", "TEXTAREA", "BUTTON"].includes(target.tagName)
      ) {
        return;
      }
      const latest = playerRef.current;
      if (event.code === "Space") {
        event.preventDefault();
        latest.togglePlay();
      } else if (event.code === "ArrowLeft") {
        event.preventDefault();
        latest.seek(latest.timeMs - (event.shiftKey ? 5000 : 1000));
      } else if (event.code === "ArrowRight") {
        event.preventDefault();
        latest.seek(latest.timeMs + (event.shiftKey ? 5000 : 1000));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  if (allViews.length === 0) {
    return (
      <EmptyState
        icon="ri-focus-2-line"
        title="Ca học chưa có lượt xem"
        description="Học viên có thể chưa mở slide nào trong ca này. Dữ liệu sẽ xuất hiện sau khi phiên học được ghi nhận."
      />
    );
  }

  const seekToLabel = (label: string) => {
    const sample = firstSampleForLabel(samples, label);
    if (sample) player.seek(sample.offsetMs);
  };

  const rebuild = async () => {
    if (!currentView) return;
    const viewId = currentView.contentViewId;
    setRebuilding(true);
    try {
      await rebuildAoiHits({ courseId, lessonId: currentView.lessonId });
      // Worker phân tích lại bất đồng bộ: poll trạng thái thay vì chờ cứng 4s.
      const deadline = Date.now() + REBUILD_POLL_TIMEOUT_MS;
      for (;;) {
        const fresh = await queryClient.fetchQuery({
          queryKey: queryKeys.visualization.visitReplay(replay.visit.visitId),
          queryFn: () => fetchVisitReplay(replay.visit.visitId),
          staleTime: 0,
        });
        const target = fresh.views.find(
          (item) => item.contentViewId === viewId,
        );
        if (
          !target ||
          (target.analysisStatus !== "pending" &&
            target.analysisStatus !== "running")
        ) {
          break;
        }
        if (Date.now() >= deadline) break;
        await new Promise<void>((resolve) =>
          window.setTimeout(resolve, REBUILD_POLL_INTERVAL_MS),
        );
      }
      // Sample chứa aoiLabel/slideX/Y đã được worker tính lại; không xóa
      // cache này thì chấm gaze vẫn mang nhãn AOI cũ.
      await queryClient.invalidateQueries({
        queryKey: queryKeys.visualization.replaySamplesRoot(
          replay.visit.visitId,
        ),
      });
    } catch {
      // Lỗi mạng được phản ánh khi người dùng làm mới ca học.
    } finally {
      setRebuilding(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-col gap-2 lg:h-full">
      <div className="flex shrink-0 items-center gap-2 border-b border-border pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="min-w-0 truncate text-base font-semibold tracking-[-0.01em] text-foreground">
            {replay.student.name}
          </h2>
          <Badge
            className="shrink-0"
            variant={replay.visit.status === "active" ? "success" : "secondary"}
          >
            {replay.visit.status === "ended"
              ? "Đã kết thúc"
              : replay.visit.status === "active"
                ? "Đang diễn ra"
                : "Hết hạn"}
          </Badge>
        </div>
        <span className="hidden min-w-0 flex-1 truncate text-xs text-muted-foreground sm:block">
          {replay.student.code || replay.student.email || "—"} ·{" "}
          {formatDateTime(replay.visit.startedAt)}
        </span>
        {loading ? (
          <span
            role="status"
            className="inline-flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground"
          >
            <Icon name="ri-loader-4-line" className="size-3 animate-spin" />
            Đang tải ca…
          </span>
        ) : null}
        {visitNav ? (
          <div className="ml-auto flex shrink-0 items-center gap-1">
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              onClick={visitNav.onPrev}
              disabled={!visitNav.canPrev}
              aria-label="Ca trước"
            >
              <Icon name="ri-arrow-left-s-line" className="size-4" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="lg:hidden"
              onClick={visitNav.onOpenList}
              aria-label="Danh sách ca học"
            >
              <Icon name="ri-list-unordered" className="size-3.5" />
              {visitNav.position ? `Ca ${visitNav.position}` : "Đổi ca"}
            </Button>
            {visitNav.position ? (
              <span className="hidden px-1 text-[11px] font-semibold tabular-nums text-muted-foreground lg:inline">
                Ca {visitNav.position}
              </span>
            ) : null}
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              onClick={visitNav.onNext}
              disabled={!visitNav.canNext}
              aria-label="Ca sau"
            >
              <Icon name="ri-arrow-right-s-line" className="size-4" />
            </Button>
          </div>
        ) : null}
      </div>

      {views.length === 0 || !currentView ? (
        <EmptyState
          icon="ri-filter-off-line"
          title="Không có lượt xem đạt ngưỡng"
          description="Tất cả lượt xem trong ca đều ngắn hơn ngưỡng thời lượng. Bỏ bộ lọc để xem toàn bộ ca học."
          action={
            <Button
              type="button"
              variant="outline"
              className="rounded-full border-border bg-card"
              onClick={() => setOnlyCounted(false)}
            >
              <Icon name="ri-filter-off-line" className="size-4" />
              Xem tất cả lượt
            </Button>
          }
        />
      ) : (
        <div className="grid min-h-0 gap-3 lg:flex-1 lg:grid-cols-[160px_minmax(0,1fr)_200px] lg:overflow-hidden">
          <div className="min-h-0 lg:overflow-hidden">
            <ReplayTimeline
              views={views}
              allViews={allViews}
              shortViewCount={shortViewCount}
              minDwellMs={minDwellMs}
              filtered={onlyCounted}
              currentIndex={player.index}
              onSelect={player.selectView}
            />
          </div>

          <div className="flex min-h-0 min-w-0 flex-col gap-2">
            <div
              ref={stageBoxRef}
              className="flex min-h-0 flex-1 items-center justify-center overflow-hidden"
            >
              <ReplayStage
                view={currentView}
                samples={samples}
                currentSample={currentSample}
                showAllAois={showAllAois}
                showLabels={showLabels}
                showTrail={showTrail}
                pinnedLabel={pinnedLabel}
                available={stageBox}
              />
            </div>

            <ReplayControls
              playing={player.playing}
              timeMs={player.timeMs}
              duration={player.duration}
              speed={player.speed}
              speeds={player.speeds}
              autoAdvance={player.autoAdvance}
              viewIndex={player.index}
              viewCount={views.length}
              onTogglePlay={player.togglePlay}
              onSeek={player.seek}
              onSpeed={player.setSpeed}
              onAutoAdvance={player.setAutoAdvance}
              onPreviousView={player.previousView}
              onNextView={player.nextView}
              stageTools={
                <div className="flex items-center gap-0.5 rounded-full border border-border bg-card p-0.5">
                  <button
                    type="button"
                    aria-pressed={showAllAois}
                    title={showAllAois ? "Chỉ hiện vùng đang nhìn" : "Hiện tất cả vùng"}
                    aria-label={showAllAois ? "Chỉ hiện vùng đang nhìn" : "Hiện tất cả vùng"}
                    onClick={() => setShowAllAois((value) => !value)}
                    className={cn(
                      "rounded-full p-1 transition-colors",
                      showAllAois
                        ? "bg-accent text-success"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <Icon name="ri-focus-3-line" className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={showLabels}
                    title={showLabels ? "Ẩn nhãn vùng" : "Hiện nhãn vùng"}
                    aria-label={showLabels ? "Ẩn nhãn vùng" : "Hiện nhãn vùng"}
                    onClick={() => setShowLabels((value) => !value)}
                    className={cn(
                      "rounded-full p-1 transition-colors",
                      showLabels
                        ? "bg-accent text-success"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <Icon name="ri-price-tag-3-line" className="size-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-pressed={showTrail}
                    title={showTrail ? "Ẩn vệt nhìn 2 giây" : "Hiện vệt nhìn 2 giây"}
                    aria-label={showTrail ? "Ẩn vệt nhìn 2 giây" : "Hiện vệt nhìn 2 giây"}
                    onClick={() => setShowTrail((value) => !value)}
                    className={cn(
                      "rounded-full p-1 transition-colors",
                      showTrail
                        ? "bg-accent text-success"
                        : "text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    <Icon name="ri-route-line" className="size-3.5" />
                  </button>
                </div>
              }
              tools={
                <div
                  data-testid="replay-visit-meta"
                  className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px]"
                >
                  <span>{allViews.length} lượt xem</span>
                  {onlyCounted ? (
                    <>
                      <span>·</span>
                      <span>{views.length} đang hiển thị</span>
                    </>
                  ) : null}
                  <span>·</span>
                  <span className="text-warning">{shortViewCount} ngắn</span>
                  <span>·</span>
                  <span>{replay.visit.gazeCount} gaze</span>
                  <div className="ml-1 flex items-center gap-1 rounded-full border border-border bg-card px-1.5 py-0.5">
                    <Switch
                      checked={onlyCounted}
                      onCheckedChange={setOnlyCounted}
                      ariaLabel="Chỉ lượt >= ngưỡng"
                    />
                    <span
                      className="whitespace-nowrap text-[10px] font-semibold"
                      title="Chỉ lượt >= ngưỡng"
                    >
                      {"≥ ngưỡng"}
                    </span>
                  </div>
                  {pinnedLabel ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[10px] font-semibold text-success">
                      <Icon name="ri-focus-2-line" className="size-3" />
                      Ghim: {pinnedLabel}
                    </span>
                  ) : null}
                </div>
              }
            />

            {samplesQuery.isLoading ? (
              <p role="status" className="text-center text-xs text-muted-foreground">
                Đang tải mẫu gaze…
              </p>
            ) : samplesQuery.isError ? (
              <p role="status" className="text-center text-xs text-destructive">
                Không tải được mẫu gaze của lượt xem này.
              </p>
            ) : currentView.sampleCount === 0 ? (
              <p className="text-center text-xs text-muted-foreground">
                Chưa ghi nhận mẫu gaze cho lượt xem này.
              </p>
            ) : samples.length === 0 ? (
              <p role="status" className="text-center text-xs text-muted-foreground">
                API chưa trả mẫu cho lượt xem có dữ liệu.
              </p>
            ) : null}
          </div>

          <div className="min-h-0 lg:overflow-hidden">
            <ReplaySidebar
              courseId={courseId}
              view={currentView}
              currentSample={currentSample}
              pinnedLabel={pinnedLabel}
              onPin={setPinnedLabel}
              onSeekLabel={seekToLabel}
              onRebuild={() => void rebuild()}
              rebuilding={rebuilding}
            />
          </div>
        </div>
      )}
    </div>
  );
}

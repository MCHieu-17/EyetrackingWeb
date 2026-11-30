"use client";

import { memo, useCallback, useMemo, useState } from "react";
import { LazyPdfPage } from "@/components/pdf/lazy-pdf-page";
import { Icon } from "@/components/ui/icon";
import { resolveMediaUrl } from "@/lib/api/client";
import { colorFor } from "@/lib/aoi/colors";
import { cn } from "@/lib/utils";
import type { ReplaySample, ReplayView } from "@/lib/types/visualization";
import {
  fittedStageRect,
  isNoLabel,
  layoutForSample,
  NO_LABEL_SLIDE,
  rectToStage,
  sampleInStage,
  sampleStagePoint,
  slideFrameToStage,
  slideRectToStage,
  stageAspect,
  stageRectStyle,
  type StageRect,
} from "./replay-geometry";

const FULL_STAGE: StageRect = { left: 0, top: 0, width: 1, height: 1 };

function AoiBox({
  rect,
  code,
  name,
  active,
  inactive = false,
  showLabel,
  variant,
}: {
  rect: StageRect;
  code: string;
  name: string;
  active: boolean;
  inactive?: boolean;
  showLabel: boolean;
  variant: "slide" | "ui";
}) {
  const color = colorFor(code);
  return (
    <div
      data-aoi-box={code}
      data-active={active ? "true" : "false"}
      data-aoi-inactive={inactive ? "true" : "false"}
      className={cn(
        "pointer-events-none absolute rounded-[5px] transition-[background-color,border-color,box-shadow] duration-150",
        active ? "border-2" : "border",
        inactive && "border-dashed",
      )}
      style={{
        ...stageRectStyle(rect),
        borderColor: active ? color : `${color}99`,
        // Chỉ vùng đang nhìn mới tô nền: mọi vùng khác chỉ còn viền để PDF và
        // AOI slide bên dưới không bị nhuộm màu/che mất.
        backgroundColor: active ? `${color}38` : "transparent",
        opacity: inactive && !active ? 0.55 : 1,
        boxShadow: active
          ? `0 0 0 2px rgba(255,255,255,.9), 0 0 18px 2px ${color}80`
          : undefined,
        zIndex: active ? 20 : variant === "ui" ? 10 : 12,
      }}
    >
      {(active || (showLabel && !inactive)) && (
        <span
          className="absolute left-0 top-0 max-w-full truncate rounded-br-[4px] px-1.5 py-0.5 text-[10px] font-semibold leading-4 text-white"
          style={{ backgroundColor: color }}
        >
          {name}
        </span>
      )}
    </div>
  );
}

interface PageSize {
  key: string;
  width: number;
  height: number;
}

export const ReplayStage = memo(function ReplayStage({
  view,
  samples,
  currentSample,
  showAllAois,
  showLabels,
  showTrail,
  pinnedLabel,
}: {
  view: ReplayView;
  samples: ReplaySample[];
  currentSample: ReplaySample | null;
  showAllAois: boolean;
  showLabels: boolean;
  showTrail: boolean;
  pinnedLabel: string | null;
}) {
  const layout = layoutForSample(view, currentSample);
  const aspect = stageAspect(view);
  const pdfUrl = resolveMediaUrl(view.pdfUrl);
  const pageKey = `${pdfUrl ?? ""}:${view.pageNumber ?? 1}`;

  // Kích thước trang PDF đo được từ chính khung replay: dùng để dựng lại vùng
  // ảnh khi layout đã ghi không đáng tin.
  const [pageSize, setPageSize] = useState<PageSize | null>(null);
  if (pageSize && pageSize.key !== pageKey) setPageSize(null);
  const handlePageSize = useCallback(
    (size: { width: number; height: number }) => {
      if (!(size.width > 0) || !(size.height > 0)) return;
      setPageSize((prev) =>
        prev &&
        prev.key === pageKey &&
        prev.width === size.width &&
        prev.height === size.height
          ? prev
          : { key: pageKey, width: size.width, height: size.height },
      );
    },
    [pageKey],
  );

  const measuredRect = slideRectToStage(layout);
  const frameRect = slideFrameToStage(layout);
  const layoutBroken =
    Boolean(layout) && (!measuredRect || Boolean(layout?.layoutSuspicious));
  // Khung dựng PDF khi slide_rect không dùng được: khung slide đã đo, không có
  // thì dùng toàn stage.
  const brokenFrame = layoutBroken ? (frameRect ?? FULL_STAGE) : null;
  // Layout bị cờ thì bỏ hẳn slide_rect đã lưu (300×150) và dựng lại theo khung
  // + kích thước trang, để PDF không hiện bé tí.
  const rebuiltRect =
    brokenFrame && pageSize
      ? fittedStageRect(brokenFrame, pageSize.width, pageSize.height)
      : null;
  const imageRect = layoutBroken ? rebuiltRect : measuredRect;
  const pdfRect =
    imageRect ??
    brokenFrame ??
    (!layout && pdfUrl ? FULL_STAGE : null);
  const slideRect = imageRect;

  const activeLabel = pinnedLabel ?? currentSample?.aoiLabel ?? null;
  const point = sampleStagePoint(currentSample);
  const showPoint = sampleInStage(point);
  const activeIsNoLabel = isNoLabel(activeLabel);

  const sampleIndexById = useMemo(() => {
    const index = new Map<number, number>();
    samples.forEach((sample, position) => index.set(sample.id, position));
    return index;
  }, [samples]);
  const sampleIndex = currentSample
    ? (sampleIndexById.get(currentSample.id) ?? -1)
    : -1;
  const trail = useMemo(() => {
    if (!showTrail || sampleIndex < 0) return [];
    return samples
      .slice(Math.max(0, sampleIndex - 24), sampleIndex)
      .map((sample) => ({ sample, point: sampleStagePoint(sample) }))
      .filter((item) => sampleInStage(item.point));
  }, [sampleIndex, samples, showTrail]);

  return (
    <div className="space-y-2">
      <div
        className="relative w-full overflow-hidden rounded-[20px] border border-border bg-muted shadow-inner"
        style={{ aspectRatio: `${aspect}` }}
        aria-label={`Màn hình ghi nhận của ${view.lessonTitle}, ${
          view.slideTitle || "bài tập"
        }`}
      >
        {/* Các lớp phủ nằm trên slide/PDF: giữ màu cố định để đủ tương phản
            ở cả hai theme (PLAN §4). */}
        {pdfRect ? (
          <div
            className="absolute overflow-hidden rounded-[6px] border border-border bg-white shadow-sm"
            style={stageRectStyle(pdfRect)}
          >
            {pdfUrl ? (
              <LazyPdfPage
                key={pageKey}
                url={pdfUrl}
                pageNumber={view.pageNumber ?? 1}
                alt={view.slideTitle ?? "Trang bài học"}
                className="absolute inset-0"
                onPageSize={handlePageSize}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center p-4 text-center text-xs text-black/40">
                <div>
                  <Icon name="ri-image-line" className="mx-auto mb-2 size-5" />
                  {view.surface === "quiz"
                    ? "Bài tập — không có slide PDF"
                    : "Chưa có PDF cho slide này"}
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center">
            <div className="max-w-sm rounded-[16px] border border-dashed border-border bg-card/80 px-5 py-4">
              <Icon
                name="ri-error-warning-line"
                className="mx-auto mb-2 size-5 text-warning"
              />
              <p className="text-sm font-semibold text-foreground/75">
                Thiếu layout của lượt xem
              </p>
              <p className="mt-1 text-xs text-muted-foreground">
                Không thể dựng lại vị trí slide và vùng giao diện. Dữ liệu gaze
                thô vẫn được giữ nguyên.
              </p>
            </div>
          </div>
        )}

        {layout &&
          view.slideAois
            .filter((aoi) => !aoi.isContainer)
            .map((aoi) =>
              aoi.rects.map((rect, index) => {
                const active = aoi.analysisLabel === activeLabel;
                if (!showAllAois && !active) return null;
                const stageRect = slideRect
                  ? {
                      left:
                        slideRect.left +
                        rect.xMin * slideRect.width,
                      top:
                        slideRect.top +
                        rect.yMin * slideRect.height,
                      width:
                        (rect.xMax - rect.xMin) * slideRect.width,
                      height:
                        (rect.yMax - rect.yMin) * slideRect.height,
                    }
                  : null;
                if (!stageRect) return null;
                return (
                  <AoiBox
                    key={`slide-${aoi.code}-${index}`}
                    rect={stageRect}
                    code={aoi.code}
                    name={aoi.name}
                    active={active}
                    inactive={aoi.isActive === false}
                    showLabel={showLabels}
                    variant="slide"
                  />
                );
              }),
            )}

        {layout &&
          layout.uiRegions.map((region) =>
            region.rects.map((rect, index) => {
              const active = region.name === activeLabel;
              if (!showAllAois && !active) return null;
              const stageRect = rectToStage(rect);
              if (!stageRect) return null;
              return (
                <AoiBox
                  key={`ui-${region.code}-${index}`}
                  rect={stageRect}
                  code={region.code}
                  name={region.name}
                  active={active}
                  inactive={region.isActive === false}
                  showLabel={showLabels}
                  variant="ui"
                />
              );
            }),
          )}

        {trail.map(({ sample, point: trailPoint }) =>
          trailPoint ? (
            <span
              key={sample.id}
              className="pointer-events-none absolute z-10 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/25"
              style={{
                left: `${trailPoint.x * 100}%`,
                top: `${trailPoint.y * 100}%`,
              }}
            />
          ) : null,
        )}

        {showPoint && point ? (
          <span
            data-gaze-dot="true"
            className={cn(
              "pointer-events-none absolute z-30 size-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-[#1f2937] shadow-[0_0_0_3px_rgba(31,41,55,0.18)]",
              currentSample?.status !== "ok" && "bg-destructive",
            )}
            style={{
              left: `${point.x * 100}%`,
              top: `${point.y * 100}%`,
            }}
            aria-hidden
          />
        ) : null}

        {activeIsNoLabel && (
          <div className="absolute left-3 top-3 z-40 max-w-[calc(100%-24px)] rounded-full bg-[#7a2e1f]/90 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm">
            {activeLabel === NO_LABEL_SLIDE
              ? "Điểm nhìn trong slide nhưng ngoài mọi vùng AOI"
              : "Điểm nhìn ngoài mọi vùng giao diện"}
          </div>
        )}

        {layout?.layoutSuspicious && (
          <div className="absolute bottom-3 left-3 z-40 max-w-[calc(100%-24px)] rounded-[12px] border border-[#e3c6ba] bg-[#fdf6f2]/95 px-3 py-2 text-[11px] text-[#7a3b2b] shadow-sm">
            <p className="font-semibold">Layout ghi không hợp lệ</p>
            <p className="mt-0.5 text-[#7a3b2b]/75">
              Vị trí slide đã lưu lệch khỏi khung đã đo, nên PDF được dựng lại
              theo khung. Bấm &quot;Phân tích lại&quot; sau khi sửa dữ liệu để
              cập nhật nhãn AOI.
            </p>
          </div>
        )}

        {layout && !layout.hasUiSnapshot && (
          <div className="absolute bottom-3 right-3 z-40 max-w-[min(320px,calc(100%-24px))] rounded-[12px] border border-border bg-card/95 px-3 py-2 text-[11px] text-muted-foreground shadow-sm">
            <p className="font-semibold text-foreground/75">
              Không có snapshot vùng giao diện
            </p>
            <p className="mt-0.5">
              Lượt xem ghi bởi bản cũ nên không lưu vị trí các vùng giao diện;
              chỉ vùng slide được hiển thị.
            </p>
          </div>
        )}

        {!layout && pdfUrl && (
          <div className="absolute bottom-3 left-3 z-40 max-w-[calc(100%-24px)] rounded-[12px] border border-[#e3c6ba] bg-[#fdf6f2]/95 px-3 py-2 text-[11px] text-[#7a3b2b] shadow-sm">
            <p className="font-semibold">Thiếu layout</p>
            <p className="mt-0.5 text-[#7a3b2b]/75">
              Đang hiển thị PDF toàn khung; không thể kiểm tra vị trí slide và
              vùng giao diện.
            </p>
          </div>
        )}

        {currentSample && currentSample.status !== "ok" && (
          <div className="absolute right-3 top-3 z-40 rounded-full bg-[#7a2e1f]/90 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm">
            {currentSample?.status === "no_face"
              ? "Mất dấu khuôn mặt"
              : currentSample?.status === "offscreen"
                ? "Ngoài màn hình"
                : "Lỗi ghi nhận"}
          </div>
        )}
        {currentSample?.status === "ok" && point && !showPoint && (
          <div className="absolute right-3 top-3 z-40 rounded-full bg-black/65 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm">
            Điểm nhìn ngoài khung hình đã ghi
          </div>
        )}
        {currentSample?.status === "ok" && !point && (
          <div className="absolute right-3 top-3 z-40 rounded-full bg-black/65 px-3 py-1.5 text-[11px] font-semibold text-white shadow-sm">
            Mẫu thiếu toạ độ
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-primary" />
          Vùng slide
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-warning" />
          Vùng giao diện
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-full bg-destructive" />
          Chưa đánh dấu
        </span>
        {layout && (
          <span className="ml-auto">Hệ toạ độ viewport hiện tại</span>
        )}
        {!currentSample && samples.length > 0 && (
          <span className="ml-auto">Đang tải mẫu...</span>
        )}
        {samples.length === 0 && (
          <span className="ml-auto">Chưa có mẫu gaze cho lượt xem này</span>
        )}
      </div>
    </div>
  );
});

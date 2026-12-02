"use client";

import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import type { LessonItem } from "@/lib/types/domain";

export function ReaderSlideControls({
  currentSlide,
  total,
  atLast,
  nextLesson,
  canGoForward = true,
  canGoBackward = true,
  dwellRemainingSeconds = 0,
  dwellTotalSeconds = 0,
  onPrevSlide,
  onNextSlide,
  onSelectLesson,
}: {
  currentSlide: number;
  total: number;
  atLast: boolean;
  nextLesson: LessonItem | undefined;
  /** Giới hạn thời gian mỗi slide: false = còn phải xem tiếp mới được đi. */
  canGoForward?: boolean;
  canGoBackward?: boolean;
  dwellRemainingSeconds?: number;
  dwellTotalSeconds?: number;
  onPrevSlide: () => void;
  onNextSlide: () => void;
  onSelectLesson: (lessonId: string) => void;
}) {
  const forwardWait = !canGoForward && dwellRemainingSeconds > 0;
  const backWait = !canGoBackward && dwellRemainingSeconds > 0;

  return (
    <footer className="shrink-0 px-3 pb-2 pt-1 sm:px-5 sm:pb-3">
      <div
        data-aoi="lesson-nav"
        className="mx-auto flex max-w-xl items-center gap-2 rounded-full border border-border/80 bg-white/95 p-1.5 shadow-md backdrop-blur-md"
      >
        <Button
          variant="outline"
          size="sm"
          onClick={onPrevSlide}
          disabled={currentSlide === 0 || total === 0 || !canGoBackward}
          title={backWait ? `Cần xem slide thêm ${dwellRemainingSeconds} giây` : undefined}
        >
          <Icon name="ri-arrow-left-s-line" className="size-4" />
          <span className="hidden sm:inline">
            {backWait ? `Trước (${dwellRemainingSeconds}s)` : "Trước"}
          </span>
        </Button>

        <div className="flex-1" />

        {atLast && nextLesson ? (
          <Button
            size="sm"
            onClick={() => onSelectLesson(nextLesson.id)}
            disabled={!canGoForward}
            title={forwardWait ? `Cần xem slide thêm ${dwellRemainingSeconds} giây` : undefined}
          >
            {forwardWait ? `Bài tiếp theo (${dwellRemainingSeconds}s)` : "Bài tiếp theo"}
            <Icon name="ri-arrow-right-s-line" className="size-4" />
          </Button>
        ) : atLast ? (
          <span className="hidden px-2 text-xs font-medium text-muted-foreground sm:inline-flex">
            Đã xem hết bài
          </span>
        ) : (
          <Button
            variant="outline"
            size="sm"
            onClick={onNextSlide}
            disabled={atLast || total === 0 || !canGoForward}
            title={forwardWait ? `Cần xem slide thêm ${dwellRemainingSeconds} giây` : undefined}
          >
            <span className="hidden sm:inline">
              {forwardWait ? `Sau (${dwellRemainingSeconds}s)` : "Sau"}
            </span>
            <Icon name="ri-arrow-right-s-line" className="size-4" />
          </Button>
        )}
      </div>

      {(forwardWait || backWait) && dwellTotalSeconds > 0 && (
        <p className="mt-1.5 text-center text-[11px] font-medium text-muted-foreground">
          Cần xem slide này thêm {dwellRemainingSeconds} giây (tối thiểu {dwellTotalSeconds} giây).
        </p>
      )}
    </footer>
  );
}

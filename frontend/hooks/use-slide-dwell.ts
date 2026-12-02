"use client";

import { useEffect, useRef, useState } from "react";
import type { SlideDwellScope } from "@/lib/types/domain";

/** Nhịp tick đủ mượt để nút đếm ngược nhảy từng giây mà không tốn CPU. */
const TICK_MS = 250;

/**
 * Đếm thời gian sinh viên đã ở lại slide hiện tại để chặn chuyển slide.
 *
 * - Đồng hồ theo wall-clock và chỉ chạy khi tab đang hiển thị: chuyển tab hay
 *   thu nhỏ cửa sổ không được tính là thời gian xem slide.
 * - Mỗi lần `slideKey` đổi (sang slide mới, kể cả quay lui vào lại) là đếm lại
 *   từ đầu, đúng nghĩa "ở lại slide này". Số đếm gắn với khóa slide + tổng thời
 *   gian nên frame đầu tiên của slide mới không đọc nhầm số của slide cũ.
 * - Không dựa vào gaze: mất dấu mắt tạm thời không nên bị phạt oan.
 * - Đây là ràng buộc nhịp học best-effort ở reader, giống display guard; không
 *   ghi gì vào DB và không thay đổi luồng gaze/AOI.
 */
export function useSlideDwell({
  enabled,
  seconds,
  scope,
  slideKey,
  active = true,
}: {
  enabled: boolean;
  seconds: number;
  scope: SlideDwellScope;
  /** Khóa nhận diện slide hiện tại, ví dụ `${lessonId}:${slideIndex}`. */
  slideKey: string;
  /** Tắt khi đang tải slide hoặc đang làm quiz (không có slide để tính). */
  active?: boolean;
}): {
  totalMs: number;
  remainingMs: number;
  remainingSeconds: number;
  canLeaveForward: boolean;
  canLeaveBackward: boolean;
} {
  const totalMs = enabled && active ? Math.max(0, Math.round(seconds)) * 1000 : 0;
  // Đổi slide hoặc đổi tổng thời gian -> khóa đổi -> số đếm cũ bị bỏ qua.
  const dwellKey = `${slideKey}:${totalMs}`;

  const [tick, setTick] = useState<{ key: string; elapsedMs: number }>({
    key: dwellKey,
    elapsedMs: 0,
  });
  const accumulatedRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);

  useEffect(() => {
    // Mỗi slide mới (hoặc thiết lập mới) đếm lại từ đầu.
    accumulatedRef.current = 0;
    startedAtRef.current = null;
    if (totalMs === 0) return;

    const stop = () => {
      if (startedAtRef.current !== null) {
        accumulatedRef.current += performance.now() - startedAtRef.current;
        startedAtRef.current = null;
      }
    };
    const start = () => {
      if (startedAtRef.current === null) {
        startedAtRef.current = performance.now();
      }
    };
    const sync = () => {
      if (document.hidden) stop();
      else start();
      const elapsed =
        accumulatedRef.current +
        (startedAtRef.current !== null
          ? performance.now() - startedAtRef.current
          : 0);
      setTick({ key: dwellKey, elapsedMs: Math.min(totalMs, elapsed) });
    };

    if (document.hidden) stop();
    else start();

    const timer = window.setInterval(sync, TICK_MS);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", sync);
      stop();
    };
  }, [dwellKey, totalMs]);

  // Trước tick đầu tiên của slide mới, `tick.key` vẫn là của slide cũ -> coi
  // như đã xem 0 ms.
  const elapsedMs = tick.key === dwellKey ? tick.elapsedMs : 0;
  const remainingMs =
    totalMs === 0 ? 0 : Math.max(0, totalMs - Math.min(elapsedMs, totalMs));
  const dwellSatisfied = remainingMs === 0;

  return {
    totalMs,
    remainingMs,
    remainingSeconds: Math.ceil(remainingMs / 1000),
    canLeaveForward: dwellSatisfied || scope === "backward",
    canLeaveBackward: dwellSatisfied || scope === "forward",
  };
}

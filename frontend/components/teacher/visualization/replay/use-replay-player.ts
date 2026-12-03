"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { ReplayView } from "@/lib/types/visualization";
import { playbackDurationMs } from "./replay-geometry";

const SPEEDS = [0.5, 1, 2, 4] as const;
export type PlaybackSpeed = (typeof SPEEDS)[number];

/**
 * Nhịp cập nhật state của trình phát (~15 Hz, bằng nhịp sample gaze). Vẽ lại
 * toàn bộ stage/sidebar ở 60 fps không thêm thông tin nhưng làm tab Trực quan
 * hoá giật khi ca học dài.
 */
const SAMPLE_UPDATE_MS = 66;

interface PlayerState {
  /** Ca mà state này thuộc về; đổi ca là state cũ bị bỏ qua (không cần effect). */
  visitId: string | undefined;
  index: number;
  timeMs: number;
  playing: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function freshState(visitId: string | undefined): PlayerState {
  return { visitId, index: 0, timeMs: 0, playing: false };
}

export function useReplayPlayer(views: ReplayView[], visitId?: string) {
  const [state, setState] = useState<PlayerState>(() => freshState(visitId));
  // Đổi ca nhưng player vẫn mounted (để PDF không dựng lại): state của ca cũ bị
  // thay bằng state rỗng của ca mới ở lần render kế tiếp, không cần effect.
  const active = state.visitId === visitId ? state : freshState(visitId);
  const index = clamp(active.index, 0, Math.max(0, views.length - 1));
  const timeMs = active.timeMs;
  const playing = active.playing;
  const timeRef = useRef(0);
  const [speed, setSpeedState] = useState<PlaybackSpeed>(1);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const speedRef = useRef<PlaybackSpeed>(1);

  const update = useCallback(
    (patch: Partial<Omit<PlayerState, "visitId">>) => {
      setState((prev) => ({
        ...(prev.visitId === visitId ? prev : freshState(visitId)),
        ...patch,
      }));
    },
    [visitId],
  );

  // Đồng hồ tuyệt đối của rAF không phải state: chỉ reset khi đổi ca.
  useEffect(() => {
    timeRef.current = 0;
  }, [visitId]);

  const currentView = views[index] ?? null;
  const duration = currentView ? playbackDurationMs(currentView) : 0;
  const progress = duration > 0 ? Math.min(1, timeMs / duration) : 0;

  useEffect(() => {
    speedRef.current = speed;
  }, [speed]);

  useEffect(() => {
    if (!playing || duration <= 0) return;
    let frame = 0;
    let last = performance.now();
    let lastEmit = last;

    const tick = (now: number) => {
      const delta = now - last;
      last = now;
      const next = Math.min(
        duration,
        timeRef.current + delta * speedRef.current,
      );
      timeRef.current = next;

      if (next >= duration) {
        update({ timeMs: next });
        if (autoAdvance && index < views.length - 1) {
          timeRef.current = 0;
          update({ index: index + 1, timeMs: 0 });
        } else {
          update({ playing: false });
        }
        return;
      }
      if (now - lastEmit >= SAMPLE_UPDATE_MS) {
        lastEmit = now;
        update({ timeMs: next });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [
    autoAdvance,
    currentView?.contentViewId,
    duration,
    index,
    playing,
    update,
    views.length,
  ]);

  const seek = useCallback(
    (next: number) => {
      const value = clamp(next, 0, duration);
      timeRef.current = value;
      update({ timeMs: value });
    },
    [duration, update],
  );

  const selectView = useCallback(
    (next: number) => {
      if (next < 0 || next >= views.length) return;
      timeRef.current = 0;
      update({ index: next, timeMs: 0 });
    },
    [update, views.length],
  );

  const togglePlay = useCallback(() => {
    if (duration <= 0) return;
    if (playing) {
      update({ playing: false });
      return;
    }
    if (timeRef.current >= duration) {
      timeRef.current = 0;
      update({ timeMs: 0, playing: true });
      return;
    }
    update({ playing: true });
  }, [duration, playing, update]);

  const nextView = useCallback(() => {
    selectView(index + 1);
  }, [index, selectView]);

  const previousView = useCallback(() => {
    selectView(index - 1);
  }, [index, selectView]);

  const setSpeed = useCallback((value: PlaybackSpeed) => {
    setSpeedState(value);
  }, []);

  return {
    index,
    currentView,
    timeMs,
    duration,
    progress,
    playing,
    speed,
    autoAdvance,
    speeds: SPEEDS,
    setAutoAdvance,
    setSpeed,
    seek,
    selectView,
    togglePlay,
    nextView,
    previousView,
  };
}

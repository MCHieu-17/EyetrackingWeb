"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { GazeFrameResult } from "@/lib/gaze/frame-protocol";
import { onGazeDelivery } from "@/lib/gaze-sender";

export function useGazeQuality(
  presentationId: string | null,
  sessionId: string | undefined,
  enabled: boolean,
) {
  const stats = useRef({
    sent: 0, received: 0, dropped: 0, noFace: 0, accepted: 0, acknowledged: 0,
    lastResult: 0, lastAck: 0, noFaceSince: 0,
  });
  const [warning, setWarning] = useState<{ id: string; text: string } | null>(null);

  useEffect(() => {
    if (!presentationId || !enabled) return;
    const current = {
      sent: 0, received: 0, dropped: 0, noFace: 0, accepted: 0, acknowledged: 0,
      lastResult: performance.now(), lastAck: performance.now(), noFaceSince: 0,
    };
    stats.current = current;

    const resetTimers = () => {
      current.lastResult = current.lastAck = performance.now();
      current.noFaceSince = 0;
      setWarning(null);
    };
    const unsubscribe = onGazeDelivery((event) => {
      if (event.presentationId !== presentationId) return;
      const ack = (event.stored ?? 0) + (event.duplicate ?? 0);
      if (ack > 0) {
        current.lastAck = performance.now();
        current.acknowledged += ack;
      }
    });
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      const now = performance.now();
      const text = (
        now - current.lastResult >= 5_000
          ? "Chưa nhận được kết quả điểm nhìn. Hãy kiểm tra camera và kết nối."
          : current.noFaceSince && now - current.noFaceSince >= 5_000
            ? "Camera chưa nhận diện được khuôn mặt. Hãy nhìn vào màn hình và kiểm tra ánh sáng."
            : now - current.lastAck >= 10_000
              ? "Máy chủ chưa xác nhận dữ liệu điểm nhìn. Hãy báo người phụ trách buổi thu."
              : null
      );
      setWarning(text ? { id: presentationId, text } : null);
    }, 1_000);
    document.addEventListener("visibilitychange", resetTimers);
    return () => {
      unsubscribe();
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", resetTimers);
      if (current.sent || current.received) {
        const { sent, received, dropped, noFace, accepted, acknowledged } = current;
        console.info("Gaze capture", {
          sessionId, presentationId, sent, received, dropped, noFace, accepted, acknowledged,
        });
      }
    };
  }, [enabled, presentationId, sessionId]);

  const onSent = useCallback((id: string | null) => {
    if (enabled && id === presentationId) stats.current.sent += 1;
  }, [enabled, presentationId]);

  const onResult = useCallback((frame: GazeFrameResult, accepted: boolean) => {
    if (!enabled || frame.presentationId !== presentationId) return;
    const current = stats.current;
    current.received += 1;
    if (!accepted) {
      current.dropped += 1;
      return;
    }
    current.accepted += 1;
    current.lastResult = performance.now();
    if (frame.status === "no_face") {
      current.noFace += 1;
      current.noFaceSince ||= current.lastResult;
    } else {
      current.noFaceSince = 0;
    }
  }, [enabled, presentationId]);

  return { notice: enabled && warning?.id === presentationId ? warning.text : null, onSent, onResult };
}

"use client";

import { useEffect, useRef, useState } from "react";
import {
  gazeStreamUrl,
  getCalibrationScreenSnapshot,
  getStoredGazeSessionId,
} from "@/lib/api/calibration";
import { getGazeToken } from "@/lib/api/gaze-token";
import { transformGazePoint } from "@/lib/calibration-geometry";
import {
  buildFrameBlob,
  createFrameCapturer,
  type FrameCapturer,
} from "@/lib/gaze/capture";
import {
  parseGazeFrameResponse,
  type GazeFrameResult,
} from "@/lib/gaze/frame-protocol";

export type { GazeFrameResult } from "@/lib/gaze/frame-protocol";

type GazeSource = "real" | "simulated" | "off";

interface GazeFrameContext {
  presentationId: string | null;
  layoutGeneration: number;
  surface: "lesson" | "quiz";
}

interface UseGazeTrackerOptions {
  enabled: boolean;
  calibrated: boolean;
  /** Khoá học đang học; dùng để xin token ngắn hạn cho WebSocket gaze. */
  courseId?: string;
  /** Số frame/giây gửi lên service gaze; bỏ trống dùng mặc định 15. */
  fps?: number;
  onPoint: (x: number, y: number, source: GazeSource) => void;
  onSent?: (presentationId: string | null) => void;
  onFrame?: (frame: GazeFrameResult) => void;
  getContext?: () => GazeFrameContext | null;
  allowSimulation?: boolean;
}

interface GazeTrackerState {
  stream: MediaStream | null;
  source: GazeSource;
  faceMissing: boolean;
}

const DEFAULT_FPS = 15;

const MAX_BUFFERED_BYTES = 1024 * 1024;
const NO_FACE_WARNING_MS = 3_000;
const FACE_RESULT_TIMEOUT_MS = 2_500;

/** Khoảng cách giữa 2 frame (ms). Clamp 1..60 để tránh chia 0 / giá trị lạ. */
function frameIntervalMs(fps: number): number {
  const safe = Number.isFinite(fps) ? Math.min(60, Math.max(1, fps)) : DEFAULT_FPS;
  return 1000 / safe;
}

/**
 * Quy đổi toạ độ gaze từ viewport lúc calibration sang viewport hiện tại.
 *
 * Model gaze trả toạ độ chuẩn hoá theo viewport calibration. Khi cửa sổ bị
 * resize hoặc di chuyển, cùng một điểm nhìn vật lý sẽ có toạ độ chuẩn hoá
 * khác. Dùng hình chữ nhật vật lý của viewport (screenX/Y, innerWidth/Height)
 * để quy đổi. Zoom/fullscreen do display guard phát hiện và tạm dừng ghi gaze.
 */
function transformGazeToViewport(
  x: number,
  y: number,
): { x: number; y: number } {
  const cal = getCalibrationScreenSnapshot();
  if (!cal) return { x, y };
  return transformGazePoint(
    x,
    y,
    {
      width: cal.w,
      height: cal.h,
      screenX: cal.screenX,
      screenY: cal.screenY,
    },
    {
      width: window.innerWidth,
      height: window.innerHeight,
      screenX: window.screenX,
      screenY: window.screenY,
    },
  );
}

export function useGazeTracker({
  enabled,
  calibrated,
  courseId,
  fps,
  onPoint,
  onFrame,
  onSent,
  getContext,
  allowSimulation = true,
}: UseGazeTrackerOptions): GazeTrackerState {
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [source, setSource] = useState<GazeSource>("off");
  const [faceMissing, setFaceMissing] = useState(false);

  const onPointRef = useRef(onPoint);
  const onFrameRef = useRef(onFrame);
  const onSentRef = useRef(onSent);
  const getContextRef = useRef(getContext);
  // FPS nằm trong ref để config runtime về muộn không phải mở lại WebSocket.
  const fpsRef = useRef(fps ?? DEFAULT_FPS);
  // FPS tạm thời do server gợi ý khi quá tải; hết hạn thì quay lại FPS đích.
  const adaptiveFpsRef = useRef<number | null>(null);
  const adaptiveUntilRef = useRef(0);

  useEffect(() => {
    onPointRef.current = onPoint;
    onFrameRef.current = onFrame;
    onSentRef.current = onSent;
    getContextRef.current = getContext;
    fpsRef.current = fps ?? DEFAULT_FPS;
  });

  useEffect(() => {
    let disposed = false;
    let simTimer = 0;
    let streamCleanup: (() => void) | null = null;
    let activeWs: WebSocket | null = null;
    let finishActiveWs: ((result: "retry" | "abort") => void) | null = null;
    let delayTimer = 0;
    let wakeDelay: (() => void) | null = null;
    let capturer: FrameCapturer | null = null;

    const clearDelayWait = () => {
      if (delayTimer) {
        window.clearTimeout(delayTimer);
        delayTimer = 0;
      }
      const wake = wakeDelay;
      wakeDelay = null;
      wake?.();
    };

    const waitForDelay = (ms: number): Promise<void> =>
      new Promise((resolve) => {
        if (disposed) {
          resolve();
          return;
        }
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          if (delayTimer) {
            window.clearTimeout(delayTimer);
            delayTimer = 0;
          }
          wakeDelay = null;
          resolve();
        };
        delayTimer = window.setTimeout(finish, ms);
        wakeDelay = finish;
      });

    const closeActiveSocket = () => {
      const ws = activeWs;
      activeWs = null;
      const finish = finishActiveWs;
      finishActiveWs = null;
      finish?.("abort");

      if (!ws) return;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    };

    const stopCapturer = () => {
      capturer?.dispose();
      capturer = null;
    };

    /** FPS hiện tại: tạm hạ theo gợi ý server, hết hạn thì về FPS đích. */
    const effectiveFps = () => {
      const target = fpsRef.current;
      if (adaptiveFpsRef.current === null) return target;
      if (performance.now() >= adaptiveUntilRef.current) {
        adaptiveFpsRef.current = null;
        return target;
      }
      return Math.min(target, adaptiveFpsRef.current);
    };

    const startSimulation = () => {
      if (disposed) return;
      if (!allowSimulation) {
        setSource("off");
        return;
      }
      window.clearInterval(simTimer);
      simTimer = window.setInterval(() => {
        const x = 0.12 + Math.random() * 0.76;
        const y = 0.14 + Math.random() * 0.68;
        onPointRef.current(x, y, "simulated");
      }, 1800);
      setSource("simulated");
    };

    const runWsSession = (
      video: HTMLVideoElement,
      url: string,
      token: string,
      sequenceState: { value: number },
      onOpen?: () => void,
    ): Promise<"retry" | "abort"> =>
      new Promise<"retry" | "abort">((resolve) => {
        if (disposed) {
          resolve("abort");
          return;
        }

        let ws: WebSocket;
        try {
          // Token gửi qua subprotocol: browser không đặt được header tuỳ ý và
          // query string sẽ lọt vào access log của nginx/gaze.
          ws = new WebSocket(url, [token]);
        } catch {
          resolve("retry");
          return;
        }

        activeWs = ws;
        let settled = false;
        let sendTimer = 0;
        let noFaceSince: number | null = null;
        let lastNoFaceAt = 0;
        let faceTimer = 0;
        let faceWarningVisible = false;
        let visibilityChangedAt = 0;

        const resetFaceWarning = () => {
          if (noFaceSince === null) return;
          noFaceSince = null;
          window.clearTimeout(faceTimer);
          if (faceWarningVisible) {
            faceWarningVisible = false;
            setFaceMissing(false);
          }
        };

        const onVisibilityChange = () => {
          visibilityChangedAt = performance.now();
          resetFaceWarning();
        };

        const updateFaceWarning = (frame: GazeFrameResult) => {
          if (document.hidden || (
            frame.captureMonotonicNs !== null &&
            frame.captureMonotonicNs / 1e6 < visibilityChangedAt
          )) return;
          if (frame.status === "ok") {
            resetFaceWarning();
            return;
          }
          if (frame.status !== "no_face") return;

          const now = performance.now();
          if (now - lastNoFaceAt >= FACE_RESULT_TIMEOUT_MS) resetFaceWarning();
          noFaceSince ??= now;
          lastNoFaceAt = now;
          if (!faceWarningVisible && now - noFaceSince >= NO_FACE_WARNING_MS) {
            faceWarningVisible = true;
            setFaceMissing(true);
          }
          window.clearTimeout(faceTimer);
          faceTimer = window.setTimeout(resetFaceWarning, FACE_RESULT_TIMEOUT_MS);
        };
        document.addEventListener("visibilitychange", onVisibilityChange);

        const finish = (result: "retry" | "abort") => {
          if (settled) return;
          settled = true;
          document.removeEventListener("visibilitychange", onVisibilityChange);
          resetFaceWarning();
          if (sendTimer) {
            window.clearTimeout(sendTimer);
            sendTimer = 0;
          }
          if (activeWs === ws) activeWs = null;
          if (finishActiveWs === finish) finishActiveWs = null;
          if (!disposed && result === "retry") setSource("off");
          resolve(result);
        };
        finishActiveWs = finish;

        const scheduleSend = (delayMs = frameIntervalMs(effectiveFps())) => {
          if (disposed || settled) {
            if (disposed) finish("abort");
            return;
          }
          sendTimer = window.setTimeout(async () => {
            sendTimer = 0;
            // Mốc bắt đầu xử lý frame để bù vào nhịp gửi kế tiếp.
            const startedAt = performance.now();
            if (disposed || settled) {
              if (disposed) finish("abort");
              return;
            }
            // Tab ẩn: không capture/gửi (trình duyệt có thể trả frame đen và
            // vẫn tốn GPU server). Thử lại khi tab hiện lại.
            if (typeof document !== "undefined" && document.hidden) {
              scheduleSend(500);
              return;
            }
            if (ws.readyState !== WebSocket.OPEN) return;
            // Backpressure: bỏ frame nếu socket còn tồn đọng quá nhiều dữ liệu.
            if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
              scheduleSend();
              return;
            }

            // Lấy context trước khi capture để header khớp thời điểm frame.
            const context = getContextRef.current?.() ?? null;
            const blob = capturer ? await capturer.capture(video) : null;
            if (disposed || settled) {
              if (disposed) finish("abort");
              return;
            }

            if (blob && ws.readyState === WebSocket.OPEN) {
              const frameId =
                globalThis.crypto?.randomUUID?.() ??
                `frame-${Date.now()}-${sequenceState.value}`;
              const captureMonotonicNs = Math.round(performance.now() * 1e6);
              const eventTime = new Date().toISOString();
              const header = {
                v: 2,
                frameId,
                sequence: sequenceState.value,
                captureMonotonicNs,
                eventTime,
                presentationId: context?.presentationId ?? null,
                layoutGeneration: context?.layoutGeneration ?? 0,
                surface: context?.surface ?? "lesson",
                viewportWidth: window.innerWidth,
                viewportHeight: window.innerHeight,
                dpr: window.devicePixelRatio || 1,
              };
              const headerBytes = new TextEncoder().encode(
                JSON.stringify(header),
              );
              try {
                ws.send(buildFrameBlob(headerBytes, blob));
                sequenceState.value += 1;
                onSentRef.current?.(header.presentationId);
              } catch {
                finish(disposed ? "abort" : "retry");
                try {
                  ws.close();
                } catch {
                  /* ignore */
                }
                return;
              }
            }
            // Bù thời gian capture + encode vừa tốn để nhịp gửi thực tế đúng
            // FPS đặt (nếu xử lý mất ~15ms mà vẫn chờ đủ interval thì sẽ chậm
            // hơn). Floor 5ms để không busy-loop khi xử lý chậm hơn interval.
            const interval = frameIntervalMs(effectiveFps());
            const elapsed = performance.now() - startedAt;
            scheduleSend(Math.max(5, interval - elapsed));
          }, delayMs);
        };

        ws.onopen = () => {
          if (disposed || settled) {
            finish("abort");
            try {
              ws.close();
            } catch {
              /* ignore */
            }
            return;
          }
          // Một kết nối thành công phải reset ngân sách reconnect; nếu không,
          // vài lần rớt mạng rải rác trong phiên dài sẽ làm tracker bỏ cuộc.
          setSource("real");
          onOpen?.();
          scheduleSend();
        };

        ws.onmessage = (event: MessageEvent) => {
          if (disposed || settled) return;
          const frame = parseGazeFrameResponse(
            event.data,
            new Date().toISOString(),
          );
          if (!frame) return;
          // Camera feedback follows the socket across slides, even while AOI is pending.
          updateFaceWarning(frame);

          // Server gợi ý giảm FPS khi quá tải; giữ 10s rồi tự hồi phục.
          if (frame.suggestedFps !== null) {
            adaptiveFpsRef.current = frame.suggestedFps;
            adaptiveUntilRef.current = performance.now() + 10_000;
          }

          let currentX: number | null = null;
          let currentY: number | null = null;
          if (
            frame.status === "ok" &&
            frame.x !== null &&
            frame.y !== null
          ) {
            const point = transformGazeToViewport(frame.x, frame.y);
            currentX = point.x;
            currentY = point.y;
            if (disposed) return;
            onPointRef.current(point.x, point.y, "real");
          } else if (frame.status === "no_face") {
            onPointRef.current(-1, -1, "real");
          }
          if (disposed) return;
          onFrameRef.current?.({ ...frame, currentX, currentY });
        };

        ws.onclose = (event) => {
          if (!disposed && event.code === 1008) {
            setSource("off");
            finish("abort");
            return;
          }
          finish(disposed ? "abort" : "retry");
        };

        ws.onerror = () => {
          finish(disposed ? "abort" : "retry");
          try {
            ws.close();
          } catch {
            /* ignore */
          }
        };
      });

    const run = async () => {
      try {
        const media = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: "user",
            width: { ideal: 640 },
            height: { ideal: 480 },
          },
          audio: false,
        });
        if (disposed) {
          media.getTracks().forEach((track) => track.stop());
          return;
        }
        setStream(media);
        streamCleanup = () => media.getTracks().forEach((track) => track.stop());

        const video = document.createElement("video");
        video.muted = true;
        video.playsInline = true;
        video.srcObject = media;
        await video.play().catch(() => undefined);

        const startedAt = Date.now();
        while (
          !disposed &&
          video.videoWidth === 0 &&
          Date.now() - startedAt < 4000
        ) {
          await waitForDelay(100);
        }
        if (disposed) return;
        if (video.videoWidth === 0) {
          streamCleanup?.();
          streamCleanup = null;
          setStream(null);
          startSimulation();
          return;
        }

        const sessionId = getStoredGazeSessionId();
        if (disposed) return;
        if (!sessionId) {
          streamCleanup?.();
          streamCleanup = null;
          setStream(null);
          startSimulation();
          return;
        }

        // Sequence phải tăng liên tục trong một presentation, kể cả khi
        // WebSocket reconnect để batch không bị đảo thứ tự.
        const sequenceState = { value: 0 };
        capturer = createFrameCapturer();
        let attempts = 0;
        while (!disposed) {
          // Mỗi lần (re)connect lấy token; cache tự xin lại khi gần hết hạn.
          const token = courseId ? await getGazeToken(courseId) : null;
          if (disposed) return;
          if (!token) break;
          const result = await runWsSession(
            video,
            gazeStreamUrl(sessionId),
            token,
            sequenceState,
            () => {
              attempts = 0;
            },
          );
          if (result === "abort") break;
          attempts = Math.min(attempts + 1, 8);
          await waitForDelay(Math.min(30_000, 500 * 2 ** attempts) + Math.random() * 250);
          if (disposed) return;
        }
        if (!disposed) {
          stopCapturer();
          streamCleanup?.();
          streamCleanup = null;
          setStream(null);
          startSimulation();
        }
      } catch {
        if (!disposed) {
          stopCapturer();
          streamCleanup?.();
          streamCleanup = null;
          setStream(null);
          startSimulation();
        }
      }
    };

    const cleanup = () => {
      disposed = true;
      window.clearInterval(simTimer);
      simTimer = 0;
      clearDelayWait();
      closeActiveSocket();
      stopCapturer();
      streamCleanup?.();
      streamCleanup = null;
      setStream(null);
      setSource("off");
    };

    if (!enabled) {
      return;
    }

    if (!calibrated) {
      startSimulation();
      return cleanup;
    }

    void run();
    return cleanup;
  }, [enabled, calibrated, allowSimulation, courseId]);

  return { stream, source, faceMissing: enabled && calibrated && source === "real" && faceMissing };
}

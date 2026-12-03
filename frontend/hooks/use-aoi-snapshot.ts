"use client";

import { useEffect, useRef, useState } from "react";
import type { AoiRect } from "@/lib/api/aoi";
import {
  fittedImageTransform,
  type ImageTransform,
} from "@/lib/aoi/image-transform";
import { rememberLayout } from "@/lib/aoi/layout-registry";
import { aoiRectsKey, measureAoiRects } from "@/lib/aoi/measure";
import { aoiSnapshotCacheKey } from "@/lib/aoi/snapshot-key";
import { newGazeUuid } from "@/lib/gaze/uuid";

export interface AoiSnapshotState {
  snapshotId: string | null;
  presentationId: string | null;
  layoutGeneration: number;
  /** true khi layout hiện tại đã đo xong và có thể gắn vào sample gaze. */
  ready: boolean;
}

interface InternalAoiSnapshotState extends AoiSnapshotState {
  sessionId: string | null;
}

interface CommittedLayout {
  presentationId: string;
  key: string;
  layoutId: string;
  layoutNo: number;
}

const EMPTY_STATE: InternalAoiSnapshotState = {
  snapshotId: null,
  presentationId: null,
  sessionId: null,
  layoutGeneration: 0,
  ready: false,
};

const SLIDE_SELECTOR = '[data-aoi="slide"]';
const CHAT_SELECTOR = '[data-aoi="chatbot"]';

const IMAGE_RETRY_MS = 400;
/** Đo lại sau khi DOM ngừng thay đổi (chat stream, transition, animation). */
const MUTATION_QUIET_MS = 250;
const RESIZE_QUIET_MS = 200;
/** Chờ thêm để chắc bố cục đã ổn định trước khi cấp layout mới. */
const SETTLE_MS = 140;
/** Vùng ảnh nhỏ hơn ngưỡng này (px) coi như PDF chưa vẽ. */
const MIN_IMAGE_PX = 32;
// Cùng dung sai viewport của ImageTransformIn ở backend.
const VIEWPORT_TOLERANCE = 0.02;

function pageSizeOf(element: HTMLElement | null): { width: number; height: number } | null {
  const width = Number(element?.dataset.pdfWidth);
  const height = Number(element?.dataset.pdfHeight);
  if (!(width > 0) || !(height > 0)) return null;
  return { width, height };
}

function normalisedRect(rect: DOMRect, vw: number, vh: number): ImageTransform {
  return {
    left: rect.left / vw,
    top: rect.top / vh,
    width: rect.width / vw,
    height: rect.height / vh,
  };
}

function isPlausible(image: ImageTransform, vw: number, vh: number): boolean {
  return (
    image.width * vw >= MIN_IMAGE_PX &&
    image.height * vh >= MIN_IMAGE_PX &&
    image.left >= -VIEWPORT_TOLERANCE &&
    image.top >= -VIEWPORT_TOLERANCE &&
    image.left + image.width <= 1 + VIEWPORT_TOLERANCE &&
    image.top + image.height <= 1 + VIEWPORT_TOLERANCE
  );
}

/**
 * Vùng ảnh PDF đã vẽ, chuẩn hoá theo viewport.
 *
 * Chỉ tin hai nguồn: kích thước trang do `PdfPage` báo lên container
 * (`data-pdf-width/height`) hoặc canvas đã được đánh dấu `data-pdf-painted`.
 * Tuyệt đối không dùng rect của canvas chưa vẽ: trình duyệt trả kích thước
 * mặc định 300×150 và đó chính là nguyên nhân slide hiện bé tí khi replay.
 */
function paintedImageTransform(): ImageTransform | null {
  const slide = document.querySelector<HTMLElement>(SLIDE_SELECTOR);
  if (!slide) return null;
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!(vw > 0) || !(vh > 0)) return null;

  const page = pageSizeOf(slide);
  if (page) {
    const fitted = fittedImageTransform(
      slide.getBoundingClientRect(),
      page.width,
      page.height,
      vw,
      vh,
    );
    if (fitted && isPlausible(fitted, vw, vh)) return fitted;
  }

  const canvas = slide.querySelector<HTMLCanvasElement>("canvas");
  if (canvas?.dataset.pdfPainted === "1") {
    const rect = canvas.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const image = normalisedRect(rect, vw, vh);
      if (isPlausible(image, vw, vh)) return image;
    }
  }
  return null;
}

function imageKeyOf(image: ImageTransform | null): string {
  if (!image) return "";
  return [
    image.left.toFixed(3),
    image.top.toFixed(3),
    image.width.toFixed(3),
    image.height.toFixed(3),
  ].join(",");
}

function insideChat(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(CHAT_SELECTOR) !== null
  );
}

/**
 * Đo layout DOM và cấp `view_layouts` phía client cho presentation hiện tại.
 *
 * Khác bản cũ: không gọi API và **không tạm dừng ghi gaze**. Định nghĩa
 * layout được đính kèm batch gaze đầu tiên dùng nó, backend upsert trong
 * cùng transaction. Nhờ vậy đổi bố cục (mở chat, làm lại bài…) không còn
 * khoảng trống 0.5–1s mà sample mang layout cũ.
 *
 * Chỉ cấp layout mới khi hình học thực sự đổi và đã ổn định (đo hai lần liên
 * tiếp giống nhau), để chat stream theo từng token không sinh hàng loạt
 * layout rác.
 */
export function useAoiSnapshot({
  sessionId,
  presentationId,
  enabled,
  layoutKey,
  onBeforeSnapshot,
  onLayoutCommit,
  requireImageTransform = false,
}: {
  sessionId: string | null;
  presentationId: string | null;
  enabled: boolean;
  layoutKey?: string | null;
  /** Gọi ngay trước khi đổi layout: flush buffer để sample giữ layout cũ. */
  onBeforeSnapshot?: () => void;
  /**
   * Gọi đồng bộ ngay sau khi layout mới được cấp: caller cập nhật ref để frame
   * kế tiếp (có thể tới trước khi React commit state) đã mang layout mới.
   */
  onLayoutCommit?: (state: AoiSnapshotState) => void;
  /** Lesson cần canvas PDF đã render trước khi cấp layout đầu tiên. */
  requireImageTransform?: boolean;
}): AoiSnapshotState {
  const [state, setState] = useState<InternalAoiSnapshotState>(EMPTY_STATE);
  const [stateContext, setStateContext] = useState("");
  const committedRef = useRef<CommittedLayout | null>(null);
  const nextLayoutNoRef = useRef(1);
  const presentationRef = useRef<string | null>(null);
  const onBeforeRef = useRef(onBeforeSnapshot);
  const onCommitRef = useRef(onLayoutCommit);

  const desiredContext =
    sessionId && presentationId && enabled
      ? `${sessionId}:${presentationId}`
      : "";

  // Reset state ngay trong render khi đổi presentation hoặc tắt tracking để
  // không có frame nào thấy snapshot cũ ở trạng thái ready.
  if (stateContext !== desiredContext) {
    setStateContext(desiredContext);
    setState(
      desiredContext
        ? {
            snapshotId: null,
            presentationId,
            sessionId,
            layoutGeneration: 0,
            ready: false,
          }
        : EMPTY_STATE,
    );
  }

  useEffect(() => {
    onBeforeRef.current = onBeforeSnapshot;
  });

  useEffect(() => {
    onCommitRef.current = onLayoutCommit;
  });

  useEffect(() => {
    if (!sessionId || !presentationId || !enabled) return;

    // Presentation mới: layout của lượt xem mới bắt đầu lại từ layoutNo 1 và
    // bỏ layout đã commit của lượt trước (state đã reset ngay trong render).
    if (presentationRef.current !== presentationId) {
      presentationRef.current = presentationId;
      committedRef.current = null;
      nextLayoutNoRef.current = 1;
    }

    let disposed = false;
    let timer = 0;
    let pendingKey = "";
    let waitingForImage = false;

    const commit = (
      rects: AoiRect[],
      image: ImageTransform | null,
      key: string,
    ) => {
      const layoutNo = nextLayoutNoRef.current;
      nextLayoutNoRef.current = layoutNo + 1;
      const layoutId = newGazeUuid();
      rememberLayout({
        id: layoutId,
        layoutNo,
        imageTransform: image,
        rects,
      });
      committedRef.current = {
        presentationId,
        key,
        layoutId,
        layoutNo,
      };
      // Flush trước khi đổi layout id: sample đang giữ thuộc layout cũ.
      onBeforeRef.current?.();
      const nextState: AoiSnapshotState = {
        snapshotId: layoutId,
        presentationId,
        layoutGeneration: layoutNo,
        ready: true,
      };
      // Cập nhật ref đồng bộ: frame gaze kế tiếp có thể tới trước khi React
      // commit state, và nó phải mang layout mới chứ không phải layout cũ.
      onCommitRef.current?.(nextState);
      setState({ ...nextState, sessionId });
    };

    const evaluate = () => {
      if (disposed) return;
      const rects = measureAoiRects();
      const image = requireImageTransform ? paintedImageTransform() : null;
      if (requireImageTransform && !image) {
        if (!waitingForImage) {
          waitingForImage = true;
          onBeforeRef.current?.();
          const waiting = { ...EMPTY_STATE, presentationId };
          onCommitRef.current?.(waiting);
          setState({ ...waiting, sessionId });
        }
        schedule(IMAGE_RETRY_MS);
        return;
      }

      const key = aoiSnapshotCacheKey({
        sessionId,
        presentationId,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        layoutKey,
        rectsKey: aoiRectsKey(rects),
        imageKey: imageKeyOf(image),
      });

      const committed = committedRef.current;
      if (committed && committed.presentationId === presentationId) {
        if (committed.key === key) {
          if (waitingForImage) {
            waitingForImage = false;
            onCommitRef.current?.({
              presentationId,
              ready: true,
              snapshotId: committed.layoutId,
              layoutGeneration: committed.layoutNo,
            });
          }
          setState((prev) =>
            prev.presentationId === presentationId &&
            prev.sessionId === sessionId &&
            prev.ready &&
            prev.snapshotId === committed.layoutId
              ? prev
              : {
                  snapshotId: committed.layoutId,
                  presentationId,
                  sessionId,
                  layoutGeneration: committed.layoutNo,
                  ready: true,
                },
          );
          return;
        }
        if (key === pendingKey) {
          waitingForImage = false;
          commit(rects, image, key);
          return;
        }
        // Hình học vừa đổi: chờ thêm một nhịp để chắc bố cục đã ổn định.
        pendingKey = key;
        schedule(SETTLE_MS);
        return;
      }

      waitingForImage = false;
      // Layout đầu tiên của presentation: cấp ngay để không mất frame.
      commit(rects, image, key);
      pendingKey = "";
    };

    const schedule = (delay: number = MUTATION_QUIET_MS) => {
      if (disposed) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(evaluate, delay);
    };

    const observeRoot =
      document.querySelector<HTMLElement>('[data-aoi="reader-root"]') ??
      document.body;
    const observer = new MutationObserver((records) => {
      // Chat stream đổi text từng token và list chat tự cuộn: bỏ qua để bố
      // cục không bị đo lại liên tục. Panel chat mở/đóng vẫn được bắt vì
      // mutation xảy ra ở phần tử cha, không nằm trong [data-aoi="chatbot"].
      if (records.every((record) => insideChat(record.target))) return;
      schedule(MUTATION_QUIET_MS);
    });
    observer.observe(observeRoot, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: [
        "class",
        "style",
        "data-aoi",
        "data-pdf-width",
        "data-pdf-height",
        "data-pdf-painted",
      ],
    });

    const onScroll = (event: Event) => {
      if (insideChat(event.target)) return;
      schedule(MUTATION_QUIET_MS);
    };
    const onResize = () => schedule(RESIZE_QUIET_MS);

    window.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", onResize);
    schedule(0);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      observer.disconnect();
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onResize);
    };
  }, [sessionId, presentationId, enabled, layoutKey, requireImageTransform]);

  if (!sessionId || !presentationId || !enabled) {
    return {
      snapshotId: null,
      presentationId: null,
      layoutGeneration: 0,
      ready: false,
    };
  }

  if (
    state.sessionId !== sessionId ||
    state.presentationId !== presentationId
  ) {
    return {
      snapshotId: null,
      presentationId,
      layoutGeneration: 0,
      ready: false,
    };
  }

  return {
    snapshotId: state.snapshotId,
    presentationId: state.presentationId,
    layoutGeneration: state.layoutGeneration,
    ready: state.ready,
  };
}

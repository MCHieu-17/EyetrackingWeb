import type { GazeSurface } from "./frame-protocol";
import { newGazeUuid } from "./uuid";

export interface PresentationContextInput {
  sessionId: string;
  lessonId: string;
  surface: GazeSurface;
  slideId: string | null;
  slideIndex: number;
}

/**
 * Khoá định danh một presentation. Đổi bài/slide/quiz hoặc tạo session mới
 * đều tạo khoá mới; response createPresentation của khoá cũ không được phép
 * ghi đè context hiện tại.
 */
export function presentationContextKey({
  sessionId,
  lessonId,
  surface,
  slideId,
  slideIndex,
}: PresentationContextInput): string {
  const content =
    surface === "quiz" ? "quiz" : `${slideIndex}:${slideId ?? ""}`;
  return `${sessionId}:${lessonId}:${surface}:${content}`;
}

interface PresentationRequestToken {
  readonly id: number;
  readonly key: string;
}

export interface PresentationEntry {
  /** Khoá context lúc entry được tạo. */
  key: string;
  /** UUID gửi lên server; giữ nguyên khi retry cùng entry. */
  clientPresentationId: string;
  /** Thời điểm slide trở thành context hiện tại. */
  enteredAt: string;
}

/**
 * Entry của presentation hiện tại. Cùng key thì tái sử dụng UUID/thời điểm vào
 * (retry idempotent); khác key — kể cả quay lại slide cũ — luôn cấp UUID mới
 * để server tạo content view mới thay vì ghi đè lượt xem trước đó.
 */
export function presentationEntryFor(
  current: PresentationEntry | null,
  key: string,
): PresentationEntry {
  if (current?.key === key) return current;
  return {
    key,
    clientPresentationId: newGazeUuid(),
    enteredAt: new Date().toISOString(),
  };
}

/**
 * Theo dõi request presentation đang active. Mỗi lần `begin` sẽ vô hiệu hoá
 * mọi request trước đó, kể cả khi chúng resolve sau request mới.
 */
export function createPresentationRequestTracker() {
  let nextId = 0;
  let activeId = 0;
  let activeKey: string | null = null;

  return {
    begin(key: string): PresentationRequestToken {
      nextId += 1;
      activeId = nextId;
      activeKey = key;
      return { id: activeId, key };
    },
    invalidate(): void {
      nextId += 1;
      activeId = nextId;
      activeKey = null;
    },
    isActive(token: PresentationRequestToken): boolean {
      return token.id === activeId && token.key === activeKey;
    },
  };
}



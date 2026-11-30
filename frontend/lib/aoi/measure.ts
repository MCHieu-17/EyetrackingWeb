import type { AoiRect } from "@/lib/api/aoi";

/**
 * Đo rect thật của mọi phần tử `[data-aoi]` **đang hiển thị** và chuẩn hoá
 * theo viewport.
 *
 * Một `data-aoi` có thể xuất hiện nhiều lần (nhiều bong bóng chat user, nhiều
 * đoạn AI) → trả về nhiều rect cùng code. Backend lưu tất cả; khi mapping,
 * gaze rơi vào bất kỳ rect nào của code đó đều tính là hit.
 *
 * Chỉ phần tử người học thực sự nhìn thấy mới vào snapshot: bỏ phần tử ẩn
 * (`display`/`visibility`/`opacity`, `content-visibility`), phần tử bị khung
 * cuộn của ancestor cắt mất và phần tử còn quá ít diện tích trong viewport.
 * Nhờ vậy replay không vẽ khung của những thứ không có trên màn hình.
 */

/** Phần tử nhỏ hơn ngưỡng này (CSS px) coi như không đáng ghi. */
const MIN_VISIBLE_PX = 2;
/** Opacity dưới ngưỡng này coi như tàng hình (đang fade/ẩn bằng class). */
const MIN_OPACITY = 0.05;

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface VisibilityOptions {
  checkOpacity?: boolean;
  checkVisibilityCSS?: boolean;
}

type CheckVisibilityElement = Element & {
  checkVisibility?: (options?: VisibilityOptions) => boolean;
};

/** `Element.checkVisibility` có ở Chromium/Firefox mới; thiếu thì bỏ qua. */
function isCssVisible(el: HTMLElement): boolean {
  const check = (el as CheckVisibilityElement).checkVisibility;
  if (typeof check !== "function") return true;
  return check.call(el, { checkOpacity: true, checkVisibilityCSS: true });
}

/**
 * Cắt rect theo khung cuộn (`overflow ≠ visible`) của các ancestor.
 *
 * `getBoundingClientRect` trả vị trí layout, không trả phần nhìn thấy: một
 * bong bóng chat cuộn khỏi khung vẫn có rect nằm trong viewport và sẽ thành
 * vùng "ma" nếu không cắt. `position: fixed` không bị overflow của ancestor
 * cắt (trừ khi ancestor có transform) nên bỏ qua bước này, chỉ kẹp viewport.
 */
function clipToVisibleAncestors(el: HTMLElement, box: Box): Box | null {
  if (window.getComputedStyle(el).position === "fixed") return box;

  let current = el.parentElement;
  while (current && current !== document.documentElement) {
    const style = window.getComputedStyle(current);
    if (Number(style.opacity) < MIN_OPACITY) return null;

    const clipsX = style.overflowX !== "visible";
    const clipsY = style.overflowY !== "visible";
    if (clipsX || clipsY) {
      const frame = current.getBoundingClientRect();
      if (clipsX) {
        box.left = Math.max(box.left, frame.left);
        box.right = Math.min(box.right, frame.right);
      }
      if (clipsY) {
        box.top = Math.max(box.top, frame.top);
        box.bottom = Math.min(box.bottom, frame.bottom);
      }
      if (box.right <= box.left || box.bottom <= box.top) return null;
    }
    current = current.parentElement;
  }
  return box;
}

export function measureAoiRects(root: ParentNode = document): AoiRect[] {
  if (typeof window === "undefined") return [];
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  if (!(vw > 0) || !(vh > 0)) return [];

  const rects: AoiRect[] = [];
  root.querySelectorAll<HTMLElement>("[data-aoi]").forEach((el) => {
    const code = el.dataset.aoi?.trim();
    if (!code) return;
    if (!isCssVisible(el)) return;

    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const visible = clipToVisibleAncestors(el, {
      left: Math.max(0, rect.left),
      top: Math.max(0, rect.top),
      right: Math.min(vw, rect.right),
      bottom: Math.min(vh, rect.bottom),
    });
    if (!visible) return;

    const xMin = visible.left / vw;
    const yMin = visible.top / vh;
    const xMax = visible.right / vw;
    const yMax = visible.bottom / vh;
    if ((xMax - xMin) * vw < MIN_VISIBLE_PX) return;
    if ((yMax - yMin) * vh < MIN_VISIBLE_PX) return;

    rects.push({ code, xMin, yMin, xMax, yMax });
  });
  return rects;
}

/**
 * Khoá so sánh nhanh để tránh tạo snapshot trùng khi layout không đổi.
 *
 * `digits` mặc định 3 (~0.1% viewport, tức ~1px ở 1280px): bỏ qua rung lắc
 * sub-pixel để bong bóng chat phình theo từng token không sinh layout mới.
 */
export function aoiRectsKey(rects: AoiRect[], digits = 3): string {
  return rects
    .map(
      (r) =>
        `${r.code}:${r.xMin.toFixed(digits)},${r.yMin.toFixed(digits)},${r.xMax.toFixed(digits)},${r.yMax.toFixed(digits)}`,
    )
    .sort()
    .join("|");
}

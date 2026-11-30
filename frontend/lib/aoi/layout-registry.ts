import type { GazeBatchLayout } from "@/lib/api/student";

/**
 * Sổ tay layout do client tạo, dùng để đính kèm định nghĩa layout vào batch
 * gaze đầu tiên dùng nó. Nhờ vậy backend ghi `view_layouts` trong cùng
 * transaction với sample, không cần `POST /presentations/{id}/layouts` và
 * không có khoảng trống ngừng ghi gaze khi bố cục đổi.
 *
 * Chỉ giữ tối đa `MAX_ENTRIES` mục gần nhất để không rò rỉ bộ nhớ khi người
 * học mở một bài rất dài; batch đã nằm trong IndexedDB vẫn mang theo định
 * nghĩa của nó nên retry sau khi reload vẫn đúng.
 */
const MAX_ENTRIES = 64;
const registry = new Map<string, GazeBatchLayout>();

export function rememberLayout(layout: GazeBatchLayout): void {
  registry.delete(layout.id);
  registry.set(layout.id, layout);
  while (registry.size > MAX_ENTRIES) {
    const oldest = registry.keys().next();
    if (oldest.done) break;
    registry.delete(oldest.value);
  }
}

export function layoutDefinition(
  id: string | null | undefined,
): GazeBatchLayout | null {
  if (!id) return null;
  return registry.get(id) ?? null;
}

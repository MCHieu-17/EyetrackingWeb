import { expect, test } from "@playwright/test";
import { authenticate, fixtures } from "./support/fixtures";

test("teacher xem replay và tổng hợp từ dữ liệu gaze seed", async ({ page, request }) => {
  const data = fixtures();
  await authenticate(page, request, "teacher");
  await page.goto("/teacher");
  await expect(page).toHaveURL(/\/teacher/);
  await page.goto(
    `/teacher/courses/${data.course_id}?tab=visualization&mode=replay&visitId=${data.visit_id}`,
  );

  await expect(
    page.getByRole("button", { name: "Xem lại ca học" }),
  ).toBeVisible();
  await expect(page.getByText("2 lượt xem", { exact: true })).toBeVisible();
  await expect(page.getByText("20 gaze", { exact: true })).toBeVisible();
  await expect(page.getByText("Đang tải mẫu gaze…")).toBeHidden({
    timeout: 15_000,
  });

  // Layout seed phải hợp lệ: PDF dựng theo đúng vùng ảnh và không bị cảnh báo
  // "Layout ghi không hợp lệ" (rect 300×150 của canvas chưa paint).
  await expect(
    page.locator('[aria-label^="Màn hình ghi nhận"]'),
  ).toBeVisible();
  await expect(page.getByText("Layout ghi không hợp lệ")).toBeHidden();
  await expect(page.locator('[data-gaze-dot="true"]')).toBeVisible();

  // Chỉ vùng giao diện có trong snapshot layout mới được vẽ: AOI UI legacy
  // dạng rect tuyệt đối (không có `[data-aoi]` tương ứng) phải biến mất để
  // không đè lên AOI slide.
  for (const code of ["pdf", "sidebar", "topbar"]) {
    await expect(page.locator(`[data-aoi-box="${code}"]`)).toHaveCount(0);
  }
  await expect(page.locator('[data-aoi-box="slide"]')).toHaveCount(1);
  await expect(
    page.getByText("Không có snapshot vùng giao diện"),
  ).toBeHidden();

  await page.getByRole("button", { name: "Tổng hợp" }).click();
  await expect(
    page.getByRole("heading", { name: "Bản đồ nhiệt theo slide" }),
  ).toBeVisible();
  await expect(page.getByLabel("Lưới heatmap 24x24")).toBeVisible();
  await expect(page.getByText(/10 mẫu trong slide/)).toBeVisible();
});

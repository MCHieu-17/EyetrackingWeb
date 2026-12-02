import { expect, test } from "@playwright/test";
import { authenticate, deleteCourse } from "./support/fixtures";

test("teacher tạo khóa, thêm chương/bài và thấy checklist xuất bản", async ({
  page,
  request,
}) => {
  const title = `E2E Draft ${Date.now()}`;
  await authenticate(page, request, "teacher");
  await page.goto("/teacher");
  await expect(page).toHaveURL(/\/teacher/);

  await page.getByRole("link", { name: "Tạo khóa học" }).click();
  await page.fill("#new-course-title", title);
  await page.fill("#new-course-description", "Mô tả E2E");
  await page.getByRole("button", { name: "Tạo khóa học", exact: true }).click();

  await expect(page).toHaveURL(/\/teacher\/courses\/[0-9a-f-]+\?tab=content/);
  const courseId = new URL(page.url()).pathname.split("/")[3];

  await page
    .getByRole("button", { name: /Thêm chương|Tạo chương đầu tiên/ })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Đổi tên Chương 1" }),
  ).toHaveValue("Chương 1");

  await page.getByRole("button", { name: "Thêm nội dung" }).first().click();
  await page.getByRole("menuitem", { name: "Bài giảng (PDF)" }).click();
  await expect(
    page.getByRole("textbox", { name: "Tên bài giảng" }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Xuất bản", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Kiểm tra trước khi xuất bản" }),
  ).toBeVisible();
  await expect(page.getByText(/chưa có tài liệu PDF/).first()).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("link", { name: "Thông tin" }).click();
  const toggle = page.getByRole("switch", {
    name: "Bắt buộc hiệu chỉnh điểm nhìn cho cả khóa học",
  });
  await expect(toggle).toBeVisible();
  if (await toggle.isChecked()) {
    await toggle.click();
  }
  await expect(
    page.getByText("Đã tắt bắt buộc hiệu chỉnh."),
  ).toBeVisible();

  const cameraToggle = page.getByRole("switch", {
    name: "Hiển thị khung camera cho sinh viên trong cả khóa học",
  });
  await expect(cameraToggle).toBeVisible();
  await expect(cameraToggle).not.toBeChecked();
  await cameraToggle.click();
  await expect(
    page.getByText("Đã bật khung camera cho sinh viên."),
  ).toBeVisible();
  await cameraToggle.click();
  await expect(page.getByText("Đã tắt khung camera.")).toBeVisible();

  const chatbotToggle = page.getByRole("switch", {
    name: "Cho phép dùng trợ lý học tập cho cả khóa học",
  });
  await expect(chatbotToggle).toBeVisible();
  await expect(chatbotToggle).toBeChecked();
  await chatbotToggle.click();
  await expect(
    page.getByText("Đã tắt trợ lý học tập, sinh viên không thấy nút Trợ lý."),
  ).toBeVisible();
  await chatbotToggle.click();
  await expect(
    page.getByText("Đã bật trợ lý học tập cho khóa học."),
  ).toBeVisible();

  // Giới hạn thời gian mỗi slide: bật -> chỉnh số giây -> tắt.
  const dwellToggle = page.getByRole("switch", {
    name: "Bắt buộc xem đủ thời gian mỗi slide cho cả khóa học",
  });
  await expect(dwellToggle).toBeVisible();
  await expect(dwellToggle).not.toBeChecked();
  await dwellToggle.click();
  await expect(
    page.getByText("Đã bật: mỗi slide giữ tối thiểu 15 giây."),
  ).toBeVisible();

  const dwellSeconds = page.getByRole("spinbutton", {
    name: "Số giây tối thiểu phải ở lại mỗi slide",
  });
  await expect(dwellSeconds).toBeEnabled();
  await dwellSeconds.fill("2");
  await dwellSeconds.press("Enter");
  await expect(
    page.getByText("Đã lưu thiết lập thời gian mỗi slide."),
  ).toBeVisible();

  await dwellToggle.click();
  await expect(
    page.getByText("Đã tắt giới hạn thời gian mỗi slide."),
  ).toBeVisible();

  await page.getByRole("link", { name: "Học viên" }).click();
  await page.getByRole("button", { name: /Thêm học viên/ }).first().click();
  await expect(
    page.getByRole("heading", { name: "Thêm học viên vào khóa học" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  await deleteCourse(request, courseId);
});

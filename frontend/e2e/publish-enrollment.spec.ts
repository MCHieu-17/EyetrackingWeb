import { expect, test } from "@playwright/test";
import { deleteCourse, fixtures, storageStateFor } from "./support/fixtures";

test("giáo viên xuất bản PDF và ghi danh để học viên đọc được", async ({
  browser, request, baseURL,
}) => {
  const { draft_id: courseId } = fixtures();
  const teacher = await browser.newContext({
    baseURL, storageState: await storageStateFor(request, "teacher"),
  });
  const student = await browser.newContext({
    baseURL, storageState: await storageStateFor(request, "student"),
  });

  try {
    const editor = await teacher.newPage();
    await editor.goto(`/teacher/courses/${courseId}?tab=content`);
    await editor.getByRole("button", { name: "Xuất bản", exact: true }).click();
    const dialog = editor.getByRole("dialog", { name: "Xuất bản khóa học?" });
    await dialog.getByRole("button", { name: "Xuất bản", exact: true }).click();
    await expect(editor.getByText("Đã xuất bản khóa học.")).toBeVisible();

    await editor.getByRole("link", { name: "Học viên" }).click();
    await editor.getByRole("button", { name: /Thêm học viên/ }).first().click();
    const picker = editor.getByRole("dialog", { name: "Thêm học viên vào khóa học" });
    await picker.getByRole("textbox", { name: "Tìm học viên để thêm" }).fill("Sinh Viên Mẫu");
    await picker.getByRole("listitem").filter({ hasText: "Sinh Viên Mẫu" })
      .getByRole("button", { name: "Thêm", exact: true }).click();
    await expect(picker).toBeHidden();
    await expect(editor.getByText("Sinh Viên Mẫu", { exact: true })).toBeVisible();

    const reader = await student.newPage();
    await reader.goto(`/student/courses/${courseId}`);
    await expect(reader.getByRole("heading", { name: "PDF xuất bản E2E" })).toBeVisible();
    await expect(reader.locator('canvas[data-pdf-painted="1"]').first()).toBeVisible();
  } finally {
    await Promise.all([teacher.close(), student.close()]);
    await deleteCourse(request, courseId);
  }
});

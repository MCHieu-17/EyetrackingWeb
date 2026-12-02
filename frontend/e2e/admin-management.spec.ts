import { expect, test } from "@playwright/test";
import { apiToken, fixtures, storageStateFor } from "./support/fixtures";

/**
 * Tab "Phân công giáo viên" của trang quản trị: admin gán/bỏ giáo viên cho một
 * khóa học có sẵn từ seed E2E.
 */

const ADMIN_EMAIL = "admin@school.edu.vn";
const SECOND_TEACHER_EMAIL = "teacher2@school.edu.vn";

test.describe("admin quản lý giáo viên", () => {
  test("thêm rồi bỏ phân công giáo viên", async ({ browser, request }) => {
    const data = fixtures();
    const headers = {
      Authorization: `Bearer ${await apiToken(request, ADMIN_EMAIL)}`,
    };

    // Dọn phân công sót lại từ lần chạy trước để test lặp lại được.
    const current = await request.get(
      `/api/admin/courses/${data.course_id}/teachers`,
      { headers },
    );
    expect(current.ok(), "đọc phân công hiện tại").toBeTruthy();
    const assigned = (await current.json()).teachers as Array<{ id: string }>;
    for (const teacher of assigned) {
      await request.delete(
        `/api/admin/courses/${data.course_id}/teachers/${teacher.id}`,
        { headers },
      );
    }

    const context = await browser.newContext({
      storageState: await storageStateFor(request, "admin"),
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();

    await page.goto("/admin?tab=assignment");
    await expect(
      page.getByRole("tab", { name: /Phân công giáo viên/ }),
    ).toHaveAttribute("aria-selected", "true");

    await page.getByLabel("Tìm khóa học").fill(data.title);
    const titlePattern = new RegExp(
      data.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    );
    await page.getByRole("button", { name: titlePattern }).first().click();
    await expect(
      page.getByRole("heading", { name: data.title }),
    ).toBeVisible();

    await page.getByLabel("Tìm giáo viên để phân công").fill("teacher2");
    await page.getByRole("button", { name: "Thêm", exact: true }).first().click();
    await expect(page.getByText(/Đã phân công Giáo Viên Hai/)).toBeVisible();
    await expect(
      page.getByText(SECOND_TEACHER_EMAIL).first(),
    ).toBeVisible();

    await page.getByRole("button", { name: "Bỏ phân công" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Bỏ phân công" }).click();
    await expect(
      page.getByText(/Đã bỏ phân công Giáo Viên Hai/),
    ).toBeVisible();

    await context.close();
  });

  test("tab mặc định là nâng cấp, đổi tab cập nhật URL", async ({
    browser,
    request,
  }) => {
    const context = await browser.newContext({
      storageState: await storageStateFor(request, "admin"),
    });
    const page = await context.newPage();

    await page.goto("/admin");
    await expect(
      page.getByRole("tab", { name: /Nâng cấp giáo viên/ }),
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByLabel("Tìm sinh viên")).toBeVisible();

    await page.getByRole("tab", { name: /Phân công giáo viên/ }).click();
    await expect(page).toHaveURL(/\?tab=assignment/);
    await expect(page.getByLabel("Tìm khóa học")).toBeVisible();

    await context.close();
  });
});

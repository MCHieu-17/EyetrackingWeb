import { expect, test } from "@playwright/test";
import { fixtures, login } from "./support/fixtures";

test("quiz nhiều câu: chuyển câu chỉ còn đúng một đề", async ({ page }) => {
  const data = fixtures();
  await login(page, "student@school.edu.vn");
  await expect(page).toHaveURL(/\/student/);

  await page.getByText(data.title, { exact: true }).first().click();
  await page.getByRole("button", { name: "Bài tập nhiều câu", exact: true }).click();

  // Key trùng trong QuestionView từng làm React giữ lại đề câu cũ và nối đề
  // câu mới xuống dưới; mỗi lần chuyển câu phải còn đúng một <h2>.
  const prompts = page.locator('[data-aoi="quiz-question"] h2');
  await expect(prompts).toHaveCount(1);
  await expect(prompts.first()).toContainText("Câu một");

  await page.getByRole("button", { name: /^Tiếp/ }).click();
  await expect(prompts).toHaveCount(1);
  await expect(prompts.first()).toContainText("Câu hai");

  await page.getByRole("button", { name: "Trước" }).click();
  await expect(prompts).toHaveCount(1);
  await expect(prompts.first()).toContainText("Câu một");
});

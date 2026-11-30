import { expect, test } from "@playwright/test";
import { fixtures, storageStateFor } from "./support/fixtures";

/**
 * Cờ cấp khóa `showChatbot` = false phải ẩn hẳn nút "Trợ lý" ở reader của
 * học viên (không phải trạng thái "đang khóa" như khi làm bài tập).
 *
 * Dùng khóa riêng tạo bằng API để không đụng khóa seed (aoi-contract kiểm tra
 * hình học `chat-open-button` của khóa seed). Hai context dùng storage state
 * có sẵn để không tốn thêm lượt đăng nhập (rate limit 10/phút).
 */
test("giáo viên tắt trợ lý cấp khóa thì học viên không thấy nút Trợ lý", async ({
  browser,
  request,
  baseURL,
}) => {
  fixtures();
  const teacherState = await storageStateFor(request, "teacher");
  const studentState = await storageStateFor(request, "student");
  const teacher = await browser.newContext({ storageState: teacherState, baseURL });
  const student = await browser.newContext({ storageState: studentState, baseURL });
  const api = teacher.request;
  // Auth qua cookie cần double-submit CSRF cho mọi request ghi.
  const csrf = (await teacher.cookies()).find((c) => c.name === "csrf_token")?.value;
  if (!csrf) throw new Error("Thiếu cookie csrf_token của giáo viên");
  const headers = { "X-CSRF-Token": csrf };
  const title = `E2E Chatbot Off ${Date.now()}`;

  const created = await api.post("/api/teacher/courses", {
    headers,
    data: {
      title,
      description: "Kiểm tra ẩn trợ lý học tập cấp khóa",
      requireCalibration: false,
    },
  });
  expect(created.status()).toBe(201);
  const { id: courseId } = (await created.json()) as { id: string };

  try {
    // Xuất bản thẳng bằng PATCH metadata để reader mở được khóa (không cần
    // upload tài liệu cho kiểm tra nút trợ lý).
    const published = await api.patch(`/api/teacher/courses/${courseId}`, {
      headers,
      data: { status: "published", requireCalibration: false },
    });
    expect(published.ok()).toBeTruthy();

    const directory = await api.get(
      "/api/teacher/students?q=student%40school.edu.vn",
    );
    const [studentRow] = (await directory.json()) as { id: string }[];
    expect(studentRow?.id).toBeTruthy();
    const added = await api.post(
      `/api/teacher/courses/${courseId}/students`,
      { headers, data: { studentIds: [studentRow.id] } },
    );
    expect(added.status()).toBe(201);

    const off = await api.patch(`/api/teacher/courses/${courseId}/chatbot`, {
      headers,
      data: { showChatbot: false },
    });
    expect(off.ok()).toBeTruthy();

    const page = await student.newPage();
    await page.goto(`/student/courses/${courseId}`);
    await expect(page).toHaveURL(new RegExp(`/student/courses/${courseId}`));
    await expect(
      page.getByRole("link", { name: /Khóa học của tôi/ }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Mở trợ lý học tập" }),
    ).toHaveCount(0);
    await expect(page.getByText("Trợ lý đang khóa")).toHaveCount(0);

    const on = await api.patch(`/api/teacher/courses/${courseId}/chatbot`, {
      headers,
      data: { showChatbot: true },
    });
    expect(on.ok()).toBeTruthy();

    await page.reload();
    await expect(
      page.getByRole("button", { name: "Mở trợ lý học tập" }),
    ).toBeVisible();
  } finally {
    await api.delete(`/api/teacher/courses/${courseId}`, { headers });
    await teacher.close();
    await student.close();
  }
});

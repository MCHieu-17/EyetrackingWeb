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
  await expect(
    page.getByTestId("replay-visit-meta").getByText("20 gaze", { exact: true }),
  ).toBeVisible();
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

  // Bộ lọc ca học: tìm không khớp thì danh sách trống nhưng ca đang xem vẫn
  // mở (kèm cảnh báo ngoài bộ lọc); xoá từ khoá thì ca quay lại danh sách.
  const searchBox = page.getByLabel("Tìm ca học");
  await expect(searchBox).toBeVisible();
  await expect(page.locator(`[data-visit-id="${data.visit_id}"]`)).toBeVisible();
  await searchBox.fill("khong-co-sinh-vien-nay");
  await expect(
    page.getByText("Không có ca học nào khớp bộ lọc"),
  ).toBeVisible();
  await expect(page.getByText(/Ca đang xem nằm ngoài bộ lọc/)).toBeVisible();
  await searchBox.fill("");
  await expect(page.locator(`[data-visit-id="${data.visit_id}"]`)).toBeVisible();
  await expect(page.getByText(/Ca đang xem nằm ngoài bộ lọc/)).toBeHidden();

  await page.getByRole("button", { name: "Tổng hợp" }).click();
  await expect(
    page.getByRole("heading", { name: "Bản đồ nhiệt theo slide" }),
  ).toBeVisible();
  await expect(page.getByLabel("Bản đồ nhiệt độ gaze")).toBeVisible();
  await expect(page.getByText(/10 mẫu trong slide/)).toBeVisible();

  // Heatmap là canvas nội suy + làm mượt: phải có pixel được tô và nhiều mức
  // alpha khác nhau (bản lưới ô cứng cũ chỉ có đúng 1–2 mức alpha).
  const heatmapCanvas = page.getByLabel("Bản đồ nhiệt độ gaze");
  const measureHeatmap = () =>
    heatmapCanvas.evaluate((node) => {
      const canvas = node as HTMLCanvasElement;
      const context = canvas.getContext("2d");
      if (!context) return { levels: 0, opaque: 0 };
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      const alphas = new Set<number>();
      let opaque = 0;
      for (let index = 3; index < data.length; index += 4) {
        const alpha = data[index];
        if (alpha === 0) continue;
        opaque += 1;
        alphas.add(alpha);
      }
      return { levels: alphas.size, opaque };
    });
  await expect.poll(async () => (await measureHeatmap()).opaque).toBeGreaterThan(0);
  await expect.poll(async () => (await measureHeatmap()).levels).toBeGreaterThan(8);
});

test("replay thiếu layout giữ PDF đúng tỷ lệ và phân biệt trạng thái mẫu", async ({
  page,
  request,
}) => {
  const data = fixtures();
  await authenticate(page, request, "teacher");
  await page.route(`**/api/teacher/visits/${data.visit_id}/replay*`, async (route) => {
    const response = await route.fetch();
    const replay = await response.json();
    replay.views[0].viewport = { width: 400, height: 1400 };
    replay.views[0].layouts = [];
    replay.views[1].layouts = [];
    replay.views[1].sampleCount = 0;
    await route.fulfill({ response, json: replay });
  });

  let firstViewId: string | null = null;
  let releaseSamples: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => { releaseSamples = resolve; });
  await page.route(`**/api/teacher/visits/${data.visit_id}/samples?*`, async (route) => {
    const id = new URL(route.request().url()).searchParams.get("contentViewId");
    firstViewId ??= id;
    if (id === firstViewId) {
      await pending;
      await route.continue();
    } else {
      await route.fulfill({ status: 503, json: { detail: "Test" } });
    }
  });

  await page.goto(
    `/teacher/courses/${data.course_id}?tab=visualization&mode=replay&visitId=${data.visit_id}`,
  );
  await expect(page.getByText("Đang tải mẫu gaze…")).toBeVisible();
  await expect(page.getByText("Chưa ghi nhận mẫu gaze cho lượt xem này.")).toBeHidden();
  releaseSamples?.();

  const preview = page.locator('[data-pdf-preview="true"]');
  const canvas = preview.locator('canvas[data-pdf-painted="1"]');
  await expect(canvas).toBeVisible();
  await expect(page.getByText(/Còn \d+ mẫu gaze thô/)).toBeVisible();
  await expect(page.getByText("Toạ độ viewport")).toBeVisible();
  await expect(page.locator('[data-gaze-dot="true"], [data-aoi-box]')).toHaveCount(0);
  await expect.poll(() => preview.evaluate((node) => {
    const painted = node.querySelector("canvas");
    if (!painted) return null;
    const frame = node.getBoundingClientRect();
    const image = painted.getBoundingClientRect();
    const pageRatio = Number(painted.dataset.pdfWidth) / Number(painted.dataset.pdfHeight);
    return {
      withinHeightLimit: frame.height <= window.innerHeight * 0.6 + 2,
      canvasFillsFrame:
        Math.abs(frame.height - image.height) <= 8 &&
        Math.abs(frame.width - image.width) <= 8,
      usesPageRatio: Math.abs(frame.width / frame.height - pageRatio) < 0.02,
      frame: [frame.width, frame.height, getComputedStyle(node).aspectRatio],
      image: [image.width, image.height, pageRatio],
    };
  })).toMatchObject({
    withinHeightLimit: true,
    canvasFillsFrame: true,
    usesPageRatio: true,
  });

  await page.getByRole("button", { name: /Slide 2.*Không có mẫu/ }).click();
  await expect(page.getByText("Không tải được mẫu gaze của lượt xem này.")).toBeVisible();
  await expect(page.getByText("Chưa ghi nhận mẫu gaze cho lượt xem này.")).toBeHidden();
  await page.unroute(`**/api/teacher/visits/${data.visit_id}/samples?*`);
  await page.route(`**/api/teacher/visits/${data.visit_id}/samples?*`, async (route) => {
    await route.fulfill({ json: { samples: [], nextCursor: null } });
  });
  await page.reload();
  await page.getByRole("button", { name: /Slide 2.*Không có mẫu/ }).click();
  await expect(page.getByText("Chưa ghi nhận mẫu gaze cho lượt xem này.")).toBeVisible();
});

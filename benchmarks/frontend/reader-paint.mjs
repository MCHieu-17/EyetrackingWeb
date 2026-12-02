import fs from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";

const require = createRequire(new URL("../../frontend/package.json", import.meta.url));
const { chromium } = require("playwright");
const [base, fixturesPath, credentialsPath, output] = process.argv.slice(2);
const course = JSON.parse(fs.readFileSync(fixturesPath, "utf8")).ids.core_course_id;
const access = JSON.parse(fs.readFileSync(credentialsPath, "utf8")).student.token;
const url = new URL(`/student/courses/${course}`, base).href;
const browser = await chromium.launch({ headless: true });
const samples = [];

try {
  for (let index = 0; index < 4; index += 1) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await context.addCookies([{ name: "access_token", value: access, url: base }]);
      const page = await context.newPage();
      const start = performance.now();
      await page.goto(url, { waitUntil: "commit" });
      await page.locator('canvas[data-pdf-painted="1"]').first().waitFor({ timeout: 30_000 });
      if (index > 0) samples.push(Math.round(performance.now() - start));
    } finally {
      await context.close();
    }
  }
  const ordered = samples.toSorted((a, b) => a - b);
  fs.writeFileSync(output, JSON.stringify({
    count: samples.length,
    min_ms: ordered[0],
    median_ms: ordered[1],
    max_ms: ordered[2],
  }, null, 2) + "\n");
} finally {
  await browser.close();
}

/**
 * Dựng "bản đồ nhiệt" mượt kiểu heatmap thể thao từ lưới 24×24 của backend.
 *
 * Backend vẫn là nguồn sự thật: `content_views.heatmap_grid` là lưới 24×24 số
 * đếm sample trên slide (xem `backend/app/services/metrics.py`). Ở đây chỉ nội
 * suy + làm mượt + map màu để hiển thị; không ghi ngược DB, không đổi độ phân
 * giải lưu trữ, nên benchmark và test backend không bị ảnh hưởng.
 */

const HEATMAP_GRID = 24;

/** Cạnh canvas nội tại. CSS phóng to nên chỉ cần đủ mịn để nội suy. */
const FIELD_SIZE = 192;
/** Độ mượt tính theo ô lưới (1.2 ô ≈ quầng mềm, không nhoè cả slide). */
const SMOOTH_SIGMA = 1.2;
/** Dưới ngưỡng này coi như 0 để nhiễu 1–2 mẫu không thành quầng màu. */
const DENSITY_THRESHOLD = 0.06;
const MAX_ALPHA = 0.85;
const LOWER_PERCENTILE = 0.95;

/** Vị trí tương đối của 5 mốc màu trên thang mật độ 0..1. */
const STOP_POSITIONS = [0.05, 0.35, 0.6, 0.8, 1];

/** Trùng giá trị `--heatmap-ramp-1..5` trong `app/globals.css`. */
const FALLBACK_RAMP: Rgb[] = [
  { r: 37, g: 99, b: 235 },
  { r: 16, g: 185, b: 129 },
  { r: 234, g: 179, b: 8 },
  { r: 249, g: 115, b: 22 },
  { r: 220, g: 38, b: 38 },
];

type Rgb = { r: number; g: number; b: number };

/** Chuẩn hoá theo p95 thay vì max: một ô outlier không dồn cả slide về mốc thấp. */
function percentileScale(grid: number[][]): number {
  const positive: number[] = [];
  for (let y = 0; y < HEATMAP_GRID; y += 1) {
    const row = grid[y];
    if (!row) continue;
    for (let x = 0; x < HEATMAP_GRID; x += 1) {
      const value = row[x] ?? 0;
      if (value > 0) positive.push(value);
    }
  }
  if (positive.length === 0) return 0;
  positive.sort((a, b) => a - b);
  const index = Math.min(
    positive.length - 1,
    Math.max(0, Math.ceil(LOWER_PERCENTILE * positive.length) - 1),
  );
  return Math.max(1, positive[index]);
}

function buildDensity(grid: number[][], scale: number): Float32Array {
  const out = new Float32Array(HEATMAP_GRID * HEATMAP_GRID);
  for (let y = 0; y < HEATMAP_GRID; y += 1) {
    const row = grid[y];
    for (let x = 0; x < HEATMAP_GRID; x += 1) {
      const value = row ? row[x] ?? 0 : 0;
      if (value <= 0) continue;
      const normalized = value / scale;
      const density =
        (normalized - DENSITY_THRESHOLD) / (1 - DENSITY_THRESHOLD);
      if (density > 0) out[y * HEATMAP_GRID + x] = Math.min(1, density);
    }
  }
  return out;
}

function gaussianKernel(sigma: number): Float32Array {
  const radius = Math.max(1, Math.ceil(sigma * 2.5));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i += 1) {
    const weight = Math.exp(-(i * i) / (2 * sigma * sigma));
    kernel[i + radius] = weight;
    sum += weight;
  }
  for (let i = 0; i < kernel.length; i += 1) kernel[i] /= sum;
  return kernel;
}

/** Gaussian tách được (ngang rồi dọc) trên lưới 24×24, clamp ở biên. */
function blurDensity(input: Float32Array, sigma: number): Float32Array {
  const size = HEATMAP_GRID;
  const kernel = gaussianKernel(sigma);
  const radius = (kernel.length - 1) / 2;
  const horizontal = new Float32Array(input.length);
  const out = new Float32Array(input.length);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sx = Math.min(size - 1, Math.max(0, x + k));
        sum += input[y * size + sx] * kernel[k + radius];
      }
      horizontal[y * size + x] = sum;
    }
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      let sum = 0;
      for (let k = -radius; k <= radius; k += 1) {
        const sy = Math.min(size - 1, Math.max(0, y + k));
        sum += horizontal[sy * size + x] * kernel[k + radius];
      }
      out[y * size + x] = sum;
    }
  }
  return out;
}

/**
 * Gaussian làm hạ đỉnh mật độ (một ô đơn lẻ chỉ còn ~0.25 sau blur), nên phải
 * chuẩn hoá lại theo đỉnh để vùng tập trung nhất vẫn chạm mốc đỏ của ramp.
 */
function normalizeDensity(density: Float32Array): Float32Array {
  let peak = 0;
  for (let i = 0; i < density.length; i += 1) {
    if (density[i] > peak) peak = density[i];
  }
  if (peak <= 0) return density;
  const out = new Float32Array(density.length);
  for (let i = 0; i < density.length; i += 1) out[i] = density[i] / peak;
  return out;
}

/**
 * Lấy mẫu bilinear. Tâm ô lưới i nằm ở `(i + 0.5) / size` để quầng khớp đúng
 * vùng mà `metrics.py` đã đếm, không lệch nửa ô.
 */
function sampleDensity(density: Float32Array, u: number, v: number): number {
  const size = HEATMAP_GRID;
  const gx = Math.min(size - 1, Math.max(0, u * size - 0.5));
  const gy = Math.min(size - 1, Math.max(0, v * size - 0.5));
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const x1 = Math.min(size - 1, x0 + 1);
  const y1 = Math.min(size - 1, y0 + 1);
  const fx = gx - x0;
  const fy = gy - y0;
  const top =
    density[y0 * size + x0] * (1 - fx) + density[y0 * size + x1] * fx;
  const bottom =
    density[y1 * size + x0] * (1 - fx) + density[y1 * size + x1] * fx;
  return top * (1 - fy) + bottom * fy;
}

function parseColor(raw: string): Rgb | null {
  const parts = raw.trim().split(/[\s,]+/).map(Number);
  if (parts.length < 3) return null;
  const [r, g, b] = parts;
  if (![r, g, b].every((value) => Number.isFinite(value))) return null;
  return {
    r: Math.min(255, Math.max(0, Math.round(r))),
    g: Math.min(255, Math.max(0, Math.round(g))),
    b: Math.min(255, Math.max(0, Math.round(b))),
  };
}

function mixColor(from: Rgb, to: Rgb, ratio: number): Rgb {
  return {
    r: from.r + (to.r - from.r) * ratio,
    g: from.g + (to.g - from.g) * ratio,
    b: from.b + (to.b - from.b) * ratio,
  };
}

function rampColor(t: number, ramp: Rgb[]): Rgb {
  if (t <= STOP_POSITIONS[0]) return ramp[0];
  for (let i = 1; i < ramp.length; i += 1) {
    const start = STOP_POSITIONS[i - 1];
    const end = STOP_POSITIONS[i];
    if (t <= end) {
      return mixColor(ramp[i - 1], ramp[i], (t - start) / (end - start));
    }
  }
  return ramp[ramp.length - 1];
}

/**
 * Đọc ramp từ token CSS để legend và heatmap luôn cùng một thang màu.
 * Không tách bản `.dark` vì canvas PDF luôn vẽ trên nền trắng.
 */
function readRamp(): Rgb[] {
  if (typeof window === "undefined") return FALLBACK_RAMP;
  const styles = window.getComputedStyle(document.documentElement);
  return FALLBACK_RAMP.map((fallback, index) => {
    const parsed = parseColor(
      styles.getPropertyValue(`--heatmap-ramp-${index + 1}`),
    );
    return parsed ?? fallback;
  });
}

function densityToImageData(
  density: Float32Array,
  ramp: Rgb[],
  opacity: number,
): ImageData {
  const image = new ImageData(FIELD_SIZE, FIELD_SIZE);
  const data = image.data;
  const alphaScale = MAX_ALPHA * Math.min(1, Math.max(0, opacity));

  for (let py = 0; py < FIELD_SIZE; py += 1) {
    const v = (py + 0.5) / FIELD_SIZE;
    for (let px = 0; px < FIELD_SIZE; px += 1) {
      const t = sampleDensity(density, (px + 0.5) / FIELD_SIZE, v);
      if (t <= 0) continue;
      const color = rampColor(t, ramp);
      const offset = (py * FIELD_SIZE + px) * 4;
      data[offset] = color.r;
      data[offset + 1] = color.g;
      data[offset + 2] = color.b;
      // Alpha thấp ở rìa quầng nên không lộ cạnh ô như bản lưới vuông.
      data[offset + 3] = Math.round(
        Math.min(1, Math.pow(t, 0.85) * alphaScale) * 255,
      );
    }
  }
  return image;
}

/**
 * Vẽ heatmap lên canvas. Trả `false` khi không có dữ liệu hoặc không lấy được
 * context (canvas đã bị unmount) — caller không cần ném lỗi.
 */
export function drawHeatmapField(
  canvas: HTMLCanvasElement,
  grid: number[][],
  opacity: number,
): boolean {
  const scale = percentileScale(grid);
  if (scale <= 0) return false;

  const density = normalizeDensity(
    blurDensity(buildDensity(grid, scale), SMOOTH_SIGMA),
  );
  if (canvas.width !== FIELD_SIZE) canvas.width = FIELD_SIZE;
  if (canvas.height !== FIELD_SIZE) canvas.height = FIELD_SIZE;

  const context = canvas.getContext("2d");
  if (!context) return false;
  context.clearRect(0, 0, FIELD_SIZE, FIELD_SIZE);
  context.putImageData(
    densityToImageData(density, readRamp(), opacity),
    0,
    0,
  );
  return true;
}

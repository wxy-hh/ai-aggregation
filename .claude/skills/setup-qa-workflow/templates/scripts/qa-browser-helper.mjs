/**
 * QA 阶段 5 浏览器验收的仓库级薄辅助模块。
 *
 * 只封装跨特性通用机制，不封装任何业务路由或页面选择器：
 * - `resolveRepoRoot()`：从模块自身位置解析仓库根，摆脱 `ego-browser nodejs` 的 `cwd=/` 与不继承环境变量；
 * - `resolveBaseUrl()`：优先使用 `QA_WEB_URL`，否则通过 dev-port 实测地址；
 * - `acquireQaPage()`：按 TaskSpace ownership 接管或新建页面；
 * - `createMarker()` / `assertNoRateLimit()`：统一断言标记、退出码与 429 限流拦截；
 * - `captureTargetGeometry()`：硬断言后优先元素 `locator.screenshot()`，失败才按实际 DPR 退化裁剪视口；
 * - `captureMobileGeometry()`：在显式目标截图外增加移动视口设置与复位；
 * - `withAnonymousContext()`：为未登录或需清存储用例创建独立无痕上下文，并在结束或异常时强制关闭，不污染管理员会话。
 * - `assertTouchTargets44()` / `assertMotionDefined()` / `assertMediaUrlsValid()`：触控热区、动效收敛与媒体/链接探活。
 * - `ego-browser nodejs` 内联代码硬约束：脚本经 stdin 注入执行且默认 cwd=/、不继承环境变量且禁止外部相对 import；
 *   因此内联脚本中若需读取本仓文件或调用工具，必须以 `resolveRepoRoot()` 或绝对路径显式定位，且严禁劫持 `window.fetch`。
 * - 精确 390px 且含真实点击时优先原生 Playwright；仅复用桌面登录态时使用 ego-browser。
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';
import { redactSensitiveText } from './qa/falsify.mjs';

/** 仓库根绝对路径；不依赖 process.cwd() */
export function resolveRepoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
}

function normalizeBaseUrl(value) {
  try {
    const url = new URL(String(value ?? '').trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('协议必须是 http 或 https');
    return url.toString().replace(/\/$/, '');
  } catch (error) {
    throw new Error(`QA_WEB_URL 非法：${error.message}`);
  }
}

/** 优先读取 QA_WEB_URL，否则通过项目级 dev-port 探活解析地址 */
export async function resolveBaseUrl({ root = resolveRepoRoot(), env = process.env } = {}) {
  if (env.QA_WEB_URL) return normalizeBaseUrl(env.QA_WEB_URL);
  const devPortPath = path.join(root, 'tooling/scripts/dev-port.mjs');
  if (!existsSync(devPortPath)) {
    throw new Error('未设置 QA_WEB_URL 且项目不存在 tooling/scripts/dev-port.mjs，请通过环境变量 QA_WEB_URL 指定目标地址');
  }
  const result = spawnSync(process.execPath, [devPortPath, '--probe'], {
    cwd: root,
    env,
    encoding: 'utf8',
  });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  const matched = result.stdout?.match(/^WEB_URL=(.+)$/m)?.[1];
  if (result.error || result.status !== 0 || !matched) {
    throw new Error(`开发服务探活失败：${output || result.error?.message || '未返回 WEB_URL'}`);
  }
  return normalizeBaseUrl(matched);
}

/**
 * 登录态 1 秒快失败守卫：避免未登录重定向到登录页后继续傻等到全局超时。
 * @param {object} page 浏览器页面
 * @param {{ loginPath?: string, timeoutMs?: number }} [options]
 */
export async function assertAuthenticated(page, { loginPath = '/login', timeoutMs = 1000 } = {}) {
  let timer = null;
  const timeoutGuard = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`[AUTH_REQUIRED] 检查登录态超时（>${timeoutMs}ms），疑似页面挂起或未完成登录`)), timeoutMs);
  });
  const readUrl = async () => {
    if (typeof page?.url === 'function') {
      const val = await page.url();
      if (val) return String(val);
    }
    if (typeof page?.evaluate === 'function') {
      const val = await page.evaluate(() => window.location.href || window.location.pathname || '');
      if (val) return String(val);
    }
    return '';
  };
  let currentUrl;
  try {
    currentUrl = await Promise.race([readUrl(), timeoutGuard]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  let pathname = currentUrl;
  try {
    pathname = new URL(currentUrl, 'http://127.0.0.1').pathname;
  } catch {
    pathname = String(currentUrl).split(/[?#]/)[0];
  }
  const cleanLoginPath = loginPath.startsWith('/') ? loginPath : `/${loginPath}`;
  if (pathname === cleanLoginPath || pathname.startsWith(`${cleanLoginPath}/`)) {
    throw new Error(`[AUTH_REQUIRED] 当前页面未登录并已处于 ${pathname}；请先在可见窗口完成登录后再重跑脚本。`);
  }
  return { ok: true, url: currentUrl, pathname };
}

/**
 * 复用或新建 QA TaskSpace 的页面。
 * @param {{ listTaskSpaces: Function, taskSpace: Function, claimTaskSpace: Function, takeOverTaskSpace: Function }} api
 * @param {{ spaceName?: string, spaceId?: number }} [options]
 */
export async function acquireQaPage(api, { spaceName = 'qa-visible', spaceId } = {}) {
  const spaces = await api.listTaskSpaces();
  const entry = spaceId === undefined
    ? spaces.find((space) => space.name === spaceName)
    : spaces.find((space) => space.id === spaceId);

  let task;
  if (!entry) {
    task = await api.taskSpace(spaceName);
  } else if (entry.ownership === 'agentDelegatedToUser') {
    task = await api.takeOverTaskSpace(entry.id);
  } else if (entry.ownership === 'user') {
    task = await api.claimTaskSpace(entry.id);
  } else {
    task = await api.taskSpace(entry.id);
  }

  const pages = await task.pages();
  const page = pages[0] ?? await task.newPage();
  return { task, page };
}

/**
 * 输出结构化 QA_PROBE JSON 行，供 qa check 与 qa ship 声明式契约校验。
 * @param {{ finding?: string, tc?: string, assertion?: string, ok: boolean, observed?: Record<string, unknown>, reason?: string }} entry
 */
export function emitQaProbe({ finding, tc, assertion, ok, observed, reason } = {}) {
  const payload = {
    ...(tc ? { tc } : {}),
    ...(assertion ? { assertion } : {}),
    ...(finding ? { finding } : {}),
    ok: Boolean(ok),
    ...(observed && typeof observed === 'object' ? { observed } : {}),
    ...(reason ? { reason: String(reason) } : {}),
  };
  console.log(`QA_PROBE ${JSON.stringify(payload)}`);
  if (!payload.ok) process.exitCode = 1;
  return payload;
}

/** 断言标记：PASS 必须带非空实测值，并同步输出结构化 QA_PROBE 行；失败设置非零退出码 */
export function createMarker(tcId) {
  let failed = false;
  return {
    pass(assertion, observed, meta = {}) {
      const isObj = observed !== null && typeof observed === 'object' && !Array.isArray(observed);
      const value = isObj ? JSON.stringify(observed) : String(observed ?? '').trim();
      if (!value || (isObj && Object.keys(observed).length === 0)) {
        throw new Error(`[${tcId}-${assertion}] PASS 实测值不能为空`);
      }
      console.log(`[${tcId}-${assertion}] PASS 实测：${value}`);
      emitQaProbe({
        tc: tcId,
        assertion,
        finding: meta?.finding,
        ok: true,
        observed: isObj ? observed : { value },
      });
    },
    fail(assertion, reason, meta = {}) {
      failed = true;
      const msg = String(reason ?? '未提供原因');
      console.log(`[${tcId}-${assertion}] FAIL ${msg}`);
      emitQaProbe({
        tc: tcId,
        assertion,
        finding: meta?.finding,
        ok: false,
        reason: msg,
      });
      throw new Error(`[${tcId}-${assertion}] 断言失败`);
    },
    error(error) {
      failed = true;
      console.error(error?.stack ?? error);
    },
    async assertNoRateLimit(page, { response = null } = {}) {
      const status = typeof response?.status === 'function' ? response.status() : response?.status;
      const body = typeof page?.evaluate === 'function'
        ? await page.evaluate(() => document.body?.innerText ?? '')
        : '';
      if (status !== 429 && !String(body).includes('请求过于频繁')) return;
      failed = true;
      const reason = status === 429 ? 'HTTP 429 限流' : '页面显示「请求过于频繁」';
      console.error(`[${tcId}] FAIL ${reason}；停止验收，不得关闭生产限流或注入假响应。`);
      throw new Error(reason);
    },
    finish() {
      setTimeout(() => process.exit(failed ? 1 : 0), 100);
    },
    get failed() {
      return failed;
    },
  };
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const CRC_TABLE = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  return crc >>> 0;
});

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const chunk = Buffer.alloc(12 + data.length);
  chunk.writeUInt32BE(data.length, 0);
  name.copy(chunk, 4);
  data.copy(chunk, 8);
  chunk.writeUInt32BE(crc32(Buffer.concat([name, data])), 8 + data.length);
  return chunk;
}

function paethPredictor(left, up, upperLeft) {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) return left;
  return upDistance <= upperLeftDistance ? up : upperLeft;
}

/** 解码非隔行、8 位 RGBA PNG，返回未滤波的逐像素字节 */
export function decodePngRgba(input) {
  const png = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('PNG 签名无效');
  let offset = 8;
  let header = null;
  const idat = [];
  while (offset + 12 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > png.length) throw new Error('PNG 数据块不完整');
    const data = png.subarray(start, end);
    if (type === 'IHDR') header = data;
    if (type === 'IDAT') idat.push(data);
    offset = end + 4;
    if (type === 'IEND') break;
  }
  if (!header || header.length !== 13 || !idat.length) throw new Error('PNG 缺少 IHDR 或 IDAT');
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const channels = header[9] === 6 ? 4 : header[9] === 2 ? 3 : 0;
  if (header[8] !== 8 || !channels) throw new Error('仅支持 8 位 RGB/RGBA PNG');
  if (header[10] !== 0 || header[11] !== 0 || header[12] !== 0) throw new Error('仅支持非隔行的标准压缩 PNG');
  if (!width || !height) throw new Error('PNG 尺寸无效');
  let raw;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch (error) {
    throw new Error(`PNG IDAT 解压失败：${error.message}`);
  }
  const stride = width * channels;
  if (raw.length !== (stride + 1) * height) throw new Error('PNG 像素数据长度不匹配');
  const filtered = Buffer.alloc(stride * height);
  let cursor = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[cursor];
    cursor += 1;
    const rowStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const encoded = raw[cursor];
      cursor += 1;
      const left = x >= channels ? filtered[rowStart + x - channels] : 0;
      const up = y > 0 ? filtered[rowStart - stride + x] : 0;
      const upperLeft = y > 0 && x >= channels ? filtered[rowStart - stride + x - channels] : 0;
      let predictor = 0;
      if (filter === 1) predictor = left;
      else if (filter === 2) predictor = up;
      else if (filter === 3) predictor = Math.floor((left + up) / 2);
      else if (filter === 4) predictor = paethPredictor(left, up, upperLeft);
      else if (filter !== 0) throw new Error(`PNG 不支持的行过滤器：${filter}`);
      filtered[rowStart + x] = (encoded + predictor) & 0xff;
    }
  }
  if (channels === 4) return { width, height, pixels: filtered };
  const pixels = Buffer.alloc(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    pixels[index * 4] = filtered[index * 3];
    pixels[index * 4 + 1] = filtered[index * 3 + 1];
    pixels[index * 4 + 2] = filtered[index * 3 + 2];
    pixels[index * 4 + 3] = 255;
  }
  return { width, height, pixels };
}

function encodePngRgba({ width, height, pixels }) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0;
    pixels.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    PNG_SIGNATURE,
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 按 CSS 矩形与 DPR 从完整视口 PNG 裁出同一目标区域 */
export function cropPngViewport(input, rect, { deviceScaleFactor = 1 } = {}) {
  if (![rect?.x, rect?.y, rect?.width, rect?.height, deviceScaleFactor].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0 || deviceScaleFactor <= 0) {
    throw new Error('PNG 裁剪矩形或 DPR 无效');
  }
  const source = decodePngRgba(input);
  const x = Math.round(rect.x * deviceScaleFactor);
  const y = Math.round(rect.y * deviceScaleFactor);
  const width = Math.round(rect.width * deviceScaleFactor);
  const height = Math.round(rect.height * deviceScaleFactor);
  if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > source.width || y + height > source.height) {
    throw new Error(`PNG 裁剪区域越界：目标 ${width}×${height}+${x}+${y}，视口 ${source.width}×${source.height}`);
  }
  const pixels = Buffer.alloc(width * height * 4);
  for (let row = 0; row < height; row += 1) {
    const start = ((y + row) * source.width + x) * 4;
    source.pixels.copy(pixels, row * width * 4, start, start + width * 4);
  }
  return encodePngRgba({ width, height, pixels });
}

/** 校验目标 PNG 的尺寸、非透明像素方差与可选像素哈希 */
export function assertValidTargetPng(input, { width, height, expectedPixelHash } = {}) {
  const decoded = decodePngRgba(input);
  if ((width !== undefined && decoded.width !== width) || (height !== undefined && decoded.height !== height)) {
    throw new Error(`目标 PNG 尺寸不匹配：实测 ${decoded.width}×${decoded.height}，预期 ${width}×${height}`);
  }
  let count = 0;
  let sum = 0;
  let squaredSum = 0;
  for (let index = 0; index < decoded.pixels.length; index += 4) {
    if (decoded.pixels[index + 3] === 0) continue;
    const luminance = (decoded.pixels[index] * 299 + decoded.pixels[index + 1] * 587 + decoded.pixels[index + 2] * 114) / 1000;
    count += 1;
    sum += luminance;
    squaredSum += luminance * luminance;
  }
  const variance = count ? squaredSum / count - (sum / count) ** 2 : 0;
  if (!count || variance <= 0) throw new Error('目标 PNG 空白：非透明像素方差必须大于零');
  const pixelHash = createHash('sha256').update(decoded.pixels).digest('hex');
  if (expectedPixelHash && pixelHash !== expectedPixelHash) throw new Error('目标像素内容不匹配，疑似截到错误目标');
  return { width: decoded.width, height: decoded.height, nonTransparentPixels: count, variance, pixelHash };
}

/**
 * 显式视觉目标：probe 与截图共用 target，硬断言成功后按同一目标截图。
 * @param {object} page 支持元素截图或完整视口截图的页面
 * @param {{ target: string, screenshotPath: string, probe: Function, assert: Function, preclean?: Function, deviceScaleFactor?: number }} options
 */
export async function captureTargetGeometry(page, {
  target,
  screenshotPath,
  probe,
  assert: verify,
  preclean,
  deviceScaleFactor = null,
}) {
  if (typeof target !== 'string' || !target.trim()) throw new TypeError('必须提供非空视觉目标');
  if (typeof probe !== 'function') throw new TypeError('必须提供视觉目标 probe');
  if (typeof verify !== 'function') throw new TypeError('必须提供几何硬断言');
  if (typeof page?.keyboard?.press === 'function') await page.keyboard.press('Escape');
  if (typeof preclean === 'function') await preclean(page);
  const geometry = await page.evaluate(probe, target);
  await verify(geometry);
  if (geometry?.target !== target) throw new Error('几何目标与截图目标不一致');
  const rect = geometry.rect;
  if (![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)
    || rect.width <= 0 || rect.height <= 0) {
    throw new Error('视觉目标矩形无效');
  }
  if (typeof page?.locator === 'function') {
    try {
      await page.locator(target).screenshot({ path: screenshotPath });
      return geometry;
    } catch {
      // 元素截图不可用时退化为完整视口截图后的本地裁剪
    }
  }
  await page.screenshot({ path: screenshotPath });
  const viewport = await readFile(screenshotPath);
  let measuredCssWidth = null;
  if (deviceScaleFactor == null && typeof page.evaluate === 'function') {
    try {
      const innerWidth = await page.evaluate(() => window.innerWidth);
      if (Number.isFinite(innerWidth) && innerWidth > 0) measuredCssWidth = innerWidth;
    } catch {
      measuredCssWidth = null;
    }
  }
  const fallbackViewportWidth = typeof page.viewportSize === 'function' ? page.viewportSize()?.width : null;
  const cssWidth = measuredCssWidth ?? (fallbackViewportWidth > 0 ? fallbackViewportWidth : null);
  const actualScale = deviceScaleFactor ?? (cssWidth > 0 ? decodePngRgba(viewport).width / cssWidth : 1);
  await writeFile(screenshotPath, cropPngViewport(viewport, rect, { deviceScaleFactor: actualScale }));
  return geometry;
}

/**
 * 移动视口几何截图：按能力探测兼容 ego-browser（CDP）与 Playwright（setViewportSize）→ 显式目标几何断言与截图 → 复位视口。
 * @param {object} page 浏览器页面
 * @param {{ target: string, screenshotPath: string, width?: number, height?: number, probe: Function, assert: Function, deviceScaleFactor?: number }} options CDP 默认 DPR=2，其他分支按实际视口位图推断
 */
export async function captureMobileGeometry(page, {
  target,
  screenshotPath,
  width = 375,
  height = 667,
  deviceScaleFactor,
  probe,
  assert: verify,
}) {
  if (typeof target !== 'string' || !target.trim()) throw new TypeError('必须提供非空视觉目标');
  if (typeof probe !== 'function') throw new TypeError('必须提供视觉目标 probe');
  if (typeof verify !== 'function') throw new TypeError('必须提供几何硬断言');
  if (typeof page?.cdp === 'function') {
    const cdpScale = deviceScaleFactor ?? 2;
    await page.cdp('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: cdpScale,
      mobile: true,
    });
    try {
      return await captureTargetGeometry(page, { target, screenshotPath, probe, assert: verify, deviceScaleFactor: cdpScale });
    } finally {
      await page.cdp('Emulation.setDeviceMetricsOverride', {
        width: 0,
        height: 0,
        deviceScaleFactor: 0,
        mobile: false,
      });
    }
  }
  if (typeof page?.setViewportSize === 'function') {
    const previousViewport = typeof page.viewportSize === 'function' ? page.viewportSize() : null;
    await page.setViewportSize({ width, height });
    try {
      return await captureTargetGeometry(page, { target, screenshotPath, probe, assert: verify, deviceScaleFactor });
    } finally {
      if (previousViewport && Number.isFinite(previousViewport.width) && Number.isFinite(previousViewport.height)) {
        await page.setViewportSize(previousViewport);
      }
    }
  }
  throw new TypeError('页面对象既不支持 page.cdp 也不支持 page.setViewportSize，无法切换移动视口');
}

/**
 * 为清理存储或未登录隔离用例提供独立无痕匿名上下文（仅适用 Playwright），并在正常/异常退出后强制关闭，避免污染管理员已登录会话。
 * 使用 `ego-browser` 时严禁在复用管理员登录态的同一 TaskSpace 内清存储：纯未登录重定向/鉴权校验优先走 `api` 接缝（`fetch(url, { redirect: 'manual' })` 断言 `307`→`/login` 或 `401`）；需渲染未登录页面时另写独立 Playwright 脚本调本函数。
 * @param {{ newContext: Function }} browser Playwright Browser 实例
 * @param {(ctx: { context: object, page: object }) => Promise<*>} fn 隔离执行回调
 * @param {object} [contextOptions] 额外透传给 newContext 的选项（默认强制清除 storageState）
 */
export async function withAnonymousContext(browser, fn, contextOptions = {}) {
  if (typeof browser?.newContext !== 'function') {
    throw new TypeError('withAnonymousContext 需要具备 newContext 方法的浏览器实例');
  }
  if (typeof fn !== 'function') {
    throw new TypeError('withAnonymousContext 需要传入回调函数');
  }
  const context = await browser.newContext({ storageState: undefined, ...contextOptions });
  try {
    const page = await context.newPage();
    return await fn({ context, page });
  } finally {
    await context.close().catch(() => {});
  }
}

/**
 * v4.1 · 决策 5：阶段 5 通用浏览器黑匣子诊断（双栈）。
 *
 * 包装 fn：fn 抛错时在 <featureDir>/_qa/debug/ 落盘一份已脱敏的诊断现场，
 * fn 正常返回时不落盘（失败/成功双态）。`_qa/debug/` 不在代码作用域
 * `computeCodeTreeOid` 范围内，故不污染代码指纹与对账。
 *
 * - Playwright 分支：page.on('response'/'console'/'pageerror') 采最近 5 条 HTTP>=400 与最近 5 条报错；
 * - ego-browser 分支：page.cdp 先试探 Network.enable，能订阅则 best-effort 采响应体；
 *   不能则降级 page.evaluate 读 performance.getEntriesByType('resource') 的 responseStatus>=400 条目，
 *   只保证给出失败 URL/状态码 + DOM 可见交互元素，不保证响应体；绝不劫持 window.fetch。
 * - 防泄露：绝不打印请求/响应头，响应体只截前 250 字；整段诊断文本统一执行一次
 *   redactSensitiveText() 掩码（替换为 [REDACTED]，只掩码不阻断）。
 *
 * @param {object} page 浏览器页面（Playwright Page 或 ego-browser 页面替身）
 * @param {Function} fn 被包装的验收回调
 * @param {{ featureDir?: string, now?: Date, screenShot?: Function }} [options]
 */
export async function withFailureDiagnostics(page, fn, options = {}) {
  if (typeof fn !== 'function') throw new TypeError('withFailureDiagnostics 需要传入回调函数');
  const featureDir = options.featureDir || process.cwd();
  const debugDir = path.join(featureDir, '_qa', 'debug');
  const isPlaywright = typeof page?.on === 'function';
  const responses = [];
  const errors = [];
  const listeners = [];

  const pushBounded = (list, item) => {
    list.push(item);
    if (list.length > 5) list.shift(); // 只保留最近 5 条
  };
  const statusOf = (r) => (typeof r?.status === 'function' ? r.status() : r?.status);
  // Playwright Response.text() 返回 Promise；也可能注入同步字符串（测试替身/兼容形态）。
  // 统一 async + await：同步值原样、Promise 解析、rejected 兜成空串，绝不把 [object Promise]
  // 写进诊断，也不让响应体异常形成未处理拒绝、掩盖原始断言失败。
  const bodyOf = async (r) => {
    try {
      const text = typeof r?.text === 'function' ? await r.text() : String(r?.body ?? '');
      return String(text).slice(0, 250); // 响应体只截前 250 字
    } catch {
      return '';
    }
  };

  if (isPlaywright) {
    const onResponse = (r) => {
      const status = Number(statusOf(r));
      if (Number.isFinite(status) && status >= 400) {
        // bodyOf 返回 Promise（Playwright 响应体异步）；存 Promise，落盘前统一 await 解析。
        pushBounded(responses, { url: String(r?.url?.() ?? r?.url ?? ''), status, body: bodyOf(r) });
      }
    };
    const onConsole = (msg) => {
      if (msg?.type?.() === 'error' || msg?.type === 'error') {
        pushBounded(errors, String(msg?.text?.() ?? msg?.text ?? msg));
      }
    };
    const onPageError = (err) => pushBounded(errors, String(err?.stack ?? err));
    for (const [event, handler] of [['response', onResponse], ['console', onConsole], ['pageerror', onPageError]]) {
      page.on(event, handler);
      listeners.push([event, handler]);
    }
  } else if (page?.cdp) {
    // ego-browser：试探 session 形态的 page.cdp() + Network.enable（与 captureMobileGeometry 的两参
    // page.cdp(method, params) 不同；若宿主无 session 形态则 catch 后走下方 performance 只读降级，不保证响应体）
    try {
      const session = await page.cdp();
      if (session?.send) {
        await session.send('Network.enable');
        session.on?.('Network.responseReceived', async ({ response, requestId }) => {
          const status = Number(response?.status);
          if (!Number.isFinite(status) || status < 400) return;
          let body = '';
          try { body = (await session.send('Network.getResponseBody', { requestId })).body ?? ''; } catch { body = ''; }
          pushBounded(responses, { url: String(response?.url ?? ''), status, body: String(body).slice(0, 250) });
        });
      }
    } catch {
      // Network.enable 试探失败：不报错、不劫持 fetch，走 performance 降级（在落盘时读取）
    }
  }

  const detach = () => {
    for (const [event, handler] of listeners) {
      try { page.off?.(event, handler); } catch { /* 忽略卸载异常 */ }
    }
  };

  let thrown = null;
  try {
    return await fn();
  } catch (error) {
    thrown = error;
  } finally {
    detach();
  }

  // 仅失败态落盘。以下采集全部 best-effort，任何单项失败都不阻断原错误抛出。
  const safe = async (promise, fallback) => { try { return await promise; } catch { return fallback; } };
  let url = '';
  let viewport = null;
  let elements = [];
  let screenshotPath = '';
  try {
    url = isPlaywright ? await safe(page.url?.(), '') : await safe(page.evaluate?.(() => location.href), '');
    viewport = isPlaywright
      ? await safe(page.viewportSize?.(), null)
      : await safe(page.evaluate?.(() => ({ width: innerWidth, height: innerHeight })), null);
    elements = await safe(page.evaluate?.(() => {
      const out = [];
      for (const el of document.querySelectorAll('button, a, input, select, textarea, [role], [aria-label], [placeholder]')) {
        const box = el.getBoundingClientRect();
        const visible = box.width > 0 && box.height > 0 && getComputedStyle(el).visibility !== 'hidden';
        if (!visible) continue;
        out.push({
          role: el.getAttribute('role') || el.tagName.toLowerCase(),
          ariaLabel: el.getAttribute('aria-label') || '',
          placeholder: el.getAttribute('placeholder') || '',
          visible,
        });
        if (out.length >= 20) break;
      }
      return out;
    }), []);
    if (!responses.length && !isPlaywright) {
      // 降级：从 performance resource entries 取 responseStatus >= 400
      const perf = await safe(page.evaluate?.(() => performance.getEntriesByType('resource')
        .filter((e) => (e.responseStatus ?? 0) >= 400)
        .map((e) => ({ url: e.name, status: e.responseStatus }))), []);
      for (const p of perf.slice(-5)) pushBounded(responses, { url: p.url, status: p.status, body: '' });
    }
  } catch { /* 采集失败不阻断 */ }

  const stamp = (options.now instanceof Date ? options.now : new Date()).toISOString().replace(/[:.]/g, '-');
  const diagPath = path.join(debugDir, `diagnostic-${stamp}.txt`);
  const shotPath = path.join(debugDir, `failure-${stamp}.png`);
  try {
    await mkdir(debugDir, { recursive: true });
    if (typeof options.screenShot === 'function') {
      await safe(options.screenShot(shotPath), null);
      screenshotPath = shotPath;
    } else if (typeof page?.screenshot === 'function') {
      await safe(page.screenshot({ path: shotPath }), null);
      screenshotPath = shotPath;
    }
  } catch { /* 截图失败不阻断诊断写入 */ }

  // Playwright 分支的响应体是 Promise：落盘前统一 await 解析成字符串，保证诊断里是真实
  // 文本而非 [object Promise]；字符串分支（ego / performance 降级）await 后原样不变。
  // bodyOf 内部已 catch，故此处不会抛、不会掩盖原始断言失败。
  for (const item of responses) {
    try { item.body = String(await item.body ?? ''); } catch { item.body = ''; }
  }

  const section = (title, lines) => [`## ${title}`, ...(lines.length ? lines : ['（无）'])].join('\n');
  const raw = [
    `诊断时间：${stamp}`,
    `当前 URL：${url}`,
    `视口：${viewport ? `${viewport.width}x${viewport.height}` : '未知'}`,
    `浏览器栈：${isPlaywright ? 'Playwright' : 'ego-browser（Network 响应体 best-effort）'}`,
    '',
    section('最近 5 条 HTTP>=400 响应', responses.map((r) => `- ${r.status} ${r.url}${r.body ? ` | body(250): ${r.body}` : ''}`)),
    '',
    section('最近 5 条 console/pageerror 报错', errors.map((e) => `- ${e}`)),
    '',
    section('可见交互元素摘要', elements.map((e) => `- role=${e.role} aria-label=${e.ariaLabel} placeholder=${e.placeholder} visible=${e.visible}`)),
    '',
    `失败截图：${screenshotPath || '（未生成）'}`,
  ].join('\n');
  // 整段统一脱敏一次：URL 查询串、高熵令牌、堆栈中的凭据一律替换为 [REDACTED]
  await writeFile(diagPath, redactSensitiveText(raw), 'utf8');
  throw thrown;
}

/**
 * 触控热区 ≥44×44px 浏览器实测探针（覆盖显式尺寸与 after:-inset 伪元素扩展热区）
 * @param {object} page 浏览器页面对象
 * @param {{ selectors?: string[], minPx?: number, ignoreHidden?: boolean }} [options]
 */
export async function assertTouchTargets44(page, {
  selectors = ['button', 'a[href]', '[role="button"]', 'input[type="checkbox"]', 'input[type="radio"]', '[role="checkbox"]', '[role="switch"]'],
  minPx = 44,
  ignoreHidden = true,
} = {}) {
  if (typeof page?.evaluate !== 'function') throw new Error('assertTouchTargets44 需要有效的 page.evaluate');
  const violations = await page.evaluate(({ sels, minSize, skipHidden }) => {
    const bad = [];
    for (const el of document.querySelectorAll(sels.join(','))) {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
      if (skipHidden && !visible) continue;
      const afterStyle = getComputedStyle(el, '::after');
      const hasAfterExpansion = afterStyle && afterStyle.content && afterStyle.content !== 'none'
        && afterStyle.position === 'absolute'
        && (parseFloat(afterStyle.width) >= minSize && parseFloat(afterStyle.height) >= minSize);
      if (hasAfterExpansion) continue;
      const labelEl = typeof el.closest === 'function' ? el.closest('label') : null;
      const tapRect = labelEl ? labelEl.getBoundingClientRect() : null;
      if (tapRect && tapRect.width >= minSize && tapRect.height >= minSize) continue;
      if (rect.width < minSize || rect.height < minSize) {
        bad.push({
          tag: el.tagName.toLowerCase(),
          testId: el.getAttribute('data-testid') || '',
          label: el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 32),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    }
    return bad;
  }, { sels: selectors, minSize: minPx, skipHidden: ignoreHidden });

  if (violations.length) {
    throw new Error(`TOUCH_TARGET_LT_${minPx}：发现 ${violations.length} 个交互控件低于 ${minPx}px：${JSON.stringify(violations)}`);
  }
  return { ok: true, minPx };
}

/**
 * 动效曲线与 reduced-motion 实测探针（校验声明了非零且 ≤maxMs 的过渡/动画）
 * @param {object} page 浏览器页面对象
 * @param {{ selector: string, maxMs?: number }} options
 */
export async function assertMotionDefined(page, { selector, maxMs = 300 } = {}) {
  if (!selector) throw new Error('assertMotionDefined 缺少 selector 参数');
  const info = await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const style = getComputedStyle(el);
    const parseMs = (raw) => Math.max(0, ...String(raw || '0s').split(',').map((s) => {
      const t = s.trim();
      const val = t.endsWith('ms') ? parseFloat(t) : parseFloat(t) * 1000;
      return Number.isFinite(val) ? val : 0;
    }));
    return {
      transitionMs: parseMs(style.transitionDuration),
      animationMs: parseMs(style.animationDuration),
      reducedMotion: window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false,
    };
  }, selector);
  if (!info) throw new Error(`MOTION_TARGET_MISSING：未找到动效目标元素 ${selector}`);
  const effectiveMs = Math.max(info.transitionMs, info.animationMs);
  if (!Number.isFinite(effectiveMs) || (!info.reducedMotion && (effectiveMs <= 0 || effectiveMs > maxMs))) {
    throw new Error(`MOTION_OUT_OF_BUDGET：${selector} 动效时长 ${effectiveMs}ms 不在 (0, ${maxMs}]ms 范围内`);
  }
  return { ok: true, ...info, effectiveMs };
}

/**
 * 媒体与导航链接 DOM 静态探针（拦截图片加载失败、视频无源/解码错/无可用源、空 href、跨域或命中禁用前缀的链接）
 * @param {object} page 浏览器页面对象
 * @param {{ selector?: string, allowExternal?: boolean, forbiddenHrefPrefixes?: string[] }} [options]
 */
export async function assertMediaUrlsValid(page, { selector = 'img, video, a[href]', allowExternal = true, forbiddenHrefPrefixes = [] } = {}) {
  if (typeof page?.evaluate !== 'function') throw new Error('assertMediaUrlsValid 需要有效的 page.evaluate');
  const broken = await page.evaluate(({ sel, allowExt, forbiddenPrefixes }) => {
    const list = [];
    for (const el of document.querySelectorAll(sel)) {
      const tag = el.tagName.toLowerCase();
      if (tag === 'img') {
        const src = el.getAttribute('src') || '';
        if (!src || (el.complete && el.naturalWidth === 0)) list.push({ tag, src, reason: '图片加载失败或 naturalWidth=0' });
      } else if (tag === 'video') {
        const src = el.getAttribute('src') || el.querySelector('source')?.getAttribute('src') || '';
        if (!src || el.error || (el.readyState === 0 && el.networkState === 3)) {
          list.push({ tag, src, reason: '视频源缺失、无可用源或解码出错' });
        }
      } else if (tag === 'a') {
        const href = (el.getAttribute('href') || '').trim();
        if (!href || href === '#' || href.startsWith('javascript:')) {
          list.push({ tag, href, reason: '链接目标为空或无效占位' });
        } else if (forbiddenPrefixes.some((p) => href.startsWith(p))) {
          list.push({ tag, href, reason: '链接命中禁止前缀（疑为错误占位或死链）' });
        } else if (!allowExt && /^https?:\/\//i.test(href) && !href.startsWith(location.origin)) {
          list.push({ tag, href, reason: '不允许跨域外链' });
        }
      }
    }
    return list;
  }, { sel: selector, allowExt: allowExternal, forbiddenPrefixes: forbiddenHrefPrefixes });
  if (broken.length) {
    throw new Error(`BROKEN_MEDIA_OR_LINK：发现 ${broken.length} 处媒体或链接异常：${JSON.stringify(broken)}`);
  }
  return { ok: true };
}

/** 统一运行浏览器探针并确保失败必定传播非零退出码 */
export async function runBrowserProbe(tcId, fn) {
  const marker = createMarker(tcId);
  try {
    await fn(marker);
  } catch (err) {
    marker.error(err);
  } finally {
    process.exitCode = marker.failed ? 1 : 0;
    marker.finish();
  }
}

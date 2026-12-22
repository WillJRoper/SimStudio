// Open the running dev server as a phone and a tablet, with touch, and save a picture of each.
// Usage: npm run dev, then node scripts/phone.mjs [url]. Pictures go to phone-shots/.
import { chromium, devices } from "playwright";

const url = process.argv[2] ?? "http://localhost:5179/";
// ponytail: the installed Chrome, since it has WebGPU; Playwright's own WebKit does not, so this is no Safari test.
const browser = await chromium.launch({ channel: "chrome", args: ["--enable-unsafe-webgpu", "--enable-gpu"] });
for (const name of ["iPhone 15", "iPhone 15 landscape", "iPad Pro 11"]) {
  const context = await browser.newContext({ ...devices[name] });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  await page.goto(url);
  await page.waitForTimeout(2500);
  // The first-visit tour is pictured, then skipped so the canvas can be touched.
  await page.screenshot({ path: `phone-shots/${name.replaceAll(" ", "-")}-tour.png` });
  await page.getByText("skip", { exact: true }).tap();
  const before = await page.evaluate(() => window.simstudio.sums().then((s) => s.gas));
  const box = await page.locator("#canvas").boundingBox();
  // A tap, then a held drag, on the canvas.
  await page.touchscreen.tap(box.x + box.width * 0.3, box.y + box.height * 0.3);
  const cdp = await context.newCDPSession(page);
  const touch = (type, x, y) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x, y }] });
  await touch("touchStart", box.x + box.width * 0.4, box.y + box.height * 0.6);
  for (let i = 1; i <= 20; i++) {
    await page.waitForTimeout(40);
    await touch("touchMove", box.x + box.width * (0.4 + 0.02 * i), box.y + box.height * 0.6);
  }
  await touch("touchEnd", 0, 0);
  await page.waitForTimeout(500);
  // Two fingers spreading from the middle should zoom and paint nothing.
  const painted = await page.evaluate(() => window.simstudio.sums().then((s) => s.gas));
  const [cx, cy] = [box.x + box.width / 2, box.y + box.height / 2];
  const pinch = (type, gap) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: type === "touchEnd" ? [] : [{ x: cx - gap, y: cy, id: 0 }, { x: cx + gap, y: cy, id: 1 }] });
  await pinch("touchStart", 20);
  for (let gap = 24; gap <= 100; gap += 4) {
    await page.waitForTimeout(30);
    await pinch("touchMove", gap);
  }
  await pinch("touchEnd", 0);
  await page.waitForTimeout(300);
  const zoom = await page.evaluate(() => document.getElementById("status-zoom").textContent);
  const spilt = (await page.evaluate(() => window.simstudio.sums().then((s) => s.gas))) !== painted;
  const gpu = await page.evaluate(() => Boolean(navigator.gpu));
  const sums = await page.evaluate(() => window.simstudio?.sums?.().then((s) => ({ gas: s.gas, kinds: s.kinds })));
  await page.screenshot({ path: `phone-shots/${name.replaceAll(" ", "-")}.png` });
  console.log(name, page.viewportSize(), { gpu, before, sums, zoom, spilt, errors });
  await context.close();
}
await browser.close();

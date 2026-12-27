// tests/white-label-editor-rotate.spec.ts
//
// Gary 2026-12-27: on desktop there is no two-finger turn, so the studio editor
// shows a round rotate handle on the selected bar name / subtitle / logo, and on
// the background once it is clicked. Dragging it round the layer turns it
// clockwise or counter-clockwise. The handle is on-screen only (not exported).
import { test, expect, Page } from '@playwright/test';

async function mountEditor(page: Page) {
  await page.goto('/custom-chocolate-bars/index.html');
  await page.waitForFunction(() => (window as any).WLEditor);
  await page.evaluate(async () => {
    const host = document.createElement('div');
    host.id = 'rot-test';
    host.style.cssText = 'position:fixed;top:0;left:0;z-index:99999;background:#fff;padding:10px;width:320px';
    document.body.appendChild(host);
    const ed = (window as any).WLEditor.mount(host, {});
    (window as any).__ed = ed;
    // A plain 1200x2400 canvas image as the background.
    const c = document.createElement('canvas');
    c.width = 1200; c.height = 2400;
    const g = c.getContext('2d')!;
    g.fillStyle = '#6b3a24'; g.fillRect(0, 0, 1200, 2400);
    g.fillStyle = '#d9a066'; g.fillRect(0, 0, 600, 1200);
    await ed.setBackground(c.toDataURL('image/png'));
  });
  const box = (await page.locator('#rot-test canvas.wl-ed-canvas').boundingBox())!;
  const k = box.width / 600;
  return (x: number, y: number): [number, number] => [box.x + x * k, box.y + y * k];
}

const layers = (page: Page) => page.evaluate(() => (window as any).__ed.getLayers());

test.describe('Studio editor — rotate handle (mouse)', () => {
  test('dragging the background handle clockwise turns the background', async ({ page }) => {
    const at = await mountEditor(page);
    await page.mouse.click(...at(150, 300)); // select the background
    // Pivot is the label centre (300, 600); the handle sits 160px above it.
    await page.mouse.move(...at(300, 440));
    await page.mouse.down();
    await page.mouse.move(...at(460, 600), { steps: 10 }); // a quarter turn clockwise
    await page.mouse.up();
    const rot = (await layers(page)).background.rot;
    expect(rot).toBeGreaterThan(80);
    expect(rot).toBeLessThanOrEqual(90);
  });

  test('dragging the bar name handle counter-clockwise turns only the text', async ({ page }) => {
    const at = await mountEditor(page);
    await page.locator('#rot-test .wl-ed input[type=text], #rot-test .wl-ed textarea').first().fill('Kiki Bar');
    await page.mouse.click(...at(300, 880)); // select the bar name (anchor 300, 900)
    const before = await layers(page);
    // Handle sits above the text box: top ~ 900 - 0.85*72 - 6 - 46.
    const hy = 900 - 0.85 * 72 - 6 - 46;
    await page.mouse.move(...at(300, hy));
    await page.mouse.down();
    await page.mouse.move(...at(150, 900), { steps: 10 }); // round to the left
    await page.mouse.up();
    const after = await layers(page);
    expect(after.texts[0].rot).toBeLessThan(-45);
    expect(after.texts[0].x).toBe(before.texts[0].x); // turned in place, not moved
    expect(after.texts[0].y).toBe(before.texts[0].y);
    expect(after.background.rot).toBe(0);
  });

  test('a small turn snaps back to straight', async ({ page }) => {
    const at = await mountEditor(page);
    await page.mouse.click(...at(150, 300));
    await page.mouse.move(...at(300, 440));
    await page.mouse.down();
    await page.mouse.move(...at(305, 440), { steps: 3 }); // ~2 degrees
    await page.mouse.up();
    expect((await layers(page)).background.rot).toBe(0);
  });

  test('the handle is not in the exported label', async ({ page }) => {
    const at = await mountEditor(page);
    await page.mouse.click(...at(150, 300)); // handle now showing
    const same = await page.evaluate(async () => {
      const ed = (window as any).__ed;
      const a = await ed.exportPNG();
      return typeof a === 'string' ? a.length > 0 : !!a;
    });
    expect(same).toBe(true);
    // The handle pixel (300, 440) is white on screen but the background colour in the export.
    const px = await page.evaluate(async () => {
      const ed = (window as any).__ed;
      let out = await ed.exportPNG();
      if (out instanceof Blob) out = URL.createObjectURL(out);
      const img = new Image();
      await new Promise(r => { img.onload = r; img.src = out; });
      const c = document.createElement('canvas'); c.width = 600; c.height = 1200;
      const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
      return Array.from(g.getImageData(300, 440, 1, 1).data);
    });
    expect(px.slice(0, 3)).not.toEqual([255, 255, 255]);
  });
});

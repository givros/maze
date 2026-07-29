import { expect, test, type Page } from '@playwright/test';

async function diagnostics(page: Page) {
  return page.evaluate(() => window.__THREE_GAME_DIAGNOSTICS__);
}

async function startGame(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);
  await page.evaluate(() => {
    const canvas = document.querySelector('#game-canvas') as HTMLCanvasElement;
    canvas.requestPointerLock = async () => undefined;
    document.exitPointerLock = () => undefined;
    window.__MAZE_TEST_API__?.start();
  });
  await expect.poll(async () => (await diagnostics(page))?.mode).toBe('playing');
}

test('authoritative maze initializes with one reachable concealed exit', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await page.goto('/');
  await page.waitForFunction(() => (window.__THREE_GAME_DIAGNOSTICS__?.frame ?? 0) > 10);
  const state = await diagnostics(page);
  expect(state?.player.position).toEqual({ x: 0, y: 0, z: 0 });
  expect(state?.maze).toMatchObject({
    sourceSegments: 857,
    originalPerimeterOpenings: 1,
    runtimePerimeterOpenings: 1,
    exitReachable: true,
  });
  expect(state?.maze.traceCoverage).toBeGreaterThan(0.99);
  expect(state?.maze.traceRmsePixels).toBeLessThan(0.05);
  expect(state?.maze.routeLengthMeters).toBeGreaterThan(80);
  expect(state?.map).toMatchObject({ showsPlayer: false, showsExit: false });
  expect(state?.flags).toEqual({ remaining: 10, placed: 0 });
  expect(state?.renderer.calls).toBeLessThan(50);
  expect(state?.renderer.triangles).toBeLessThan(500_000);
  expect(state?.vegetation.textureLayers).toBe(0);
  expect(state?.vegetation.activeChunks).toBeLessThan(state?.vegetation.chunks ?? 0);
  expect(state?.vegetation.instances.outerClump).toBeGreaterThan(10_000);
  expect(state?.vegetation.instances.stem).toBeGreaterThan(10_000);
  expect(await page.locator('[id*="minimap"], [id*="compass"]').count()).toBe(0);

  expect(state?.renderer.calls).toBeGreaterThan(0);
  expect(state?.renderer.triangles).toBeGreaterThan(1_000);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('movement, map, flags, pause, victory, restart, and resize work together', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));

  await startGame(page);

  const yawBeforeMouse = (await diagnostics(page))!.player.yaw;
  await page.mouse.move(640, 360);
  await page.mouse.move(760, 410, { steps: 4 });
  await expect
    .poll(async () => Math.abs((await diagnostics(page))!.player.yaw - yawBeforeMouse))
    .toBeGreaterThan(0.05);
  expect((await diagnostics(page))?.controls.mouseLookActive).toBe(true);

  // Holding the planting press must not immediately retrieve the new flag.
  await page.keyboard.down('f');
  await page.waitForTimeout(950);
  await expect.poll(async () => (await diagnostics(page))?.flags).toEqual({ remaining: 9, placed: 1 });
  await page.keyboard.up('f');

  await page.keyboard.press('e');
  await expect.poll(async () => (await diagnostics(page))?.map.amount).toBeGreaterThan(0.95);
  const mapPosition = (await diagnostics(page))!.player.position;
  await page.keyboard.down('w');
  await page.waitForTimeout(450);
  await page.keyboard.up('w');
  const heldMapPosition = (await diagnostics(page))!.player.position;
  expect(Math.hypot(heldMapPosition.x - mapPosition.x, heldMapPosition.z - mapPosition.z)).toBeLessThan(0.08);
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await diagnostics(page))?.map.amount).toBeLessThan(0.05);
  expect((await diagnostics(page))?.mode).toBe('playing');
  await expect(page.locator('#pause-screen')).not.toHaveClass(/is-visible/);

  // A fresh hold while looking at the numbered flag retrieves it and restores inventory.
  await page.keyboard.down('f');
  await page.waitForTimeout(950);
  await page.keyboard.up('f');
  await expect.poll(async () => (await diagnostics(page))?.flags).toEqual({ remaining: 10, placed: 0 });

  const beforeMove = (await diagnostics(page))!.player.position;
  await page.keyboard.down('w');
  await page.waitForTimeout(500);
  await page.keyboard.up('w');
  const afterMove = (await diagnostics(page))!.player.position;
  expect(Math.hypot(afterMove.x - beforeMove.x, afterMove.z - beforeMove.z)).toBeGreaterThan(0.35);

  await page.keyboard.press('Escape');
  await expect.poll(async () => (await diagnostics(page))?.mode).toBe('paused');
  await expect(page.locator('#pause-screen')).toHaveClass(/is-visible/);
  await page.locator('#pause-screen [data-action="resume"]').click();
  await expect.poll(async () => (await diagnostics(page))?.mode).toBe('playing');

  await page.evaluate(() => window.__MAZE_TEST_API__?.crossExit());
  await expect.poll(async () => (await diagnostics(page))?.mode).toBe('won');
  await expect(page.locator('#victory-screen')).toHaveClass(/is-visible/);
  await expect(page.locator('#victory-title')).toHaveText('YOU FOUND YOUR WAY OUT');

  await page.locator('#victory-screen [data-action="restart"]').click();
  await expect.poll(async () => (await diagnostics(page))?.mode).toBe('playing');
  const restarted = await diagnostics(page);
  expect(restarted?.flags).toEqual({ remaining: 10, placed: 0 });
  expect(restarted?.player.position).toEqual({ x: 0, y: 0, z: 0 });
  expect(restarted?.elapsed).toBeLessThan(0.35);

  await page.setViewportSize({ width: 1024, height: 768 });
  await expect.poll(async () => (await diagnostics(page))?.canvas.clientWidth).toBe(1024);
  const resized = await diagnostics(page);
  expect(resized?.canvas.clientHeight).toBe(768);
  expect(resized?.canvas.width).toBeGreaterThanOrEqual(1024);
  expect(resized?.canvas.height).toBeGreaterThanOrEqual(768);
  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const path = require('node:path');

async function openTemplates(page) {
  const controls = page.locator('.sidebar [data-view="templates"],.path [data-view="templates"]');
  for (const control of await controls.all()) {
    if (await control.isVisible()) { await control.click(); return; }
  }
  throw new Error('No visible template navigation');
}

async function state(page) {
  return page.evaluate(() => JSON.stringify({ recipe, storage: { ...localStorage } }));
}

test('versioned engine avoids stale API failures and all templates respect replacement confirmation', async ({ page }, testInfo) => {
  const errors = [];
  let staleRequests = 0;
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(mode => localStorage.setItem('imagecraft-color-mode', mode), testInfo.project.name.endsWith('dark') ? 'dark' : 'light');
  // Model the pre-ADD API still available at the old, unversioned cache key.
  const staleEngine = fs.readFileSync(path.join(__dirname, '../../public/recipe-engine.js'), 'utf8') + '\ndelete window.RecipeEngine.localSource;';
  await page.route('**/recipe-engine.js', route => {
    staleRequests++;
    return route.fulfill({ contentType: 'application/javascript', body: staleEngine });
  });
  await page.goto('/?view=templates');
  await expect(page.locator('#view-templates')).toBeVisible();
  await expect(page.locator('script[src^="./recipe-engine.js"]')).toHaveAttribute('src', /\?v=[a-f0-9]{12}$/);
  await expect(page.locator('[data-template]')).toHaveCount(7);
  const definitions = await page.evaluate(() => templates.map(t => { const selected = templateFor(t, recipe.version); return { id: t.id, name: t.name, recipe: t.recipe, count: selected.rows.length, files: selected.files }; }));
  expect(definitions).toHaveLength(7);

  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Use template: Local service unit', exact: true }).click();
  await expect(page.locator('#view-compose')).toBeVisible();
  const service = definitions.find(t => t.id === 'service-file');
  expect(await page.evaluate(() => recipe.files)).toEqual(service.files);
  expect(Object.keys(service.files)).toHaveLength(1);

  for (const template of definitions) {
    await openTemplates(page);
    const before = await state(page);
    let confirmation = '';
    page.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.dismiss(); });
    await page.getByRole('button', { name: 'Use template: ' + template.name, exact: true }).click();
    expect(confirmation).toBe('Load ' + template.name + '? This replaces your current recipe rows.');
    expect(await state(page)).toBe(before);
    await expect(page.locator('#view-templates')).toBeVisible();

    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Use template: ' + template.name, exact: true }).click();
    await expect(page.locator('#view-compose')).toBeVisible();
    await expect(page.locator('#rows > .row')).toHaveCount(template.count);
    await expect(page.locator('#recipe-title')).toHaveText(template.recipe);
    expect(await page.evaluate(() => recipe.files)).toEqual(template.files);
    expect(await page.evaluate(() => RecipeEngine.errors(recipe))).toEqual([]);
    await expect(page.locator('#code')).toContainText('RUN bootc container lint');
    await expect(page.locator('#download')).toBeEnabled();
  }
  expect(staleRequests).toBe(0);
  expect(errors).toEqual([]);
});

for (const [version, present, absent] of [
  ['9', ['gnome-session-xsession', 'xorg-x11-server-Xorg', 'COPY --chmod=0644 ["files/gdm-custom.conf","/etc/gdm/custom.conf"]'], ['gnome-session-wayland-session']],
  ['10', ['gnome-session-wayland-session', 'ptyxis'], ['xorg-x11-server-Xorg', 'gdm-custom.conf']]
]) {
  test(`virtual desktop starter keeps RHEL ${version}, the destination host and exports its release-specific session`, async ({ page }) => {
    await page.goto('/?view=compose');
    await page.locator(`[data-version="${version}"]`).click();
    await page.locator('#registry').fill('registry.example.com/team/desktop:1');
    await openTemplates(page);
    page.once('dialog', dialog => dialog.accept());
    await page.getByRole('button', { name: 'Use template: Virtual desktop', exact: true }).click();
    await expect(page.locator('#view-compose')).toBeVisible();
    await expect(page.locator(`[data-version="${version}"]`)).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#registry')).toHaveValue('registry.example.com/acme/vdi:latest');
    await expect(page.locator('#code')).toContainText(`registry.redhat.io/rhel${version}/rhel-bootc`);
    for (const text of [...present, 'RUN systemctl enable gdm', 'RUN systemctl set-default graphical.target']) await expect(page.locator('#code')).toContainText(text);
    for (const text of absent) await expect(page.locator('#code')).not.toContainText(text);
    expect(await page.evaluate(() => RecipeEngine.errors(recipe))).toEqual([]);
    expect(await page.evaluate(() => RecipeEngine.portableImport(RecipeEngine.portableExport(recipe)).rows.length)).toBe(version === '9' ? 4 : 3);
    await expect(page.locator('#download')).toBeEnabled();
  });
}

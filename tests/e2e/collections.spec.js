'use strict';
// A tile that covers several playbook collections: what it lists, how it tags, every tab, and the settings form.
const { test, expect } = require('./_render');
const { platform } = require('./_platform');

const CA = 'ca000000-0000-4000-8000-00000000000a';
const CB = 'cb000000-0000-4000-8000-00000000000b';
const CC = 'cc000000-0000-4000-8000-00000000000c';
const A1 = 'a1000000-0000-4000-8000-000000000001';
const A2 = 'a2000000-0000-4000-8000-000000000002';
const B1 = 'b1000000-0000-4000-8000-000000000001';
const C1 = 'c1000000-0000-4000-8000-000000000001';

const fake = () => platform({
  collections: [
    { uuid: CA, name: 'Alpha Pack', playbooks: [
      { uuid: A1, name: 'Alpha - Sync', config: { threshold: '5' } },
      { uuid: A2, name: 'Alpha - Notify', manual: false, config: { mailbox: 'ops' } }] },
    { uuid: CB, name: 'Beta Pack', playbooks: [{ uuid: B1, name: 'Beta - Report', config: { region: 'eu' } }] },
    { uuid: CC, name: 'Gamma Pack', playbooks: [{ uuid: C1, name: 'Gamma - Other' }] }
  ],
  runs: [
    { pb: A1, status: 'finished', ago: 1, pk: 11 },
    { pb: B1, status: 'failed', ago: 2, pk: 12 },
    { pb: B1, status: 'finished', ago: 3, pk: 13 }
  ]
});
const two = { collections: [{ uuid: CA, name: 'Alpha Pack' }, { uuid: CB, name: 'Beta Pack' }], collection: { uuid: CA, name: 'Alpha Pack' }, layoutPicker: false };

test.describe('several collections on one tile', () => {
  test('the title names both collections and the Actions tab lists playbooks of both, each tagged', async ({ page, request }) => {
    await fake().open(page, request, { ...two, panels: ['actions'] });
    await expect(page.getByTestId('pcp-title')).toHaveText('Alpha Pack + Beta Pack');
    await expect(page.getByTestId(`pcp-action-${A1}`)).toBeVisible();
    await expect(page.getByTestId(`pcp-action-${B1}`)).toBeVisible();
    await expect(page.getByTestId(`pcp-action-col-${A1}`)).toHaveText('Alpha Pack');
    await expect(page.getByTestId(`pcp-action-col-${B1}`)).toHaveText('Beta Pack');
    // The third collection is not ticked, so its playbook is not on the tile.
    await expect(page.getByTestId(`pcp-action-${C1}`)).toHaveCount(0);
  });

  test('Open collection on a card goes to that playbook\'s own collection', async ({ page, request }) => {
    await fake().open(page, request, { ...two, panels: ['actions'] });
    await page.getByTestId(`pcp-action-${B1}`).getByRole('button', { name: 'More details' }).click();
    await page.getByTestId(`pcp-open-collection-${B1}`).click();
    await expect.poll(() => page.evaluate(() => location.href)).toContain(`/playbooks/collections/${CB}`);
  });

  test('a one-collection tile (old config) has no tags and keeps its title', async ({ page, request }) => {
    await fake().open(page, request, { collection: { uuid: CA, name: 'Alpha Pack' }, panels: ['actions'] });
    await expect(page.getByTestId('pcp-title')).toHaveText('Alpha Pack');
    await expect(page.getByTestId(`pcp-action-${A1}`)).toBeVisible();
    await expect(page.locator('[data-testid^="pcp-action-col-"]')).toHaveCount(0);
  });

  test('a title from the settings replaces the collection names', async ({ page, request }) => {
    await fake().open(page, request, { ...two, panels: ['actions'], panelTitle: 'Rule changes' });
    await expect(page.getByTestId('pcp-title')).toHaveText('Rule changes');
  });

  test('three collections are titled by their count', async ({ page, request }) => {
    await fake().open(page, request, { collections: [{ uuid: CA, name: 'Alpha Pack' }, { uuid: CB, name: 'Beta Pack' }, { uuid: CC, name: 'Gamma Pack' }], panels: ['actions'] });
    await expect(page.getByTestId('pcp-title')).toHaveText('3 collections');
    await expect(page.getByTestId(`pcp-action-col-${C1}`)).toHaveText('Gamma Pack');
  });

  test('a playbook a use case adopts from a third collection is tagged with that collection', async ({ page, request }) => {
    const decl = { v: 1, useCases: [
      { id: 'G', label: 'Gamma work', summary: 'Uses the Gamma collection.', default: 'on', requires: [], playbooks: ['collection:Gamma Pack'], schedules: [] }] };
    const p = platform({ collections: [
      { uuid: CA, name: 'Alpha Pack', playbooks: [{ uuid: A1, name: 'Alpha - Sync', config: { _readiness: JSON.stringify(decl), _use_cases_state: JSON.stringify({ chosen: ['G'] }) } }] },
      { uuid: CB, name: 'Beta Pack', playbooks: [{ uuid: B1, name: 'Beta - Report' }] },
      { uuid: CC, name: 'Gamma Pack', playbooks: [{ uuid: C1, name: 'Gamma - Other' }] }], runs: [] });
    await p.open(page, request, { ...two, panels: ['actions'] });
    if (await page.getByTestId('pcp-gate-skip').count()) { await page.getByTestId('pcp-gate-skip').click(); await page.getByTestId('pcp-gate-skip-anyway').click(); }
    await page.getByTestId('pcp-tab-actions').click();
    await expect(page.getByTestId(`pcp-action-${C1}`)).toBeVisible();
    await expect(page.getByTestId(`pcp-action-col-${C1}`)).toHaveText('Gamma Pack');
    await expect(page.getByTestId(`pcp-action-col-${B1}`)).toHaveText('Beta Pack');
  });

  test('Settings lists the values of both collections', async ({ page, request }) => {
    await fake().open(page, request, { ...two, panels: ['settings'] });
    for (const name of ['threshold', 'mailbox', 'region']) await expect(page.getByTestId(`pcp-setting-${name}`)).toBeVisible();
  });

  test('Runs lists runs of both collections and the playbook filter offers both', async ({ page, request }) => {
    await fake().open(page, request, { ...two, panels: ['runs'] });
    // The tile starts on Runs: its rows come with the first load, not with the next refresh tick 5 s later.
    await expect(page.getByTestId('pcp-run-row-11')).toBeVisible({ timeout: 3000 });
    await expect(page.getByTestId('pcp-run-row-12')).toBeVisible();
    const options = await page.getByTestId('pcp-runs-playbook').locator('option').allTextContents();
    expect(options.join('|')).toContain('Alpha - Sync');
    expect(options.join('|')).toContain('Beta - Report');
    await page.getByTestId('pcp-runs-playbook').selectOption({ label: 'Beta - Report' });
    await expect(page.getByTestId('pcp-run-row-11')).toHaveCount(0);
    await expect(page.getByTestId('pcp-run-row-12')).toBeVisible();
  });

  test('Inputs, History and Affected records open on a two-collection tile without an error', async ({ page, request }) => {
    await fake().open(page, request, { ...two, panels: ['inputs', 'history', 'records'] });
    await page.getByTestId('pcp-tab-inputs').click();
    await expect(page.getByTestId('pcp-inputs-empty')).toBeVisible();
    await page.getByTestId('pcp-tab-history').click();
    await expect(page.getByTestId('pcp-panel-history')).toBeVisible();
    await page.getByTestId('pcp-tab-records').click();
    await expect(page.getByTestId('pcp-panel-records')).toBeVisible();
    await expect(page.locator('[data-testid="pcp-root"] .pcp-banner[role="alert"]')).toHaveCount(0);
  });
});

test.describe('the settings form for collections', () => {
  async function openForm(page, request, cfg) {
    const p = fake();
    await p.open(page, request, cfg);
    await page.getByRole('button', { name: 'Edit config' }).click();
    await expect(page.getByTestId('pcp-cfg-collection')).toBeVisible();
  }

  test('ticked collections are listed first, then the rest by name', async ({ page, request }) => {
    await openForm(page, request, { ...two, collections: [{ uuid: CB, name: 'Beta Pack' }], panels: ['actions'] });
    const names = (await page.getByTestId('pcp-cfg-collection').locator('label').allTextContents()).map((t) => t.trim());
    expect(names).toEqual(['Beta Pack', 'Alpha Pack', 'Gamma Pack']);
    await expect(page.getByTestId(`pcp-cfg-collection-${CB}`)).toBeChecked();
    await expect(page.getByTestId(`pcp-cfg-collection-${CA}`)).not.toBeChecked();
  });

  test('ticking two collections and saving returns both, with the first as the main one', async ({ page, request }) => {
    await openForm(page, request, { collection: { uuid: CA, name: 'Alpha Pack' }, panels: ['actions'] });
    await expect(page.getByTestId(`pcp-cfg-collection-${CA}`)).toBeChecked();
    await page.getByTestId(`pcp-cfg-collection-${CC}`).check();
    await page.getByTestId('pcp-cfg-save').click();
    const saved = await page.evaluate(() => window.__modalClosed);
    expect(saved.collections.map((c) => c.uuid)).toEqual([CA, CC]);
    expect(saved.collection.uuid).toBe(CA);
    expect(saved.collections[1].name).toBe('Gamma Pack');
  });

  test('unticking a collection drops it, and with none ticked Save is blocked', async ({ page, request }) => {
    await openForm(page, request, { ...two, panels: ['actions'] });
    await page.getByTestId(`pcp-cfg-collection-${CA}`).uncheck();
    await page.getByTestId('pcp-cfg-save').click();
    const saved = await page.evaluate(() => window.__modalClosed);
    expect(saved.collections.map((c) => c.uuid)).toEqual([CB]);
    expect(saved.collection.uuid).toBe(CB);
    await page.evaluate(() => { window.__modalClosed = undefined; });
    await page.getByTestId(`pcp-cfg-collection-${CB}`).uncheck();
    await expect(page.getByTestId('pcp-cfg-save')).toBeDisabled();
    expect(await page.evaluate(() => window.__modalClosed)).toBeUndefined();
  });

  test('the choice survives: the tile built from the saved config shows both collections', async ({ page, request }) => {
    await openForm(page, request, { collection: { uuid: CA, name: 'Alpha Pack' }, panels: ['actions'] });
    await page.getByTestId(`pcp-cfg-collection-${CB}`).check();
    await page.getByTestId('pcp-cfg-save').click();
    const saved = await page.evaluate(() => window.__modalClosed);
    // Store what the form returned as the tile's config and reload: the harness reads it back at boot.
    await page.evaluate((cfg) => {
      const key = Object.keys(localStorage).find((k) => k.indexOf('harness:config:') === 0);
      localStorage.setItem(key, JSON.stringify(cfg));
    }, saved);
    await page.addInitScript((cfg) => {
      const key = Object.keys(localStorage).find((k) => k.indexOf('harness:config:') === 0);
      if (key) localStorage.setItem(key, JSON.stringify(cfg));
    }, saved);
    await page.reload();
    await expect(page.getByTestId('pcp-title')).toHaveText('Alpha Pack + Beta Pack');
  });

  test('the dialog selects are styled controls with their options, not blank white bars', async ({ page, request }) => {
    await openForm(page, request, { ...two, panels: ['actions'] });
    for (const id of ['pcp-cfg-tabstyle', 'pcp-cfg-wizardstyle']) {
      const sel = page.getByTestId(id);
      await expect(sel).toHaveClass(/pcp-input/);
      expect(await sel.locator('option').count()).toBeGreaterThan(1);
      expect(await sel.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe('rgb(255, 255, 255)');
    }
    const views = page.locator('select[data-testid^="pcp-cfg-view-"]');
    expect(await views.count()).toBeGreaterThan(0);
    for (let i = 0; i < await views.count(); i++) await expect(views.nth(i)).toHaveClass(/pcp-input/);
  });
});

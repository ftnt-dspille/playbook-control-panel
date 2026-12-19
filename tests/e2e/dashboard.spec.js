'use strict';
// The Overview dashboard blocks: what they show, which schedules count, and where each one leads.
const { test, expect } = require('./_render');
const { platform } = require('./_platform');

const CA = 'ca000000-0000-4000-8000-00000000000a';
const CB = 'cb000000-0000-4000-8000-00000000000b';
const P1 = 'p1000000-0000-4000-8000-000000000001';
const P2 = 'p2000000-0000-4000-8000-000000000002';
const P3 = 'p3000000-0000-4000-8000-000000000003';
const OUT = 'f0000000-0000-4000-8000-0000000000ff';

const collections = [
  { uuid: CA, name: 'Sync Pack', playbooks: [{ uuid: P1, name: 'Sync - Pull' }, { uuid: P2, name: 'Sync - Approve' }, { uuid: P3, name: 'Sync - Report', manual: false }] },
  { uuid: CB, name: 'Other Pack', playbooks: [{ uuid: OUT, name: 'Other - Elsewhere' }] }
];
// Runs: Pull is busy and mostly fine (one failure today), Approve waits on a person and failed once, Report ran 10 days ago.
const runs = [
  ...Array.from({ length: 6 }, (_, i) => ({ pb: P1, status: 'finished', ago: 2 + i * 6, took: 12, pk: 100 + i })),
  { pb: P1, status: 'failed', ago: 1, took: 3, pk: 110 },
  { pb: P2, status: 'finished', ago: 30, took: 95, pk: 120 },
  { pb: P2, status: 'failed', ago: 50, took: 4, pk: 121 },
  { pb: P2, status: 'awaiting', ago: 72, took: 0, pk: 122 },
  { pb: P3, status: 'finished', ago: 240, took: 7, pk: 130 },
  { pb: P3, status: 'finished', ago: 2.5, took: 6, pk: 131, parent: 100 }
];
const cfg = (extra) => ({ collection: { uuid: CA, name: 'Sync Pack' }, panels: ['runs', 'inputs'], layoutPicker: false,
  dashboardBlocks: ['kpis', 'outcomes', 'attention', 'feed', 'ring', 'schedules', 'heatmap'], ...(extra || {}) });
const fake = (schedules) => platform({ collections, runs, schedules: schedules || [] });

test.describe('Overview dashboard', () => {
  test('all seven blocks draw from the collection\'s runs', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-dash-kpis')).toBeVisible();
    // 7 days: 6 + 1 (Pull, within 7d: ago 2,8,14,20,26,32h and failed 1h) + Approve (30h, 50h, 72h) + child run 2.5h.
    await expect(page.getByTestId('pcp-kpi-runs')).toHaveText('11');
    await expect(page.getByTestId('pcp-kpi-failed')).toHaveText('2');
    await expect(page.getByTestId('pcp-kpi-waiting')).toHaveText('1');
    await expect(page.getByTestId('pcp-dash-outcomes').locator('[data-testid^="pcp-bar-"]')).toHaveCount(7);
    await expect(page.getByTestId('pcp-dash-ring')).toBeVisible();
    await expect(page.getByTestId('pcp-dash-attention')).toContainText('Sync - Pull');
    await expect(page.getByTestId('pcp-oldest-waiting')).toContainText('Sync - Approve');
    await expect(page.getByTestId('pcp-feed-0')).toBeVisible();
    await expect(page.getByTestId('pcp-dash-heatmap')).toBeVisible();
    // Heatmap rows are top-level playbooks only; the child run's playbook (Report) is a helper and stays out.
    await expect(page.getByTestId('pcp-heat-0')).toContainText('Sync - Pull');
    await expect(page.getByTestId(/^pcp-heat-\d+$/)).toHaveCount(2);
    await expect(page.getByTestId('pcp-dash-heatmap')).not.toContainText('Other - Elsewhere');
  });

  test('a single collection shows no collection tags on the heatmap', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-heat-0')).toBeVisible();
    await expect(page.locator('[data-testid^="pcp-heat-col-"]')).toHaveCount(0);
  });

  test('on a two-collection tile every heatmap row names its collection', async ({ page, request }) => {
    await fake().open(page, request, cfg({ collections: [{ uuid: CA, name: 'Sync Pack' }, { uuid: CB, name: 'Other Pack' }] }));
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-heat-0')).toBeVisible();
    await expect(page.getByTestId('pcp-heat-col-0')).toHaveText('Sync Pack');
    const rows = await page.locator('[data-testid^="pcp-heat-col-"]').count();
    expect(rows).toBeGreaterThan(0);
    expect(await page.locator('[data-testid^="pcp-heat-col-"]').allTextContents()).toEqual(Array(rows).fill('Sync Pack'));
  });

  test('on a two-collection tile a heatmap row carries its own collection, not the first one\'s', async ({ page, request }) => {
    await platform({ collections, runs: [...runs, { pb: OUT, status: 'finished', ago: 3, pk: 140 }, { pb: OUT, status: 'finished', ago: 4, pk: 141 }] })
      .open(page, request, cfg({ collections: [{ uuid: CA, name: 'Sync Pack' }, { uuid: CB, name: 'Other Pack' }] }));
    await page.getByTestId('pcp-tab-overview').click();
    const row = page.getByTestId(/^pcp-heat-\d+$/).filter({ hasText: 'Other - Elsewhere' });
    await expect(row).toHaveCount(1);
    await expect(row.locator('.pcp-coltag')).toHaveText('Other Pack');
    await expect(page.getByTestId(/^pcp-heat-\d+$/).filter({ hasText: 'Sync - Pull' }).locator('.pcp-coltag')).toHaveText('Sync Pack');
  });

  test('schedules: only enabled ones whose playbook is in the tile\'s collections are listed', async ({ page, request }) => {
    await fake([
      { id: 1, name: 'Pull every 5', pb: P1, enabled: true },
      { id: 2, name: 'Approve nightly (off)', pb: P2, enabled: false },
      { id: 3, name: 'Elsewhere', pb: OUT, enabled: true }
    ]).open(page, request, cfg());
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-sched-0')).toContainText('Sync - Pull');
    await expect(page.getByTestId('pcp-sched-0')).toContainText('next in');
    await expect(page.locator('[data-testid^="pcp-sched-"]')).toHaveCount(1);
  });

  test('schedules: a playbook in a second ticked collection brings its schedule in', async ({ page, request }) => {
    await fake([{ id: 3, name: 'Elsewhere', pb: OUT, enabled: true }])
      .open(page, request, cfg({ collections: [{ uuid: CA, name: 'Sync Pack' }, { uuid: CB, name: 'Other Pack' }] }));
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-sched-0')).toContainText('Other - Elsewhere');
  });

  test('schedules: with none relevant the whole block is gone', async ({ page, request }) => {
    await fake([{ id: 2, name: 'Approve nightly (off)', pb: P2, enabled: false }, { id: 3, name: 'Elsewhere', pb: OUT, enabled: true }]).open(page, request, cfg());
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-dash-kpis')).toBeVisible();
    await expect(page.getByTestId('pcp-dash-schedules')).toHaveCount(0);
  });

  test('14 days widens the period and the numbers', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-kpi-runs')).toHaveText('11');
    await page.getByTestId('pcp-dash-days-14').click();
    await expect(page.getByTestId('pcp-dash-days-14')).toHaveClass(/on/);
    await expect(page.getByTestId('pcp-kpi-runs')).toHaveText('12');
    await expect(page.getByTestId('pcp-dash-outcomes').locator('[data-testid^="pcp-bar-"]')).toHaveCount(14);
    await page.getByTestId('pcp-dash-days-7').click();
    await expect(page.getByTestId('pcp-kpi-runs')).toHaveText('11');
  });

  test('the heatmap\'s helper checkbox adds the helper playbooks', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-heat-0')).toBeVisible();
    await expect(page.getByTestId(/^pcp-heat-\d+$/)).toHaveCount(2);
    await page.getByTestId('pcp-heat-all').check();
    await expect(page.getByTestId(/^pcp-heat-\d+$/)).toHaveCount(3);
    await expect(page.getByTestId('pcp-dash-heatmap')).toContainText('Sync - Report');
  });

  test.describe('every block leads somewhere', () => {
    const open = async (page, request) => { await fake().open(page, request, cfg()); await page.getByTestId('pcp-tab-overview').click(); await expect(page.getByTestId('pcp-dash-kpis')).toBeVisible(); };

    test('Failed tile: Runs filtered to failed runs of the period', async ({ page, request }) => {
      await open(page, request);
      await page.getByTestId('pcp-kpi-link-failed').click();
      await expect(page.getByTestId('pcp-panel-runs')).toBeVisible();
      await expect(page.getByTestId('pcp-runs-status')).toHaveValue('failed');
      await expect(page.getByTestId('pcp-run-row-110')).toBeVisible();
      await expect(page.getByTestId('pcp-run-row-100')).toHaveCount(0);
    });

    test('Runs tile and Success tile: Runs, unfiltered by status', async ({ page, request }) => {
      await open(page, request);
      await page.getByTestId('pcp-kpi-link-runs').click();
      await expect(page.getByTestId('pcp-panel-runs')).toBeVisible();
      await expect(page.getByTestId('pcp-runs-status')).toHaveValue('');
      await expect(page.getByTestId('pcp-run-row-100')).toBeVisible();
    });

    test('Typical duration tile: Runs filtered to finished', async ({ page, request }) => {
      await open(page, request);
      await page.getByTestId('pcp-kpi-link-median').click();
      await expect(page.getByTestId('pcp-runs-status')).toHaveValue('finished');
    });

    test('Waiting tile and oldest waiting: the Inputs tab', async ({ page, request }) => {
      await open(page, request);
      await page.getByTestId('pcp-kpi-link-waiting').click();
      await expect(page.getByTestId('pcp-panel-inputs')).toBeVisible();
      await page.getByTestId('pcp-tab-overview').click();
      await page.getByTestId('pcp-oldest-waiting').click();
      await expect(page.getByTestId('pcp-panel-inputs')).toBeVisible();
    });

    test('Failing most row: Runs filtered to that playbook and to failed', async ({ page, request }) => {
      await open(page, request);
      await page.getByTestId('pcp-failing-0').click();
      await expect(page.getByTestId('pcp-runs-status')).toHaveValue('failed');
      await expect(page.getByTestId('pcp-runs-playbook').locator('option:checked')).toHaveText('Sync - Pull');
    });

    test('heatmap name: Runs of that playbook; a failed cell: its failed runs', async ({ page, request }) => {
      await open(page, request);
      await page.locator('[data-testid="pcp-heat-0"] .pcp-heat-n').click();
      await expect(page.getByTestId('pcp-runs-playbook').locator('option:checked')).toHaveText('Sync - Pull');
      await expect(page.getByTestId('pcp-runs-status')).toHaveValue('');
      await page.getByTestId('pcp-tab-overview').click();
      await page.locator('[data-testid="pcp-heat-0"] .pcp-heat-cell.bad').first().click();
      await expect(page.getByTestId('pcp-runs-status')).toHaveValue('failed');
    });

    test('an outcomes bar and a recent-run row open Runs', async ({ page, request }) => {
      await open(page, request);
      await page.getByTestId('pcp-bar-6').click();
      await expect(page.getByTestId('pcp-panel-runs')).toBeVisible();
      await page.getByTestId('pcp-tab-overview').click();
      await page.getByTestId('pcp-feed-0').click();
      await expect(page.getByTestId('pcp-panel-runs')).toBeVisible();
    });
  });

  test('the block list in the settings picks the blocks: only those appear', async ({ page, request }) => {
    await fake().open(page, request, cfg({ dashboardBlocks: ['kpis', 'heatmap'] }));
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-dash-kpis')).toBeVisible();
    await expect(page.getByTestId('pcp-dash-heatmap')).toBeVisible();
    for (const b of ['outcomes', 'attention', 'feed', 'ring', 'schedules']) await expect(page.getByTestId(`pcp-dash-${b}`)).toHaveCount(0);
  });

  test('the settings form saves the blocks ticked, in their fixed order', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await page.getByRole('button', { name: 'Edit config' }).click();
    await expect(page.getByTestId('pcp-cfg-dash-kpis')).toBeChecked();
    await page.getByTestId('pcp-cfg-dash-outcomes').uncheck();
    await page.getByTestId('pcp-cfg-dash-schedules').uncheck();
    await page.getByTestId('pcp-cfg-save').click();
    const saved = await page.evaluate(() => window.__modalClosed);
    expect(saved.dashboardBlocks).toEqual(['kpis', 'attention', 'feed', 'ring', 'heatmap']);
  });

  test('a collection that has no runs says so instead of drawing empty charts', async ({ page, request }) => {
    await platform({ collections, runs: [] }).open(page, request, cfg());
    await page.getByTestId('pcp-tab-overview').click();
    await expect(page.getByTestId('pcp-dash-outcomes')).toContainText('No runs in the last 7 days');
    await expect(page.getByTestId('pcp-dash-heatmap')).toContainText('No runs in the last 7 days');
    await expect(page.getByTestId('pcp-dash-attention')).toContainText('No failures');
  });
});

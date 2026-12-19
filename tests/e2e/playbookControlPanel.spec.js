'use strict';
// DOM test for the Playbook Control Panel view, rendered in the harness.
// Every platform REST call the view makes is page.route-fulfilled from the
// inline fixtures below (hermetic: nothing reaches a box). Run with:
//
//   make test-e2e-spec WIDGET=playbookControlPanel   # from the dev-kit root

const { test, expect, waitForRender } = require('./_render');

const HARNESS = `http://localhost:${Number(process.env.E2E_BASE_PORT) || 14401}`;
const CID = 'cccccccc-0000-4000-8000-0000000000c1';
const PB_A = '11111111-1111-4111-8111-111111111111';
const PB_B = '22222222-2222-4222-8222-222222222222';
const STEP_A = 'aaaaaaaa-0000-4000-8000-000000000001';
const STEP_B = 'bbbbbbbb-0000-4000-8000-000000000002';
const TRG_A = 'a1a1a1a1-0000-4000-8000-000000000001';
const TRG_B = 'b1b1b1b1-0000-4000-8000-000000000002';

const hydra = (rows) => ({ '@context': '/api/3/contexts/x', 'hydra:member': rows, 'hydra:totalItems': rows.length });

async function resolveId(request) {
  const resp = await request.get(`${HARNESS}/_fsr/widgets`);
  const data = await resp.json();
  const w = (data.widgets || []).find((x) => x.name === 'playbookControlPanel');
  if (!w) throw new Error('playbookControlPanel not discovered by the harness');
  return w.id;
}

test.describe('playbookControlPanel', () => {
  let id;
  test.beforeAll(async ({ request }) => { id = await resolveId(request); });

  test('settings panel renders the collection settings and saves one changed value', async ({ page }) => {
    const puts = [];
    const steps = {
      [STEP_A]: { '@id': `/api/3/workflow_steps/${STEP_A}`, uuid: STEP_A, name: 'Configuration',
        arguments: { sase_group: 'G1', threshold: '5', now: '{{ arrow.utcnow().int_timestamp }}' } },
      [STEP_B]: { '@id': `/api/3/workflow_steps/${STEP_B}`, uuid: STEP_B, name: 'Configuration',
        arguments: { threshold: '7' } }
    };
    // Platform locale file the harness requests at boot; not part of this widget.
    await page.route('**/locales/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      const m = req.method();
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (p === '/api/3/actors/current') return json({ '@id': '/api/3/people/p1', username: 'tester' });
      if (p === '/api/3/workflow_collections') return json(hydra([{ uuid: CID, name: 'Demo Collection' }]));
      if (p === '/api/3/workflows' && m === 'GET') return json(hydra([
        { uuid: PB_A, name: 'Alpha', isActive: true, triggerStep: `/api/3/workflow_steps/${TRG_A}` },
        { uuid: PB_B, name: 'Beta', isActive: true, triggerStep: `/api/3/workflow_steps/${TRG_B}` }]));
      if (p === `/api/3/workflow_steps/${TRG_A}`) return json({ stepType: { name: 'cybersponse.action', displayName: 'Manual' }, arguments: {} });
      if (p === `/api/3/workflow_steps/${TRG_B}`) return json({ stepType: { name: 'cybersponse.post_create' }, arguments: {} });
      if (p === `/api/3/workflows/${PB_A}`) return json({ steps: [`/api/3/workflow_steps/${STEP_A}`] });
      if (p === `/api/3/workflows/${PB_B}`) return json({ steps: [`/api/3/workflow_steps/${STEP_B}`] });
      if (p === '/api/query/workflow_steps') {
        const uuids = JSON.parse(req.postData() || '{}').filters[0].value;
        return json(hydra(uuids.map((u) => ({ uuid: u, name: steps[u].name, arguments: steps[u].arguments }))));
      }
      if (p.startsWith('/api/3/workflow_steps/') && m === 'GET') return json(steps[p.split('/').pop()]);
      if (p.startsWith('/api/3/workflow_steps/') && m === 'PUT') {
        const u = p.split('/').pop();
        const body = JSON.parse(req.postData());
        puts.push({ u, body });
        steps[u].arguments = body.arguments;
        return json(steps[u]);
      }
      if (p === '/api/triggers/1/notrigger/' + PB_A) return json({ task_id: 't1' });
      return json(hydra([]));
    });

    await page.addInitScript((widgetId) => {
      localStorage.setItem('harness.widget', widgetId);
      localStorage.setItem('harness.ctx', 'dashboard');
      localStorage.setItem('harness:config:' + widgetId, JSON.stringify({
        collection: { uuid: 'cccccccc-0000-4000-8000-0000000000c1', name: 'Demo Collection' }, panels: ['settings'] }));
    }, id);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);

    const row = page.getByTestId('pcp-setting-threshold');
    await expect(row).toBeVisible();
    await expect(page.getByTestId('pcp-conflict-threshold')).toBeVisible();
    await expect(page.getByTestId('pcp-readonly-now')).toBeVisible();
    // Locked until the pencil is clicked: the platform control is readonly (not disabled).
    await expect(page.getByTestId('pcp-save')).toHaveCount(0);
    await expect(page.getByTestId('pcp-input-threshold').locator('input')).toHaveAttribute('readonly', 'readonly');
    await page.getByTestId('pcp-edit-settings').click();

    await page.getByTestId('pcp-input-threshold').locator('input').fill('9');
    await expect(page.getByTestId('pcp-save')).toBeEnabled();
    await page.getByTestId('pcp-save').click();
    // The confirm box lists the change before anything is written.
    await expect(page.getByTestId('pcp-confirm-to-threshold')).toContainText('9');
    await page.getByTestId('pcp-confirm-save').click();
    await expect(page.getByTestId('pcp-save-result')).toContainText('read back');

    expect(puts.map((x) => x.u).sort()).toEqual([STEP_A, STEP_B].sort());
    expect(puts.find((x) => x.u === STEP_A).body.arguments).toEqual({ sase_group: 'G1', threshold: '9', now: '{{ arrow.utcnow().int_timestamp }}' });
  });
});

test.describe('playbookControlPanel readiness', () => {
  let id;
  test.beforeAll(async ({ request }) => { id = await resolveId(request); });

  test('the Readiness tab counts the checks, lists them, and the wizard opens on the first open one', async ({ page }) => {
    const decl = {
      v: 1,
      connectors: [{ name: 'conn-a', configs: [] }],
      checks: [
        { id: 'taxii', kind: 'system_setting', label: 'TAXII enabled', setting: 'taxii', path: 'status.enabled', equals: true, fix: 'link' },
        { id: 'feed', kind: 'record_exists', label: 'Block dataset', module: 'system_queries', where: { name: 'Block' } },
        { id: 'fgt', kind: 'manual', label: 'FortiGate feed set', help: 'Set the URL on the FortiGate' }
      ]
    };
    const steps = {
      [STEP_A]: { '@id': `/api/3/workflow_steps/${STEP_A}`, uuid: STEP_A, name: 'Configuration',
        arguments: { sase_group: 'G1', _readiness: JSON.stringify(decl), _readiness_state: '{}' } },
      [STEP_B]: { '@id': `/api/3/workflow_steps/${STEP_B}`, uuid: STEP_B, name: 'Configuration', arguments: { threshold: '7' } }
    };
    await page.route('**/locales/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      const m = req.method();
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (p === '/api/3/actors/current') return json({ '@id': '/api/3/people/p1', username: 'tester' });
      if (p === '/api/3/workflows' && m === 'GET') return json(hydra([
        { uuid: PB_A, name: 'Alpha', isActive: true, triggerStep: `/api/3/workflow_steps/${TRG_A}` },
        { uuid: PB_B, name: 'Beta', isActive: true, triggerStep: `/api/3/workflow_steps/${TRG_B}` }]));
      if (p === `/api/3/workflow_steps/${TRG_A}`) return json({ stepType: { name: 'cybersponse.action', displayName: 'Manual' }, arguments: {} });
      if (p === `/api/3/workflow_steps/${TRG_B}`) return json({ stepType: { name: 'cybersponse.post_create' }, arguments: {} });
      if (p === `/api/3/workflows/${PB_A}`) return json({ steps: [`/api/3/workflow_steps/${STEP_A}`] });
      if (p === `/api/3/workflows/${PB_B}`) return json({ steps: [`/api/3/workflow_steps/${STEP_B}`] });
      if (p === '/api/query/workflow_steps') {
        const uuids = JSON.parse(req.postData() || '{}').filters[0].value;
        return json(hydra(uuids.map((u) => ({ uuid: u, name: steps[u].name, arguments: steps[u].arguments }))));
      }
      if (p.startsWith('/api/3/workflow_steps/') && m === 'GET') return json(steps[p.split('/').pop()]);
      if (p === '/api/integration/connectors/') return json({ status: 'ok', totalItems: 1, data: [
        { id: 4, name: 'conn-a', version: '1.2.0', configuration: [{ config_id: 'c1', name: 'Prod', default: true }] }] });
      if (p === '/api/integration/connectors/healthcheck/conn-a/1.2.0/') return json({ name: 'conn-a', status: 'Available' });
      if (p === '/api/3/system_settings') return json(hydra([{ name: 'TAXII', publicValues: { status: { enabled: true } } }]));
      if (p === '/api/query/system_queries') return json({ 'hydra:totalItems': 0, 'hydra:member': [] });
      return json(hydra([]));
    });

    await page.addInitScript((widgetId) => {
      sessionStorage.clear();
      localStorage.setItem('harness.widget', widgetId);
      localStorage.setItem('harness.ctx', 'dashboard');
      localStorage.setItem('harness:config:' + widgetId, JSON.stringify({
        collection: { uuid: 'cccccccc-0000-4000-8000-0000000000c1', name: 'Demo Collection' }, panels: ['readiness', 'settings'] }));
    }, id);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);

    // Setup is open, so the widget starts on the setup screen at the first open check (step 5 of 6).
    await expect(page.getByTestId('pcp-wizard')).toContainText('Set up this use case first');
    await expect(page.getByTestId('pcp-wizard')).toContainText('Step 5 of 6');
    await expect(page.getByTestId('pcp-wizard')).toContainText('Block dataset');
    await page.getByTestId('pcp-gate-skip').click();
    await page.getByTestId('pcp-gate-skip-anyway').click();

    // Config, default, healthcheck and TAXII pass; the dataset and the manual tick do not.
    await expect(page.getByTestId('pcp-tab-readiness')).toContainText('Use case health');
    await expect(page.getByTestId('pcp-readiness-state-taxii')).toContainText('Ready');
    await expect(page.getByTestId('pcp-readiness-state-feed')).toContainText('Not ready');
    await expect(page.getByTestId('pcp-readiness-state-fgt')).toContainText('To confirm');
    await expect(page.getByTestId('pcp-tab-badge-readiness')).toContainText('2');

    await page.getByTestId('pcp-readiness-wizard').click();
    await expect(page.getByTestId('pcp-wizard')).toContainText('Step 5 of 6');
  });
});

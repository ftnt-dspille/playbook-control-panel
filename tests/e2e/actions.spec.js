'use strict';
// The Actions tab: start forms built from a playbook's own parameters, validation, the run request, and what comes back.
const { test, expect } = require('./_render');
const { platform } = require('./_platform');

const CA = 'ca000000-0000-4000-8000-00000000000a';
const CB = 'cb000000-0000-4000-8000-00000000000b';
const FORM = 'f1000000-0000-4000-8000-000000000001';
const PLAIN = 'f2000000-0000-4000-8000-000000000002';
const AUTO = 'f3000000-0000-4000-8000-000000000003';
const OFF = 'f4000000-0000-4000-8000-000000000004';
const BADRUN = 'f5000000-0000-4000-8000-000000000005';
const PICK = 'f6000000-0000-4000-8000-000000000006';
const OTHER = 'f7000000-0000-4000-8000-000000000007';

const collections = () => [
  { uuid: CA, name: 'Run Pack', playbooks: [
    { uuid: FORM, name: 'Raise test alert', description: 'Raises a test alert.', inputVariables: [
      { name: 'attacker_ip', formType: 'ipv4', label: 'Attacker IP', required: true },
      { name: 'scenario', formType: 'select', label: 'Scenario', options: ['Random', 'Brute force', 'Port scan'], defaultValue: 'Random', required: false },
      { name: 'note', formType: 'text', label: 'Note', required: false },
      { name: 'dry_run', formType: 'checkbox', label: 'Dry run', required: false },
      { name: 'count', formType: 'integer', label: 'Count', required: false }] },
    { uuid: PLAIN, name: 'Reset demo', description: 'Puts the demo back.' },
    { uuid: AUTO, name: 'Runs by itself', manual: false },
    { uuid: OFF, name: 'Switched off', active: false },
    { uuid: BADRUN, name: 'Always refuses', startFails: 'The playbook could not be started.' },
    { uuid: PICK, name: 'Pick things', inputVariables: [
      { name: 'severity', formType: 'picklist', label: 'Severity', dataSource: { model: 'picklists', query: { filters: [{ field: 'listName__name', value: 'Severity' }] } }, required: true },
      { name: 'owner', formType: 'lookup', label: 'Owner', dataSource: { model: 'people' }, required: true }] }] },
  { uuid: CB, name: 'Second Pack', playbooks: [{ uuid: OTHER, name: 'Second pack run', inputVariables: [{ name: 'tag', formType: 'text', label: 'Tag', required: true }] }] }
];
const cfg = (extra) => ({ collection: { uuid: CA, name: 'Run Pack' }, panels: ['actions', 'runs'], layoutPicker: false, ...(extra || {}) });
const fake = (o) => platform({ collections: collections(), runs: [], ...(o || {}) });
const openForm = (page, pb) => page.getByTestId(`pcp-action-fill-${pb}`).click();
const field = (page, pb, name) => page.getByTestId(`pcp-start-${pb}-${name}`);

test.describe('Actions: what is listed', () => {
  test('only active manual playbooks get a card', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await expect(page.getByTestId(`pcp-action-${FORM}`)).toBeVisible();
    await expect(page.getByTestId(`pcp-action-${PLAIN}`)).toBeVisible();
    await expect(page.getByTestId(`pcp-action-${AUTO}`)).toHaveCount(0);
    await expect(page.getByTestId(`pcp-action-${OFF}`)).toHaveCount(0);
  });

  test('More details opens the facts and Less closes them', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    const facts = page.getByTestId(`pcp-action-facts-${FORM}`);
    await expect(facts).toHaveCount(0);
    const card = page.getByTestId(`pcp-action-${FORM}`);
    await card.getByRole('button', { name: 'More details' }).click();
    await expect(facts).toBeVisible();
    await expect(facts).toContainText('Run Pack');
    await expect(facts).toContainText('5 (1 required)');
    await card.getByRole('button', { name: 'Less' }).click();
    await expect(facts).toHaveCount(0);
  });

  test('cards start closed and line up; the form opens on its own row, and Close puts it away', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await expect(page.getByTestId(`pcp-action-form-${FORM}`)).toHaveCount(0);
    await expect(page.getByTestId(`pcp-run-${FORM}`)).toHaveCount(0);
    const plain = await page.getByTestId(`pcp-action-${PLAIN}`).boundingBox();
    const shut = await page.getByTestId(`pcp-action-${FORM}`).boundingBox();
    expect(Math.abs(plain.width - shut.width)).toBeLessThan(2);
    await openForm(page, FORM);
    const wide = await page.getByTestId(`pcp-action-${FORM}`).boundingBox();
    expect(wide.width).toBeGreaterThan(shut.width * 2);
    await page.getByTestId(`pcp-action-close-${FORM}`).click();
    await expect(page.getByTestId(`pcp-action-form-${FORM}`)).toHaveCount(0);
  });

  test('a card is headed by the button label; the playbook name is in its details', async ({ page, request }) => {
    const cols = collections();
    cols[0].playbooks[1].buttonLabel = 'Put the demo back';
    await fake({ collections: cols }).open(page, request, cfg());
    const card = page.getByTestId(`pcp-action-${PLAIN}`);
    await expect(card.locator('.pcp-action-head strong')).toHaveText('Put the demo back');
    await card.getByRole('button', { name: 'More details' }).click();
    await expect(page.getByTestId(`pcp-action-facts-${PLAIN}`)).toContainText('Reset demo');
  });

  test('Open playbook goes to the playbook', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await page.getByTestId(`pcp-action-${PLAIN}`).getByRole('button', { name: 'More details' }).click();
    await page.getByTestId(`pcp-open-playbook-${PLAIN}`).click();
    await expect.poll(() => page.evaluate(() => location.href)).toContain(`/playbooks/${PLAIN}`);
  });
});

test.describe('Actions: the start form', () => {
  test('each parameter gets the control its type calls for, with its default', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await openForm(page, FORM);
    await expect(field(page, FORM, 'attacker_ip').locator('input')).toHaveValue('');
    const scenario = field(page, FORM, 'scenario').locator('select');
    await expect(scenario).toHaveValue('Random');
    expect(await scenario.locator('option').allTextContents()).toEqual(['', 'Random', 'Brute force', 'Port scan']);
    await expect(field(page, FORM, 'dry_run').locator('input[type=checkbox]')).not.toBeChecked();
    await expect(page.getByTestId(`pcp-action-${FORM}`)).toContainText('Attacker IP');
    await expect(page.getByTestId(`pcp-action-${FORM}`)).toContainText('(required)');
  });

  test('Run stays blocked until the required parameter is a valid value', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await openForm(page, FORM);
    const run = page.getByTestId(`pcp-run-${FORM}`);
    await expect(run).toBeDisabled();
    await expect(page.getByTestId(`pcp-start-error-${FORM}-attacker_ip`)).toHaveCount(0);
    await expect(page.getByTestId(`pcp-action-missing-${FORM}`)).toHaveText('Fill in 1 required field to run.');
    await field(page, FORM, 'attacker_ip').locator('input').fill('not-an-ip');
    await expect(run).toBeDisabled();
    await expect(page.getByTestId(`pcp-start-error-${FORM}-attacker_ip`)).not.toHaveText('Required.');
    await field(page, FORM, 'attacker_ip').locator('input').fill('203.0.113.9');
    await expect(page.getByTestId(`pcp-start-error-${FORM}-attacker_ip`)).toHaveCount(0);
    await expect(run).toBeEnabled();
  });

  test('a typed optional parameter is checked too: an integer field refuses letters', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await openForm(page, FORM);
    await field(page, FORM, 'attacker_ip').locator('input').fill('203.0.113.9');
    await field(page, FORM, 'count').locator('input').fill('abc');
    await expect(page.getByTestId(`pcp-run-${FORM}`)).toBeDisabled();
    await expect(page.getByTestId(`pcp-start-error-${FORM}-count`)).toBeVisible();
    await field(page, FORM, 'count').locator('input').fill('3');
    await expect(page.getByTestId(`pcp-run-${FORM}`)).toBeEnabled();
  });

  test('picklist parameters list the platform picklist and lookups list the target records', async ({ page, request }) => {
    await fake({ picklists: { Severity: ['Low', 'High', 'Critical'] }, lookups: { people: [{ uuid: 'u2', name: 'Zed Z' }, { uuid: 'u1', name: 'Ann A' }] } }).open(page, request, cfg());
    await openForm(page, PICK);
    const sev = field(page, PICK, 'severity').locator('select');
    await expect.poll(async () => (await sev.locator('option').allTextContents()).join('|')).toBe('|Low|High|Critical');
    const owner = page.getByTestId(`pcp-start-${PICK}-owner-lookup`);
    await expect.poll(async () => (await owner.locator('option').allTextContents()).join('|')).toBe('Select a record|Ann A|Zed Z');
    await expect(page.getByTestId(`pcp-run-${PICK}`)).toBeDisabled();
    await sev.selectOption('High');
    await owner.selectOption({ label: 'Zed Z' });
    await expect(page.getByTestId(`pcp-run-${PICK}`)).toBeEnabled();
  });
});

test.describe('Actions: running', () => {
  test('Run posts the typed values as top-level inputs, and says it started', async ({ page, request }) => {
    const p = fake();
    await p.open(page, request, cfg());
    await openForm(page, FORM);
    await field(page, FORM, 'attacker_ip').locator('input').fill('203.0.113.9');
    await field(page, FORM, 'scenario').locator('select').selectOption('Brute force');
    await field(page, FORM, 'note').locator('input').fill('hello there');
    await field(page, FORM, 'dry_run').locator('input[type=checkbox]').check();
    await field(page, FORM, 'count').locator('input').fill('4');
    await page.getByTestId(`pcp-run-${FORM}`).click();
    await expect(page.getByTestId(`pcp-run-result-${FORM}`)).toHaveText('Started. Follow it on the Runs tab.');
    expect(p.log.starts).toHaveLength(1);
    expect(p.log.starts[0].uuid).toBe(FORM);
    expect(p.log.starts[0].body).toEqual({ attacker_ip: '203.0.113.9', scenario: 'Brute force', note: 'hello there', dry_run: true, count: 4 });
  });

  test('an empty optional text parameter is left out of the request', async ({ page, request }) => {
    const p = fake();
    await p.open(page, request, cfg());
    await openForm(page, FORM);
    await field(page, FORM, 'attacker_ip').locator('input').fill('198.51.100.7');
    await page.getByTestId(`pcp-run-${FORM}`).click();
    await expect(page.getByTestId(`pcp-run-result-${FORM}`)).toBeVisible();
    expect(p.log.starts[0].body).toEqual({ attacker_ip: '198.51.100.7', scenario: 'Random', dry_run: false });
  });

  test('a playbook with no parameters runs at once with an empty body', async ({ page, request }) => {
    const p = fake();
    await p.open(page, request, cfg());
    await expect(page.getByTestId(`pcp-run-${PLAIN}`)).toBeEnabled();
    await page.getByTestId(`pcp-run-${PLAIN}`).click();
    await expect(page.getByTestId(`pcp-run-result-${PLAIN}`)).toHaveText('Started. Follow it on the Runs tab.');
    expect(p.log.starts).toEqual([{ uuid: PLAIN, body: {} }]);
  });

  test('Run is disabled while the request is in flight, so a double click starts one run', async ({ page, request }) => {
    const p = fake({ startDelayMs: 800 });
    await p.open(page, request, cfg());
    const run = page.getByTestId(`pcp-run-${PLAIN}`);
    await run.click();
    await expect(run).toBeDisabled();
    await run.click({ force: true, timeout: 500 }).catch(() => undefined);
    await expect(page.getByTestId(`pcp-run-result-${PLAIN}`)).toHaveText('Started. Follow it on the Runs tab.');
    await expect(run).toBeEnabled();
    expect(p.log.starts).toHaveLength(1);
  });

  test('a refused start shows the platform\'s reason and leaves Run usable', async ({ page, request }) => {
    await fake().open(page, request, cfg());
    await page.getByTestId(`pcp-run-${BADRUN}`).click();
    await expect(page.getByTestId(`pcp-run-result-${BADRUN}`)).toContainText('Could not start');
    await expect(page.getByTestId(`pcp-run-${BADRUN}`)).toBeEnabled();
  });

  test('after a start the Runs tab is open to every playbook, and the run is listed once the box has it', async ({ page, request }) => {
    const p = fake({ runs: [{ pb: PLAIN, status: 'finished', ago: 0.05, pk: 700 }] });
    await p.open(page, request, cfg());
    await page.getByTestId(`pcp-run-${PLAIN}`).click();
    await expect(page.getByTestId(`pcp-run-result-${PLAIN}`)).toBeVisible();
    await page.getByTestId('pcp-tab-runs').click();
    await expect(page.getByTestId('pcp-runs-playbook')).toHaveValue('all');
    await expect(page.getByTestId('pcp-run-row-700')).toBeVisible();
  });

  test('on a two-collection tile a playbook from the second collection starts under its own id', async ({ page, request }) => {
    const p = fake();
    await p.open(page, request, cfg({ collections: [{ uuid: CA, name: 'Run Pack' }, { uuid: CB, name: 'Second Pack' }] }));
    await openForm(page, OTHER);
    await expect(page.getByTestId(`pcp-action-col-${OTHER}`)).toHaveText('Second Pack');
    await expect(page.getByTestId(`pcp-run-${OTHER}`)).toBeDisabled();
    await field(page, OTHER, 'tag').locator('input').fill('blue');
    await page.getByTestId(`pcp-run-${OTHER}`).click();
    await expect(page.getByTestId(`pcp-run-result-${OTHER}`)).toBeVisible();
    expect(p.log.starts).toEqual([{ uuid: OTHER, body: { tag: 'blue' } }]);
  });
});

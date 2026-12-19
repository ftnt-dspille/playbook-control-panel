'use strict';
// The Inputs tab: manual inputs waiting on a person, answered one at a time or several together.
const { test, expect } = require('./_render');
const { platform } = require('./_platform');

const CA = 'ca000000-0000-4000-8000-00000000000a';
const CB = 'cb000000-0000-4000-8000-00000000000b';
const CC = 'cc000000-0000-4000-8000-00000000000c';
const APPROVE = 'a0000000-0000-4000-8000-000000000001';
const SECOND = 'b0000000-0000-4000-8000-000000000002';
const ELSEWHERE = 'c0000000-0000-4000-8000-000000000003';
const ALERT = 'd0000000-0000-4000-8000-0000000000d1';

const collections = () => [
  { uuid: CA, name: 'Approvals', playbooks: [{ uuid: APPROVE, name: 'Approve push' }] },
  { uuid: CB, name: 'Second Pack', playbooks: [{ uuid: SECOND, name: 'Second approval' }] },
  { uuid: CC, name: 'Not on the tile', playbooks: [{ uuid: ELSEWHERE, name: 'Somewhere else' }] }
];
const inputs = () => [
  { id: 501, run: 801, pb: APPROVE, title: 'Approve push to firewall', description: 'The automation stops and asks a person before anything is installed.', record: `/api/3/alerts/${ALERT}` },
  { id: 502, run: 802, pb: APPROVE, title: 'Approve block of an address', vars: [{ name: 'reason', label: 'Reason', required: true, formType: 'text' }] },
  { id: 503, run: 803, pb: SECOND, title: 'Second pack approval' },
  { id: 504, run: 804, pb: ELSEWHERE, title: 'Belongs to another collection' },
  { id: 505, run: 805, pb: APPROVE, title: 'Escalate or approve', options: [{ option: 'Approve', primary: true }, { option: 'Escalate' }] }
];
const cfg = (extra) => ({ collection: { uuid: CA, name: 'Approvals' }, panels: ['inputs', 'runs'], layoutPicker: false, ...(extra || {}) });
const two = { collections: [{ uuid: CA, name: 'Approvals' }, { uuid: CB, name: 'Second Pack' }] };
const fake = (o) => platform({ collections: collections(), runs: [], inputs: inputs(), records: { [ALERT]: { name: 'Brute force from 203.0.113.9' } }, ...(o || {}) });
const start = async (p, page, request, c) => { await p.open(page, request, c); await page.getByTestId('pcp-tab-inputs').click(); };
const answer = (id, label) => `pcp-input-answer-${id}-${label}`;

test.describe('Inputs: what is listed', () => {
  test('only inputs of the tile\'s own playbooks, each with title, playbook, description and record', async ({ page, request }) => {
    await start(fake(), page, request, cfg());
    await expect(page.getByTestId('pcp-input-501')).toBeVisible();
    await expect(page.getByTestId('pcp-input-502')).toBeVisible();
    await expect(page.getByTestId('pcp-input-505')).toBeVisible();
    await expect(page.getByTestId('pcp-input-503')).toHaveCount(0);
    await expect(page.getByTestId('pcp-input-504')).toHaveCount(0);
    const card = page.getByTestId('pcp-input-501');
    await expect(card).toContainText('Approve push to firewall');
    await expect(card).toContainText('Approve push');
    await expect(card).toContainText('waiting 2h ago');
    await expect(page.getByTestId('pcp-input-desc-501')).toContainText('asks a person before anything is installed');
    await expect(card.getByRole('link', { name: 'Brute force from 203.0.113.9' })).toHaveAttribute('href', new RegExp(`/alerts/${ALERT}$`));
  });

  test('a second ticked collection brings its inputs in', async ({ page, request }) => {
    await start(fake(), page, request, cfg(two));
    await expect(page.getByTestId('pcp-input-503')).toBeVisible();
    await expect(page.getByTestId('pcp-input-504')).toHaveCount(0);
  });

  test('with nothing waiting the tab says so', async ({ page, request }) => {
    await start(fake({ inputs: [inputs()[3]] }), page, request, cfg());
    await expect(page.getByTestId('pcp-inputs-empty')).toBeVisible();
    await expect(page.locator('[data-testid^="pcp-input-5"]')).toHaveCount(0);
  });

  test('the tab is live: an input that arrives shows up by itself, with no click', async ({ page, request }) => {
    test.setTimeout(60000);
    const p = fake({ inputs: [inputs()[0]] });
    await start(p, page, request, cfg());
    await expect(page.getByTestId('pcp-input-501')).toBeVisible();
    await expect(page.getByTestId('pcp-input-502')).toHaveCount(0);
    p.waiting.push({ ...inputs()[1] });
    // The tab refreshes every 10 s while it is showing (checked on a 5 s tick).
    await expect(page.getByTestId('pcp-input-502')).toBeVisible({ timeout: 25000 });
  });
});

test.describe('Inputs: answering one', () => {
  test('an option sends the answer to that run and the row leaves the list', async ({ page, request }) => {
    const p = fake();
    await start(p, page, request, cfg());
    await page.getByTestId(answer(501, 'Approve')).click();
    await expect(page.getByTestId('pcp-input-501')).toHaveCount(0);
    await expect(page.getByTestId('pcp-input-502')).toBeVisible();
    expect(p.log.answers).toHaveLength(1);
    expect(p.log.answers[0].run).toBe('801');
    expect(p.log.answers[0].body).toEqual({ input: {}, step_iri: '/api/3/workflow_steps/opt-501-Approve', step_id: 1401, manual_input_id: 501, user: '/api/3/people/p1' });
  });

  test('each option carries its own step: Deny goes to the Deny step', async ({ page, request }) => {
    const p = fake();
    await start(p, page, request, cfg());
    await page.getByTestId(answer(501, 'Deny')).click();
    await expect(page.getByTestId('pcp-input-501')).toHaveCount(0);
    expect(p.log.answers[0].body.step_iri).toBe('/api/3/workflow_steps/opt-501-Deny');
  });

  test('a required answer field blocks every option until it is filled, then travels with the answer', async ({ page, request }) => {
    const p = fake();
    await start(p, page, request, cfg());
    await expect(page.getByTestId(answer(502, 'Approve'))).toBeDisabled();
    await expect(page.getByTestId(answer(502, 'Deny'))).toBeDisabled();
    await page.getByTestId('pcp-input-field-502-reason').fill('Seen in the threat feed');
    await expect(page.getByTestId(answer(502, 'Approve'))).toBeEnabled();
    await page.getByTestId(answer(502, 'Approve')).click();
    await expect(page.getByTestId('pcp-input-502')).toHaveCount(0);
    expect(p.log.answers[0].body.input).toEqual({ reason: 'Seen in the threat feed' });
    expect(p.log.answers[0].body.manual_input_id).toBe(502);
  });

  test('a refused answer shows the reason on the row and leaves it answerable', async ({ page, request }) => {
    const bad = inputs().map((i) => (i.id === 501 ? { ...i, answerFails: 'The run already moved on.' } : i));
    await start(fake({ inputs: bad }), page, request, cfg());
    await page.getByTestId(answer(501, 'Approve')).click();
    await expect(page.getByTestId('pcp-input-501')).toContainText('The box reported an error');
    await expect(page.getByTestId('pcp-input-501')).not.toContainText('The run already moved on');
    await expect(page.getByTestId('pcp-input-501')).toBeVisible();
    await expect(page.getByTestId(answer(501, 'Approve'))).toBeEnabled();
  });
});

test.describe('Inputs: answering several together', () => {
  test('one ticked row shows no answer bar; two do', async ({ page, request }) => {
    await start(fake(), page, request, cfg(two));
    await page.getByTestId('pcp-input-pick-501').check();
    await expect(page.getByTestId('pcp-answer-bar')).toHaveCount(0);
    await page.getByTestId('pcp-input-pick-503').check();
    await expect(page.getByTestId('pcp-answer-bar')).toBeVisible();
    await expect(page.getByTestId('pcp-answer-bar')).toContainText('Answer the 2 selected the same way');
    await page.getByTestId('pcp-input-pick-503').uncheck();
    await expect(page.getByTestId('pcp-answer-bar')).toHaveCount(0);
  });

  test('the bar offers only the options every ticked row has', async ({ page, request }) => {
    await start(fake(), page, request, cfg());
    await page.getByTestId('pcp-input-pick-501').check();
    await page.getByTestId('pcp-input-pick-505').check();
    await expect(page.getByTestId('pcp-answer-Approve')).toBeVisible();
    await expect(page.getByTestId('pcp-answer-Deny')).toHaveCount(0);
    await expect(page.getByTestId('pcp-answer-Escalate')).toHaveCount(0);
  });

  test('Approve for two rows, one of them in the second collection, answers both and reports each', async ({ page, request }) => {
    const p = fake();
    await start(p, page, request, cfg(two));
    await page.getByTestId('pcp-input-pick-501').check();
    await page.getByTestId('pcp-input-pick-503').check();
    await page.getByTestId('pcp-answer-Approve').click();
    await expect(page.getByTestId('pcp-answer-result')).toContainText('#501: answered');
    await expect(page.getByTestId('pcp-answer-result')).toContainText('#503: answered');
    expect(p.log.answers.map((a) => a.body.manual_input_id).sort()).toEqual([501, 503]);
    expect(p.log.answers.map((a) => a.run).sort()).toEqual(['801', '803']);
    expect(p.log.answers.every((a) => /opt-50[13]-Approve$/.test(a.body.step_iri))).toBe(true);
  });

  test('a field the ticked rows declare is asked once and its value goes to every answer', async ({ page, request }) => {
    const p = fake();
    await start(p, page, request, cfg());
    await page.getByTestId('pcp-input-pick-501').check();
    await page.getByTestId('pcp-input-pick-502').check();
    await page.getByTestId('pcp-answer-field-reason').fill('Reviewed together');
    await page.getByTestId('pcp-answer-Deny').click();
    await expect(page.getByTestId('pcp-answer-result')).toContainText('#502: answered');
    expect(p.log.answers).toHaveLength(2);
    for (const a of p.log.answers) expect(a.body.input).toEqual({ reason: 'Reviewed together' });
  });

  test('when one answer is refused the others still go through and the report names it', async ({ page, request }) => {
    const bad = inputs().map((i) => (i.id === 505 ? { ...i, answerFails: 'Refused by the platform.' } : i));
    const p = fake({ inputs: bad });
    await start(p, page, request, cfg());
    await page.getByTestId('pcp-input-pick-501').check();
    await page.getByTestId('pcp-input-pick-505').check();
    await page.getByTestId('pcp-answer-Approve').click();
    await expect(page.getByTestId('pcp-answer-result')).toContainText('#501: answered');
    await expect(page.getByTestId('pcp-answer-result')).toContainText('#505');
    await expect(page.getByTestId('pcp-answer-result')).not.toContainText('#505: answered');
    expect(p.log.answers).toHaveLength(2);
  });
});

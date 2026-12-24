'use strict';
// A fake FortiSOAR for the browser tests: collections with playbooks, their runs and schedules. Every request the
// widget makes is answered from this model, so nothing leaves the machine. Times are relative to now.
const hydra = (rows) => ({ '@context': '/api/3/contexts/x', 'hydra:member': rows, 'hydra:totalItems': rows.length });
const HOUR = 3600 * 1000;

// collections: [{ uuid, name, playbooks: [{ uuid, name, manual?, config? }] }]
// runs: [{ pb, status, ago (hours), took (seconds), parent (pk) }]   schedules: [{ id, name, pb, enabled }]
function platform({ collections, runs = [], schedules = [], inputs = [], records = {}, picklists = {}, lookups = {}, startDelayMs = 0 }) {
  const all = [];
  collections.forEach((c) => c.playbooks.forEach((p) => all.push({ ...p, collection: c })));
  const byUuid = {};
  all.forEach((p) => { byUuid[p.uuid] = p; });
  const log = { requests: [], starts: [], answers: [] };
  const waiting = inputs.map((i) => ({ ...i }));
  const runRows = runs.map((r, i) => {
    const created = Date.now() - r.ago * HOUR;
    return { '@id': `/api/wf/api/workflows/${r.pk || 1000 + i}/`, name: byUuid[r.pb].name, status: r.status,
      created: new Date(created).toISOString(), modified: new Date(created + (r.took === undefined ? 20 : r.took) * 1000).toISOString(),
      template_iri: `/api/3/workflows/${r.pb}`, parent_wf: r.parent ? `/api/wf/api/workflows/${r.parent}/` : null };
  });

  async function handle(route) {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname;
    const m = req.method();
    const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
    log.requests.push(`${m} ${p}${url.search}`);
    if (p === '/api/3/actors/current') return json({ '@id': '/api/3/people/p1', username: 'tester' });
    if (p === '/api/3/workflow_collections') return json(hydra(collections.map((c) => ({ uuid: c.uuid, name: c.name }))));
    if (p === '/api/3/workflows' && m === 'GET') {
      const col = decodeURIComponent(url.searchParams.get('collection') || '').split('/').pop();
      const c = collections.find((x) => x.uuid === col);
      return json(hydra((c ? c.playbooks : []).map((pb) => ({ uuid: pb.uuid, name: pb.name, isActive: pb.active !== false, description: pb.description || '',
        triggerStep: `/api/3/workflow_steps/trg-${pb.uuid}` }))));
    }
    let hit = /^\/api\/3\/workflow_steps\/trg-(.+)$/.exec(p);
    if (hit) { const pb = byUuid[hit[1]]; return json(pb.manual === false
      ? { stepType: { name: 'cybersponse.post_create' }, arguments: {} }
      : { stepType: { name: 'cybersponse.action', displayName: 'Manual' }, arguments: { title: pb.buttonLabel || pb.name, resources: [pb.module || 'alerts'], route: 'x', inputVariables: pb.inputVariables || [] } }); }
    hit = /^\/api\/3\/workflow_steps\/cfg-(.+)$/.exec(p);
    if (hit) { const pb = byUuid[hit[1]]; return json({ uuid: `cfg-${pb.uuid}`, name: 'Configuration', arguments: pb.config || {} }); }
    hit = /^\/api\/3\/workflows\/([^/]+)$/.exec(p);
    if (hit && m === 'GET' && byUuid[hit[1]]) return json({ steps: [`/api/3/workflow_steps/cfg-${hit[1]}`] });
    if (p === '/api/query/workflow_steps') {
      const uuids = JSON.parse(req.postData() || '{}').filters[0].value;
      return json(hydra(uuids.map((u) => { const pb = byUuid[u.replace(/^cfg-/, '')]; return { uuid: u, name: 'Configuration', arguments: (pb && pb.config) || {} }; })));
    }
    if (p === '/api/wf/api/workflows/log_list/') {
      const tpl = decodeURIComponent(url.searchParams.get('template_iri') || '').split('/').pop();
      return json(hydra(runRows.filter((r) => r.template_iri.endsWith(tpl))));
    }
    if (p.startsWith('/api/wf/api/historical-workflows')) return json(hydra([]));
    if (p === '/api/wf/api/scheduled/') {
      return json(hydra(schedules.map((s) => ({ id: s.id, name: s.name, enabled: s.enabled, task: 'workflow.tasks.periodic_task',
        crontab: { minute: '*/5', hour: '*', day_of_month: '*', month_of_year: '*', day_of_week: '*' },
        kwargs: { wf_iri: `/api/3/workflows/${s.pb}` } }))));
    }
    hit = /^\/api\/triggers\/1\/notrigger\/(.+)$/.exec(p);
    if (hit && m === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      log.starts.push({ uuid: hit[1], body });
      if (startDelayMs) await new Promise((r) => setTimeout(r, startDelayMs));
      const pb = byUuid[hit[1]];
      if (pb && pb.startFails) return json({ 'hydra:description': pb.startFails, message: pb.startFails }, 400);
      return json({ task_id: 't' + log.starts.length });
    }
    if (p === '/api/3/picklist_names') {
      const name = url.searchParams.get('name');
      return json(hydra(picklists[name] ? [{ name, picklists: picklists[name].map((v, i) => ({ itemValue: v, orderIndex: i })) }] : []));
    }
    hit = /^\/api\/3\/([a-z_]+)$/.exec(p);
    if (hit && m === 'GET' && lookups[hit[1]]) return json(hydra(lookups[hit[1]].map((r) => ({ '@id': `/api/3/${hit[1]}/${r.uuid}`, uuid: r.uuid, name: r.name }))));
    if (p === '/api/wf/api/manual-wf-input/list_wfinput/') {
      const flag = JSON.parse(req.postData() || '{}').unauthenticated_input;
      return json(hydra(flag ? [] : waiting.map((i) => ({ id: i.id }))));
    }
    hit = /^\/api\/wf\/api\/manual-wf-input\/(\d+)\/retrieve_wfinput\/$/.exec(p);
    if (hit) {
      const i = waiting.find((x) => String(x.id) === hit[1]);
      if (!i) return json({}, 404);
      return json({ workflow: i.run, step_id: i.stepId || 900 + i.id, record: i.record || '', created: new Date(Date.now() - 2 * HOUR).toISOString(),
        input: { schema: { title: i.title, description: i.description || '', inputVariables: i.vars || [] } },
        response_mapping: { options: (i.options || [{ option: 'Approve', primary: true }, { option: 'Deny' }]).map((o) => ({ option: o.option, primary: !!o.primary, step_iri: `/api/3/workflow_steps/opt-${i.id}-${o.option}` })) } });
    }
    hit = /^\/api\/wf\/api\/workflows\/(\d+)\/wfinput_resume\/$/.exec(p);
    if (hit && m === 'POST') {
      const body = JSON.parse(req.postData() || '{}');
      log.answers.push({ run: hit[1], body });
      const i = waiting.find((x) => String(x.id) === String(body.manual_input_id));
      if (i && i.answerFails) return json({ message: i.answerFails, 'hydra:description': i.answerFails }, 500);
      if (i) waiting.splice(waiting.indexOf(i), 1);
      return json({ ok: true });
    }
    hit = /^\/api\/wf\/api\/workflows\/(\d+)\/$/.exec(p);
    if (hit && m === 'GET' && waiting.some((x) => String(x.run) === hit[1])) {
      const i = waiting.find((x) => String(x.run) === hit[1]);
      return json({ name: byUuid[i.pb].name, status: 'awaiting', template_iri: `/api/3/workflows/${i.pb}`, steps: [{ name: 'Wait', status: 'awaiting' }] });
    }
    hit = /^\/api\/query\/([a-z_]+)$/.exec(p);
    if (hit && m === 'POST' && Object.keys(records).length) {
      const uuids = (JSON.parse(req.postData() || '{}').filters || [{ value: [] }])[0].value || [];
      return json(hydra(uuids.filter((u) => records[u]).map((u) => ({ uuid: u, name: records[u].name }))));
    }
    return json(hydra([]));
  }

  // Boots the widget in the harness with this platform behind it and the given widget config.
  async function open(page, request, cfg, { harness = `http://localhost:${Number(process.env.E2E_BASE_PORT) || 14401}` } = {}) {
    const { waitForRender } = require('./_render');
    const data = await (await request.get(`${harness}/_fsr/widgets`)).json();
    const id = data.widgets.find((x) => x.name === 'playbookControlPanel').id;
    await page.route('**/locales/**', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
    await page.route('**/api/**', handle);
    await page.addInitScript(([wid, c]) => {
      sessionStorage.clear();
      localStorage.setItem('harness.widget', wid);
      localStorage.setItem('harness.ctx', 'dashboard');
      localStorage.setItem('harness:config:' + wid, JSON.stringify(c));
    }, [id, cfg]);
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await waitForRender(page);
    return id;
  }
  return { open, handle, log, waiting };
}

module.exports = { platform, hydra, HOUR };

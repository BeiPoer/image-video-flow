import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createProjectAgent } from '../project-agent.js';
import { defaults } from '../model-settings.js';
import { formatPrice } from '../public/generation-config.js';
import { migrateMediaNumbers, numberMedia, providerPrompt } from '../project-media.js';
import { responseLines } from '../public/response-lines.js';
import { bindProjectAgent } from '../public/project-agent.js';

test('fixed numbering survives ordering, expiry, and later additions', () => {
  const project = { id: 'p' };
  const state = {
    projects: [project], shots: [{ id: 'shot', projectId: 'p' }], tasks: [],
    assets: [
      { id: 'b', projectId: 'p', kind: 'image', createdAt: '2026-01-01', deletedAt: '2026-01-09' },
      { id: 'a', projectId: 'p', kind: 'image', createdAt: '2026-01-01' },
      { id: 'v', projectId: 'p', kind: 'video', createdAt: '2026-01-01' },
    ],
    results: [{ id: 'c', shotId: 'shot', kind: 'image', createdAt: '2026-01-02' }],
  };
  migrateMediaNumbers(state);
  assert.deepEqual([...state.assets, ...state.results].map(item => item.mediaNumber), [2, 1, 1, 3]);
  state.assets.reverse();
  state.assets = state.assets.filter(item => item.id !== 'b');
  const newest = { id: 'd', kind: 'image', projectId: 'p' };
  numberMedia(project, newest);
  state.assets.push(newest);
  migrateMediaNumbers(state);
  assert.equal(newest.mediaNumber, 4);
  const task = { kind: 'image', fixedMentions: true, prompt: '@图4 和 @图1', referenceImageIds: ['a', 'd'] };
  assert.equal(providerPrompt(task, id => state.assets.find(item => item.id === id)), '@图2 和 @图1');
  assert.throws(() => providerPrompt({ ...task, prompt: '@图2' }, id => state.assets.find(item => item.id === id)), { status: 400 });
  assert.equal(providerPrompt({ ...task, prompt: '@图4 和 @外部图1', referenceImageIds: ['legacy', 'd'] }, id => id === 'legacy' ? {} : newest), '@图2 和 @图1');
});

test('visual batches require explicit confirmation and retry only confirmed failed prompts', async t => {
  const seen = [];
  const mock = createServer(async (req, res) => {
    let request = '';
    for await (const chunk of req) request += chunk;
    seen.push(JSON.parse(request));
    const plan = {
      skill: 'variations', prompts: Array.from({ length: 10 }, (_, i) => '创意 ' + (i + 1) + ' @图4'),
      references: [{ label: '图4', use: '商品' }],
    };
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: '已整理方案', plan }) } }] }));
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  t.after(() => { mock.closeAllConnections(); mock.close(); });
  const settings = { ...defaults, TEXT_MODEL: 'mock-vision', TEXT_API_KEY: 'mock-key', TEXT_BASE_URL: 'http://127.0.0.1:' + mock.address().port, OPENAI_IMAGE_PRICE: '0.1' };
  const createdAt = new Date().toISOString();
  const state = {
    projects: [{ id: 'p' }, { id: 'other' }], shots: [], results: [], tasks: [],
    assets: [
      { id: 'asset-a', kind: 'image', mediaNumber: 4, name: '商品', projectId: 'p', dataUrl: 'present', createdAt },
      { id: 'asset-old', kind: 'image', mediaNumber: 1, name: '过期', projectId: 'p', deletedAt: createdAt, createdAt },
      { id: 'asset-b', kind: 'image', mediaNumber: 9, name: '其他项目', projectId: 'other', createdAt },
    ],
  };
  let snapshot, taskNum = 0;
  const started = [];
  const handle = createProjectAgent({
    jsonBody: async req => req.body,
    send: (res, status, value) => Object.assign(res, { status, value }),
    saveState: async next => { snapshot = structuredClone(next); },
    currentSettings: () => settings,
    buildTask: body => ({ ...body, id: 't' + (++taskNum), status: 'queued' }),
    startTask: task => started.push(task),
    imageOriginal: async () => 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><rect width="30" height="30" fill="blue"/></svg>'),
  });
  async function call(path = '', body, project = 'p') {
    const res = {}, url = new URL('http://local/api/projects/' + project + '/agent' + path);
    await handle({ method: body ? 'POST' : 'GET', body, headers: { 'content-type': 'application/json' } }, res, url.pathname, url, state);
    return res.value;
  }
  await assert.rejects(call('/message', { text: '@图1 帮我看图' }), { status: 400 });
  await assert.rejects(call('/message', { text: '@图9 帮我看图' }), { status: 400 });
  const drafted = await call('/message', { text: '按 @图4 做 10 张商品图' });
  assert.match(seen[0].messages.at(-1).content.find(item => item.type === 'image_url').image_url.url, /^data:image\/jpeg;base64,/);
  assert.equal(state.tasks.length, 0);
  assert.equal((await call('', undefined, 'other')).plans.length, 0);
  const [plan] = drafted.plans;
  assert.equal(plan.prompts.length, 10);
  assert.equal(formatPrice(plan.estimatedCost), '1.00');
  assert.equal(plan.fingerprint, undefined);

  settings.OPENAI_IMAGE_PRICE = '0.2';
  await assert.rejects(call('/plan/' + plan.id, { action: 'confirm' }), { status: 409 });
  const revised = await call('/plan/' + plan.id, { action: 'refresh' });
  const current = revised.plans.find(plan => plan.status === 'pending');
  assert.equal(formatPrice(current.estimatedCost), '2.00');
  await call('/message', { text: '确认生成' });
  await call('/plan/' + current.id, { action: 'confirm' });
  assert.equal(state.tasks.length, 10);
  assert.equal(started.length, 10);
  assert.equal(snapshot.projectAgents.p.plans.find(plan => plan.id === current.id).taskIds.length, 10);
  assert.equal(new Set(started.map(task => task.prompt)).size, 10);
  started[3].status = 'failed';
  started[5].status = 'unknown';
  const retried = await call('/plan/' + current.id, { action: 'retry' });
  const retry = retried.plans.find(plan => plan.status === 'pending');
  assert.deepEqual(retry.prompts, [started[3].prompt]);
  assert.equal(started.length, 10);
  await call('/plan/' + retry.id, { action: 'confirm' });
  assert.equal(started.length, 11);
  assert.equal(started.at(-1).prompt, started[3].prompt);
});

test('ordinary replies arrive before completion, while plans arrive only after they are saved', { timeout: 8000 }, async t => {
  const gates = new Map(['chat', 'plan'].map(name => [name, Promise.withResolvers()]));
  const planStarted = Promise.withResolvers();
  const upstream = await listen(createServer(async (req, res) => {
    const body = await readJson(req);
    const message = body.messages.at(-1).content[0].text;
    assert.equal(body.stream, true);
    if (message.startsWith('兼容')) {
      res.setHeader('content-type', 'application/json');
      return res.end(JSON.stringify({ choices: [{ message: { content: '{"reply":"完整回复","plan":null}' } }] }));
    }
    const plan = message.startsWith('生图');
    const broken = message.startsWith('中断');
    const first = plan ? '{"lookAt":[],"plan":{"skill":"image","prompts":["暖色产品图"],"references":[]},"reply":"请确认'
      : '{"lookAt":[],"plan":null,"reply":"先到这句\\n\\u';
    const tail = plan ? '。"}' : '7b2c二句"}';
    const event = content => 'data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\r\n\r\n';
    res.setHeader('content-type', 'text/event-stream');
    const bytes = Buffer.from(event(first));
    const split = bytes.indexOf(Buffer.from(plan ? '暖' : '先')) + 1;
    res.write(bytes.subarray(0, split));
    res.write(bytes.subarray(split));
    if (broken) return res.end();
    if (plan) planStarted.resolve();
    await gates.get(plan ? 'plan' : 'chat').promise;
    res.end(event(tail) + 'data: [DONE]\r\n\r\n');
  }));
  const state = { projects: [{ id: 'p' }], shots: [], tasks: [], assets: [], results: [] };
  const settings = { ...defaults, TEXT_API_KEY: 'test-key', TEXT_MODEL: 'test-model', TEXT_BASE_URL: origin(upstream) };
  const saves = [];
  const agent = createProjectAgent({
    currentSettings: () => settings,
    jsonBody: readJson,
    send: sendJson,
    saveState: async next => { saves.push(structuredClone(next)); },
    buildTask: () => ({}),
  });
  const app = await listen(createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try { await agent(req, res, url.pathname, url, state); }
    catch (err) { sendJson(res, err.status || 500, { error: err.message }); }
  }));
  t.after(() => {
    for (const gate of gates.values()) gate.resolve();
    for (const server of [app, upstream]) { server.closeAllConnections(); server.close(); }
  });
  const path = origin(app) + '/api/projects/p/agent';
  const post = text => fetch(path + '/message', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: JSON.stringify({ text }), signal: AbortSignal.timeout(4000),
  });
  const chat = await post('普通聊天');
  assert.match(chat.headers.get('content-type'), /ndjson/);
  const chunks = responseLines(chat.body, 500000);
  assert.deepEqual(JSON.parse((await chunks.next()).value), { type: 'delta', text: '先到这句\n' });
  assert.equal(saves.length, 0);
  gates.get('chat').resolve();
  const remaining = [];
  for await (const line of chunks) remaining.push(JSON.parse(line));
  assert.deepEqual(remaining[0], { type: 'delta', text: '第二句' });
  assert.equal(remaining[1].view.messages.at(-1).text, '先到这句\n第二句');

  const planRequest = post('生图');
  await planStarted.promise;
  assert.equal(saves.length, 1);
  gates.get('plan').resolve();
  const planEvents = [];
  for await (const line of responseLines((await planRequest).body, 500000)) planEvents.push(JSON.parse(line));
  assert.deepEqual(planEvents.map(event => event.type), ['done']);
  assert.equal(planEvents[0].view.plans[0].status, 'pending');
  assert.equal(saves.at(-1).projectAgents.p.plans.length, 1);
  assert.equal(state.tasks.length, 0);

  const brokenEvents = [];
  for await (const line of responseLines((await post('中断')).body, 500000)) brokenEvents.push(JSON.parse(line));
  assert.deepEqual(brokenEvents.map(event => event.type), ['delta', 'error']);
  assert.equal(saves.length, 2);

  const compatible = [];
  for await (const line of responseLines((await post('兼容完整回复')).body, 500000)) compatible.push(JSON.parse(line));
  assert.deepEqual(compatible.map(event => event.type), ['done']);
  assert.equal(compatible[0].view.messages.at(-1).text, '完整回复');
});

test('agent view exposes result prompts and panel copies messages and thumbnail prompts', async t => {
  const createdAt = new Date().toISOString();
  const state = {
    projects: [{ id: 'p' }],
    shots: [{ id: 's1', projectId: 'p' }],
    tasks: [{ id: 't1', kind: 'image', prompt: '电影级暖光咖啡杯特写', status: 'completed', resultIds: ['res-1'] }],
    assets: [{ id: 'asset-1', projectId: 'p', kind: 'image', mediaNumber: 1, name: '原图.png', dataUrl: 'present', createdAt }],
    results: [{ id: 'res-1', shotId: 's1', taskId: 't1', kind: 'image', mediaNumber: 2, name: '结果图', dataUrl: 'present', prompt: '旧提示词', createdAt }],
  };
  const handle = createProjectAgent({
    jsonBody: async req => req.body,
    send: (res, status, value) => Object.assign(res, { status, value }),
    saveState: async () => {},
    currentSettings: () => ({ ...defaults }),
    buildTask: () => ({}),
    startTask: () => {},
  });
  const res = {}, url = new URL('http://local/api/projects/p/agent');
  await handle({ method: 'GET', headers: {} }, res, url.pathname, url, state);
  assert.equal(res.value.assets['res-1'].prompt, '电影级暖光咖啡杯特写');
  assert.equal(res.value.assets['asset-1'].prompt, undefined);

  const elements = new Map();
  const stub = id => {
    if (!elements.has(id)) {
      const listeners = new Map();
      elements.set(id, {
        id, hidden: false, disabled: false, value: '', textContent: '', innerHTML: '', scrollTop: 0, scrollHeight: 0, clientHeight: 0,
        dataset: {}, style: {},
        setAttribute() {}, removeAttribute() {}, focus() {}, querySelector() { return null; }, querySelectorAll() { return []; },
        addEventListener(type, fn) { listeners.set(type, fn); },
        async click(target) { await listeners.get('click')?.({ target }); },
      });
    }
    return elements.get(id);
  };
  const prevWindow = globalThis.window, prevNavigator = globalThis.navigator;
  const copied = [];
  globalThis.window = { matchMedia: () => ({ matches: true }) };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { clipboard: { writeText: async text => { copied.push(text); } } },
  });
  t.after(() => {
    globalThis.window = prevWindow;
    Object.defineProperty(globalThis, 'navigator', { configurable: true, value: prevNavigator });
  });

  const located = [];
  const panel = bindProjectAgent({
    $: selector => stub(selector.replace(/^#/, '')),
    request: async () => ({
      configured: true, model: 'mock', more: false, plans: [], tasks: [],
      assets: res.value.assets,
      messages: [
        { id: 'm1', role: 'user', text: '看看 @图1 和 @图2', references: [{ id: 'asset-1', label: '图1' }, { id: 'res-1', label: '图2' }] },
        { id: 'm2', role: 'assistant', text: '图2 的光影氛围很贴合需求。' },
      ],
    }),
    state,
    currentProject: () => ({ id: 'p' }),
    assetsForProject: () => [
      { id: 'asset-1', label: '图1', kind: 'image', name: '原图.png', prompt: '', thumbnail: '/api/thumbnails/asset-1', available: true },
      { id: 'res-1', label: '图2', kind: 'image', name: '结果图', prompt: '电影级暖光咖啡杯特写', thumbnail: '/api/thumbnails/res-1', available: true },
    ],
    locate: id => located.push(id),
    onGeneration: async () => {},
    flushMaterials: async () => {},
    sourceUrl: value => value,
  });
  panel.render();
  await new Promise(resolve => setImmediate(resolve));

  const html = stub('agentMessages').innerHTML;
  assert.match(html, /data-agent-copy-message="m1"/);
  assert.match(html, /data-agent-copy-message="m2"/);
  assert.match(html, /data-agent-copy-prompt="res-1"/);
  assert.doesNotMatch(html, /data-agent-copy-prompt="asset-1"/);

  const msgButton = { dataset: { agentCopyMessage: 'm2' }, closest: selector => selector === '[data-agent-copy-message]' ? msgButton : null };
  await stub('agentTimeline').click(msgButton);
  assert.deepEqual(copied, ['图2 的光影氛围很贴合需求。']);
  assert.equal(msgButton.dataset.copied, 'true');

  const promptButton = { dataset: { agentCopyPrompt: 'res-1' }, closest: selector => selector === '[data-agent-copy-prompt]' ? promptButton : null };
  await stub('agentTimeline').click(promptButton);
  assert.deepEqual(copied, ['图2 的光影氛围很贴合需求。', '电影级暖光咖啡杯特写']);
  assert.equal(promptButton.dataset.copied, 'true');
  assert.deepEqual(located, []);
});

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

function origin(server) { return 'http://127.0.0.1:' + server.address().port; }

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks));
}

function sendJson(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

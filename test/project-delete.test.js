import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startWorkflowServer } from './fixtures/workflow-server.js';

test('project deletion waits for generation and persists only the requested cascade', async t => {
  const app = await startWorkflowServer({
    projects:[{id:'p1'},{id:'p2'}], shots:[{id:'s1',projectId:'p1'},{id:'s2',projectId:'p2'}],
    assets:[{id:'asset-one',projectId:'p1'},{id:'asset-two',projectId:'p2'},{id:'asset-shared'}],
    tasks:[], results:[]
  });
  t.after(app.stop);
  const call = (path, method, body) => app.fetch(app.base + path, {method, headers:{'content-type':'application/json'}, body:JSON.stringify(body)});
  app.holdImages();
  assert.equal((await call('/api/tasks','POST',{shotId:'s1',kind:'image',prompt:'测试'})).status,202);
  assert.equal((await call('/api/projects/p1','DELETE')).status,409);
  app.releaseImages();
  for (let i=0; i<100; i++) {
    const state = await (await call('/api/bootstrap','GET')).json();
    if (state.tasks[0].status === 'completed' && state.results.length) break;
    assert.ok(i<99,'generation did not finish');
    await delay(30);
  }
  assert.equal((await call('/api/projects/p1','DELETE')).status,200);
  const saved = JSON.parse(await readFile(join(app.dir,'state.json'),'utf8'));
  assert.deepEqual(saved.projects.map(p=>p.id),['p2']);
  assert.deepEqual(saved.shots.map(s=>s.id),['s2']);
  assert.deepEqual(saved.assets.map(a=>a.id),['asset-two','asset-shared']);
  assert.deepEqual(saved.tasks,[]);
  assert.deepEqual(saved.results,[]);
  assert.equal((await call('/api/projects/p1','DELETE')).status,404);
  assert.equal((await call('/api/shots','POST',{projectId:'p1'})).status,404);
});

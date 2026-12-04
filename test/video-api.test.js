import test from 'node:test';
import assert from 'node:assert/strict';
import { checkVideoTaskOnce, generateVideo, VIDEO_POLL_MAX_MS, videoPollDelayMs, videoRequest } from '../video-api.js';
import { defaults, validateSettings } from '../model-settings.js';
const config = { ...defaults, VIDEO_API_TYPE: 'volcengine', SEEDANCE_BASE_URL: 'https://provider.example/root/', SEEDANCE_API_KEY: 'video-mock-secret' };
const png = 'data:image/png;base64,aW1hZ2U=';
test('Ark sends nine reference images in selection order and rejects a tenth', () => {
  const referenceImages = Array.from({length:9}, (_, i) => 'https://media.example.test/' + i + '.png');
  const {body} = videoRequest('test', null, {referenceImages}, config);
  assert.deepEqual(body.content.slice(1), referenceImages.map(url => ({type:'image_url', image_url:{url}, role:'reference_image'})));
  assert.throws(() => videoRequest('test', png, {referenceImages}, config), /9 张/);
});
test('OpenAI-compatible ratios and resolution reach Seedance metadata in every input mode', () => {
  const cfg={...config,VIDEO_API_TYPE:'openai'};
  const modes=[{}, {referenceImages:[]}, {referenceImages:['https://media.example.test/ref.png']}, {firstImage:'https://media.example.test/first.png',lastImage:'https://media.example.test/last.png'}];
  for(const ratio of ['16:9','9:16','1:1','4:3','3:4','21:9','adaptive']){
    for(const resolution of ['480p','720p','1080p','4k']){
      for(const mode of modes){
        const {body,path}=videoRequest('test',null,{ratio,resolution,...mode},cfg);
        assert.equal(path,'/videos');assert.equal(body.metadata.ratio,ratio);assert.equal(body.metadata.resolution,resolution);
        if(!['16:9','9:16'].includes(ratio))assert.equal(Object.hasOwn(body,'size'),false,'ratio extensions must not send a conflicting pixel size');
        if(mode.referenceImages?.length)assert.equal(body.metadata.content[0].role,'reference_image');
        if(mode.firstImage)assert.deepEqual(body.metadata.content.map(item=>item.role),['first_frame','last_frame']);
      }
    }
    const single=videoRequest('single',png,{ratio,resolution:'720p'},cfg).body;
    assert.equal(single.metadata.ratio,ratio);assert.deepEqual(single.input_reference,{image_url:png});
  }
  const legacy=videoRequest('legacy',null,{videoSize:'1280x720'},cfg).body;
  assert.equal(legacy.size,'1280x720');assert.deepEqual(legacy.metadata,{ratio:'16:9',resolution:'720p'});
  assert.throws(()=>videoRequest('bad',null,{ratio:'2:1'},cfg),/画幅比例/);
  assert.throws(()=>videoRequest('conflict',null,{ratio:'1:1',videoSize:'1280x720'},cfg),/画幅比例不匹配/);
  assert.throws(()=>videoRequest('conflict',null,{ratio:'adaptive',videoSize:'1280x720'},cfg),/画幅比例不匹配/);
});

test('OpenAI-compatible adaptive and square requests retain ratio metadata over HTTP', async()=>{
  for(const ratio of ['adaptive','1:1']){
    const mock=mockCalls([{path:'/videos',method:'POST',value:{id:'ratio-video',status:'completed',video_url:'https://example.com/result.mp4'},check:body=>{
      assert.deepEqual(body.metadata,{ratio,resolution:'720p',content:[{type:'image_url',image_url:{url:'https://example.com/ref.png'},role:'reference_image'}]});
      assert.equal(body.size,undefined);
    }}]);
    const result=await generateVideo('test',null,{ratio,resolution:'720p',referenceImages:['https://example.com/ref.png']},{...config,VIDEO_API_TYPE:'openai'},undefined,mock.options);
    assert.equal(result.url,'https://example.com/result.mp4');assert.equal(mock.calls.length,1);
  }
});
function mockCalls(steps) {
  const calls = [];
  const fetch = async (url, init) => {
    const call = { url, method: init.method || 'GET', auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null };
    calls.push(call);
    const step = steps.shift();
    assert.ok(step, `Unexpected request ${url}`);
    assert.equal(call.url, config.SEEDANCE_BASE_URL.replace(/\/+$/, '') + step.path);
    assert.equal(call.method, step.method || 'GET');
    assert.equal(call.auth, 'Bearer video-mock-secret');
    if (step.check) step.check(call.body);
    if (step.error) throw step.error;
    return step.response || Response.json(step.value, { status: step.status || 200 });
  };
  return { calls, options: { fetch, sleep: async () => {}, maxPolls: 3, pollInterval: 0 } };
}

test('video defaults use OpenAI, reject unknown types and use protocol-specific parameters', () => {
  assert.equal(defaults.VIDEO_API_TYPE, 'openai');
  assert.equal(videoRequest('test', null, {}, {...config, VIDEO_API_TYPE: undefined}).type, 'openai');
  assert.equal(validateSettings({ VIDEO_API_TYPE: 'kyyReactApi' }, defaults).VIDEO_API_TYPE, 'kyyReactApi');
  assert.throws(() => validateSettings({ VIDEO_API_TYPE: 'guess' }, defaults), { status: 400 });
  assert.throws(() => videoRequest('test', png, {}, { ...config, VIDEO_API_TYPE: 'kyyReactApi' }), /公网可访问 URL/);
  assert.throws(() => videoRequest('test', 'assetId://abc', {}, { ...config, VIDEO_API_TYPE: 'openai' }), /仅适用于/);
  assert.throws(() => videoRequest('test', null, { duration: 31 }, { ...config, VIDEO_API_TYPE: 'kyyReactApi' }), /1–30/);
  assert.throws(() => videoRequest('test', 'javascript:alert(1)', {}, config), /地址/);
  const request = videoRequest('test', png, { size: '1024x1536' }, { ...config, VIDEO_API_TYPE: 'openai' });
  assert.deepEqual(request.body.input_reference, { image_url: png });
  assert.equal(request.body.size, '720x1280'); // Image size must not accidentally become the video size.
  assert.equal(request.body.seconds, '8');
});

test('kyyReactApi maps image, video, audio references and first/last frame modes', () => {
  const refs=videoRequest('multimodal',null,{duration:5,referenceImages:['https://media.example.test/a.png'],referenceVideos:['https://media.example.test/b.mp4'],referenceAudios:['https://media.example.test/c.mp3']},{...config,VIDEO_API_TYPE:'kyyReactApi'});
  assert.deepEqual(refs.body.reference_images,['https://media.example.test/a.png']);
  assert.deepEqual(refs.body.reference_videos,['https://media.example.test/b.mp4']);
  assert.deepEqual(refs.body.reference_audios,['https://media.example.test/c.mp3']);
  const frames=videoRequest('frames',null,{duration:5,firstImage:'https://media.example.test/first.png',lastImage:'https://media.example.test/last.png'},{...config,VIDEO_API_TYPE:'kyyReactApi'});
  assert.equal(frames.body.first_image,'https://media.example.test/first.png');
  assert.equal(frames.body.last_image,'https://media.example.test/last.png');
  assert.throws(()=>videoRequest('conflict',null,{duration:5,firstImage:'https://media.example.test/first.png',referenceImages:['https://media.example.test/ref.png']},{...config,VIDEO_API_TYPE:'kyyReactApi'}),/不能与多模态参考素材混用/);
  assert.throws(()=>videoRequest('audio alone',null,{duration:5,referenceAudios:['https://media.example.test/a.mp3']},{...config,VIDEO_API_TYPE:'kyyReactApi'}),/必须同时包含图片或视频/);
});

test('Ark retains the content API and succeeded response mapping', async () => {
  const mock = mockCalls([
    { path: '/contents/generations/tasks', method: 'POST', value: { id: 'ark-id', status: 'queued' }, check: body => {
      assert.deepEqual(body.content[1], { type: 'image_url', image_url: { url: 'https://example.com/image.png' }, role: 'reference_image' });
      assert.equal(body.duration, 6);
      assert.equal(body.generate_audio, true);
    } },
    { path: '/contents/generations/tasks/ark-id', value: { status: 'succeeded', content: { video_url: 'https://example.com/ark.mp4' } } },
  ]);
  const result = await generateVideo('test', 'https://example.com/image.png', {}, config, undefined, mock.options);
  assert.equal(result.url, 'https://example.com/ark.mp4');
  assert.equal(result.type, 'volcengine');
});

test('OpenAI Video posts input_reference, polls, then downloads authenticated binary content', async () => {
  const updates = [];
  const mock = mockCalls([
    { path: '/videos', method: 'POST', value: { id: 'video-123', status: 'queued' }, check: body => {
      assert.equal(body.model, 'custom-video');
      assert.equal(body.seconds, '8');
      assert.deepEqual(body.input_reference, { image_url: png });
      assert.equal(body.aspect_ratio, undefined);
    } },
    { path: '/videos/video-123', value: { status: 'in_progress', progress: 42 } },
    { path: '/videos/video-123', value: { status: 'completed' } },
    { path: '/videos/video-123/content', response: new Response('mock mp4 bytes', { headers: { 'content-type': 'video/mp4' } }) },
  ]);
  const result = await generateVideo('test', png, { duration: 8 }, { ...config, VIDEO_API_TYPE: 'openai', SEEDANCE_MODEL: 'custom-video' }, update => updates.push(update), mock.options);
  assert.equal(await result.response.text(), 'mock mp4 bytes');
  assert.ok(updates.some(update => update.remoteTaskId === 'video-123' && update.progress === 42));
});

test('OpenAI-compatible video_url completes without fetching protected content unnecessarily', async () => {
  const mock = mockCalls([{ path: '/videos', method: 'POST', value: { id: 'compat-id', status: 'completed', video_url: 'https://example.com/compat.mp4' } }]);
  const result = await generateVideo('test', null, {}, { ...config, VIDEO_API_TYPE: 'openai' }, undefined, mock.options);
  assert.equal(result.url, 'https://example.com/compat.mp4');
  assert.equal(mock.calls.length, 1);
});

test('resuming all video protocols skips paid submission, reference validation and asset uploads', async () => {
  for (const [type, path, value] of [
    ['openai', '/videos', { status: 'completed', video_url: 'https://example.com/resumed.mp4' }],
    ['volcengine', '/contents/generations/tasks', { status: 'succeeded', content: { video_url: 'https://example.com/resumed.mp4' } }],
    ['kyyReactApi', '/v2/model-center/tasks', { status: 'completed', result_url: 'https://example.com/resumed.mp4' }],
  ]) {
    const mock = mockCalls([{ path: path + '/existing%2Fid', value }]);
    const result = await generateVideo('', 'expired reference', { duration: -1 }, { ...config, VIDEO_API_TYPE: type }, undefined, { ...mock.options, remoteTaskId: 'existing/id' });
    assert.equal(result.url, 'https://example.com/resumed.mp4'); assert.equal(mock.calls.length, 1);
    assert.equal(result.remoteId, 'existing/id');
  }
  const mock = mockCalls([
    { path: '/videos/existing', value: { status: 'completed' } },
    { path: '/videos/existing/content', response: new Response('resumed mp4', { headers: { 'content-type': 'video/mp4' } }) },
  ]);
  const result = await generateVideo('', null, {}, { ...config, VIDEO_API_TYPE: 'openai' }, undefined, { ...mock.options, remoteTaskId: 'existing' });
  assert.equal(await result.response.text(), 'resumed mp4');
  const missing = mockCalls([{ path: '/videos/missing', status: 404, value: {} }]);
  await assert.rejects(generateVideo('', null, {}, { ...config, VIDEO_API_TYPE: 'openai' }, undefined, { ...missing.options, remoteTaskId: 'missing' }), { uncertain: true });
  for (const remoteTaskId of ['', null, 123]) {
    const invalid = mockCalls([]);
    await assert.rejects(generateVideo('', null, {}, config, undefined, { ...invalid.options, remoteTaskId }), /无效的上游任务 ID/);
    assert.equal(invalid.calls.length, 0);
  }
});

test('OpenAI-compatible Seedance sends all nine references and ordered frame roles through metadata.content',()=>{
  const cfg={...config,VIDEO_API_TYPE:'openai'};
  const images=Array.from({length:9},(_,index)=>'https://example.test/'+index+'.png');
  const refs=videoRequest('nine images',null,{referenceImages:images},cfg);
  assert.deepEqual(refs.body.metadata.content,images.map(url=>({type:'image_url',image_url:{url},role:'reference_image'})));
  assert.equal(refs.body.input_reference,undefined);
  const frames=videoRequest('frames',null,{firstImage:png,lastImage:images[1]},cfg);
  assert.deepEqual(frames.body.metadata.content,[{type:'image_url',image_url:{url:png},role:'first_frame'},{type:'image_url',image_url:{url:images[1]},role:'last_frame'}]);
  assert.equal(videoRequest('first only',null,{firstImage:png},cfg).body.metadata.content.length,1);
  assert.throws(()=>videoRequest('too many',null,{referenceImages:[...images,'https://example.test/10.png']},cfg),/数量超过/);
  assert.throws(()=>videoRequest('mixed',null,{referenceImages:[png],firstImage:images[0]},cfg),/不能.*混用/);
  assert.throws(()=>videoRequest('last only',null,{lastImage:png},cfg),/必须同时选择首帧/);
  for(const value of [null,'',{},'javascript:alert(1)','assetId://kyy-only','data:image/svg+xml;base64,YQ=='])assert.throws(()=>videoRequest('invalid',null,{referenceImages:[value]},cfg));
  assert.throws(()=>videoRequest('invalid list',null,{referenceImages:'https://example.test/a.png'},cfg),/必须是列表/);
});

test('OpenAI status polling recovers from network errors without submitting another paid job', async () => {
  const mock = mockCalls([
    { path:'/videos', method:'POST', value:{id:'retry-id',status:'in_progress'} },
    { path:'/videos/retry-id', error:new TypeError('fetch failed', {cause:{code:'ECONNRESET'}}) },
    { path:'/videos/retry-id', error:new DOMException('timed out','TimeoutError') },
    { path:'/videos/retry-id', value:{status:'completed',video_url:'https://example.com/recovered.mp4'} },
  ]);
  const result = await generateVideo('test',null,{}, {...config,VIDEO_API_TYPE:'openai'},undefined,mock.options);
  assert.equal(result.url,'https://example.com/recovered.mp4');
  assert.equal(mock.calls.filter(call=>call.method==='POST').length,1);
});

test('persistent polling network errors stop after three retries and preserve task ID', async () => {
  const updates=[];
  const mock=mockCalls([
    {path:'/videos',method:'POST',value:{id:'offline-id',status:'in_progress'}},
    ...Array.from({length:4},()=>({path:'/videos/offline-id',error:new TypeError('fetch failed',{cause:{code:'ECONNRESET'}})})),
  ]);
  await assert.rejects(generateVideo('test',null,{}, {...config,VIDEO_API_TYPE:'openai'},update=>updates.push(update),{...mock.options,maxPolls:10}),err=>err.uncertain&&/查询视频状态.*ECONNRESET/.test(err.message));
  assert.equal(mock.calls.length,5);
  assert.equal(updates.at(-1).remoteTaskId,'offline-id');
});

test('submission network errors never retry POST; content errors identify an already generated video', async () => {
  const offline=new TypeError('fetch failed',{cause:{code:'UND_ERR_SOCKET'}});
  const submission=mockCalls([{path:'/videos',method:'POST',error:offline}]);
  await assert.rejects(generateVideo('test',null,{}, {...config,VIDEO_API_TYPE:'openai'},undefined,submission.options),err=>err.uncertain&&/提交视频请求.*UND_ERR_SOCKET/.test(err.message));
  assert.equal(submission.calls.length,1);
  const content=mockCalls([
    {path:'/videos',method:'POST',value:{id:'done-id',status:'completed'}},
    {path:'/videos/done-id/content',error:offline},
  ]);
  await assert.rejects(generateVideo('test',null,{}, {...config,VIDEO_API_TYPE:'openai'},undefined,content.options),err=>err.uncertain&&/下载已生成的视频/.test(err.message));
  assert.equal(content.calls.length,2);
});

test('kyyReactApi uploads an image, waits for ACTIVE, then uses assetId and result_url', async () => {
  const mock = mockCalls([
    { path: '/asset/seedance2/assetUpload', method: 'POST', value: { assetId: 'asset-123', status: 'PROCESSING' }, check: body => {
      assert.equal(body.url, 'https://example.com/input.png'); assert.equal(body.assetType, 'Image'); assert.equal(body.model, 'sd');
    } },
    { path: '/asset/seedance2/assetDetail', method: 'POST', value: { assetId: 'asset-123', status: 'ACTIVE' }, check: body => assert.deepEqual(body, { assetId: 'asset-123' }) },
    { path: '/v2/model-center/tasks', method: 'POST', value: { id: 'kyy-id', status: 'queued' }, check: body => {
      assert.equal(body.model, 'sd_2.0_special');
      assert.deepEqual(body.reference_images, ['assetId://asset-123']);
      assert.equal(body.aspect_ratio, '9:16'); assert.equal(body.resolution, '720p');
      assert.equal(body.first_image, undefined); assert.equal(body.seconds, undefined);
    } },
    { path: '/v2/model-center/tasks/kyy-id', value: { status: 'processing', progress: 30 } },
    { path: '/v2/model-center/tasks/kyy-id', value: { status: 'completed', result_url: 'https://example.com/kyy.mp4' } },
  ]);
  const result = await generateVideo('test', 'https://example.com/input.png', {}, { ...config, VIDEO_API_TYPE: 'kyyReactApi', SEEDANCE_MODEL: 'sd_2.0_special' }, undefined, mock.options);
  assert.equal(result.url, 'https://example.com/kyy.mp4');
  assert.equal(mock.calls.length, 5);
});

test('kyyReactApi rejects Base64 because its documented material endpoint requires a public URL', async () => {
  const mock = mockCalls([]);
  await assert.rejects(generateVideo('test', png, {}, { ...config, VIDEO_API_TYPE: 'kyyReactApi' }, undefined, mock.options), /公网可访问 URL/);
  assert.equal(mock.calls.length, 0);
});

test('kyyReactApi converts image, video and audio URLs to reviewed asset IDs before task creation', async () => {
  const imageUrl='https://media.example.test/ref.png', videoUrl='https://media.example.test/ref.mp4', audioUrl='https://media.example.test/ref.mp3';
  const mock=mockCalls([
    {path:'/asset/seedance2/assetUpload',method:'POST',value:{assetId:'asset-image',status:'PROCESSING'},check:body=>{assert.equal(body.assetType,'Image');assert.equal(body.url,imageUrl);}},
    {path:'/asset/seedance2/assetDetail',method:'POST',value:{assetId:'asset-image',status:'ACTIVE'}},
    {path:'/asset/seedance2/assetUpload',method:'POST',value:{assetId:'asset-video',status:'PROCESSING'},check:body=>{assert.equal(body.assetType,'Video');assert.equal(body.url,videoUrl);}},
    {path:'/asset/seedance2/assetDetail',method:'POST',value:{assetId:'asset-video',status:'ACTIVE'}},
    {path:'/asset/seedance2/assetUpload',method:'POST',value:{assetId:'asset-audio',status:'PROCESSING'},check:body=>{assert.equal(body.assetType,'Audio');assert.equal(body.url,audioUrl);}},
    {path:'/asset/seedance2/assetDetail',method:'POST',value:{assetId:'asset-audio',status:'ACTIVE'}},
    {path:'/v2/model-center/tasks',method:'POST',value:{id:'multimodal-job',status:'completed',video_url:'https://example.com/multimodal.mp4'},check:body=>{
      assert.deepEqual(body.reference_images,['assetId://asset-image']);
      assert.deepEqual(body.reference_videos,['assetId://asset-video']);
      assert.deepEqual(body.reference_audios,['assetId://asset-audio']);
    }},
  ]);
  const result=await generateVideo('multimodal',null,{duration:5,referenceImages:[imageUrl],referenceVideos:[videoUrl],referenceAudios:[audioUrl]},{...config,VIDEO_API_TYPE:'kyyReactApi'},undefined,mock.options);
  assert.equal(result.url,'https://example.com/multimodal.mp4');
  assert.equal(mock.calls.length,7);
});

test('kyyReactApi surfaces material API errors before submitting a video task', async () => {
  const mock = mockCalls([{ path: '/asset/seedance2/assetUpload', method: 'POST', value: { code: 500, msg: '素材服务不可用', data: null } }]);
  await assert.rejects(generateVideo('test', 'https://example.com/input.png', {}, { ...config, VIDEO_API_TYPE: 'kyyReactApi' }, undefined, mock.options), /素材服务不可用/);
  assert.equal(mock.calls.length, 1);
});

test('failed existing kyy asset never submits a paid video job', async () => {
  const mock = mockCalls([{ path: '/asset/seedance2/assetDetail', method: 'POST', value: { assetId: 'asset-old', status: 'FAILED', errorMessage: '素材审核未通过' } }]);
  await assert.rejects(generateVideo('test', 'assetId://asset-old', {}, { ...config, VIDEO_API_TYPE: 'kyyReactApi' }, undefined, mock.options), /审核未通过/);
  assert.equal(mock.calls.length, 1);
});

test('upstream failure stops polling; timeout preserves uncertainty without resubmitting', async () => {
  const failed = mockCalls([
    { path: '/videos', method: 'POST', value: { id: 'failed-id', status: 'queued' } },
    { path: '/videos/failed-id', value: { status: 'failed', error: { message: '生成失败' } } },
  ]);
  await assert.rejects(generateVideo('test', null, {}, { ...config, VIDEO_API_TYPE: 'openai' }, undefined, failed.options), /生成失败/);
  const pending = mockCalls([
    { path: '/videos', method: 'POST', value: { id: 'pending-id', status: 'queued' } },
    { path: '/videos/pending-id', value: { status: 'in_progress' } },
  ]);
  await assert.rejects(generateVideo('test', null, {}, { ...config, VIDEO_API_TYPE: 'openai' }, undefined, { ...pending.options, maxPolls: 1 }), { uncertain: true });
  assert.equal(pending.calls.filter(call => call.method === 'POST').length, 1);
});

test('staged video polling uses 30s (0-2m), 5s (2-8m), 60s (8-30m) and stops at 30m', async () => {
  assert.equal(videoPollDelayMs(0), 30000);
  assert.equal(videoPollDelayMs(119999), 30000);
  assert.equal(videoPollDelayMs(120000), 5000);
  assert.equal(videoPollDelayMs(479999), 5000);
  assert.equal(videoPollDelayMs(480000), 60000);
  assert.equal(VIDEO_POLL_MAX_MS, 30 * 60 * 1000);

  let clock = 0;
  const delays = [];
  let postCount = 0;
  let getCount = 0;
  const fakeFetch = async (url, init) => {
    if ((init.method || 'GET') === 'POST') {
      postCount++;
      return Response.json({ id: 'staged-id', status: 'queued' });
    }
    getCount++;
    return Response.json({ status: 'running' });
  };
  await assert.rejects(
    generateVideo('staged', null, {}, config, undefined, {
      fetch: fakeFetch,
      now: () => clock,
      sleep: async ms => { delays.push(ms); clock += ms; },
    }),
    err => err.uncertain && /30 分钟/.test(err.message)
  );
  assert.equal(postCount, 1);
  assert.equal(clock, VIDEO_POLL_MAX_MS);
  assert.deepEqual(delays.slice(0, 4), [30000, 30000, 30000, 30000]);
  assert.deepEqual(delays.slice(4, 76), Array(72).fill(5000));
  assert.deepEqual(delays.slice(76), Array(22).fill(60000));
  assert.equal(getCount, delays.length);
});

test('checkVideoTaskOnce queries upstream once without submitting a new job', async () => {
  const pendingMock = mockCalls([{ path: '/contents/generations/tasks/vid-1', value: { status: 'running', progress: 65 } }]);
  const pending = await checkVideoTaskOnce('vid-1', config, { fetch: pendingMock.options.fetch });
  assert.equal(pending.state, 'pending');
  assert.equal(pending.progress, 65);
  assert.equal(pendingMock.calls.length, 1);

  const doneMock = mockCalls([{ path: '/contents/generations/tasks/vid-2', value: { status: 'succeeded', content: { video_url: 'https://example.com/done.mp4' } } }]);
  const done = await checkVideoTaskOnce('vid-2', config, { fetch: doneMock.options.fetch });
  assert.equal(done.state, 'completed');
  assert.equal(done.url, 'https://example.com/done.mp4');
  assert.equal(doneMock.calls.length, 1);

  const failMock = mockCalls([{ path: '/contents/generations/tasks/vid-3', value: { status: 'failed', error: { message: '内容审核未通过' } } }]);
  const failed = await checkVideoTaskOnce('vid-3', config, { fetch: failMock.options.fetch });
  assert.equal(failed.state, 'failed');
  assert.match(failed.error, /内容审核未通过/);
  assert.equal(failMock.calls.length, 1);
});

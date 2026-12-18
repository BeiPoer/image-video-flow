import * as generationConfig from '../public/generation-config.js';
import {projectVideos} from '../public/video-confirmation.js';
import {setStableMarkup} from '../public/stable-render.js';
import {renderVideoCards} from './fixtures/render-dom.js';
import {imageRatios} from '../public/image-sizes.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';

test('two material rows support zero/multiple references, preserve drafts during polling and keep video selection independent',async()=>{
  const script=(await readFile(new URL('../public/app.js',import.meta.url),'utf8')).replace(/^import .+;\r?\n/gm,'');
  const nodes=new Map(),calls=[],events={};
  function node(id){if(!nodes.has(id))nodes.set(id,{id,innerHTML:'',textContent:'',value:'',hidden:false,disabled:false,classList:{add(){},remove(){},toggle(){}},showModal(){this.open=true;},close(){this.open=false;},removeAttribute(name){delete this[name];},handlers:{},addEventListener(type,fn){this.handlers[type]=fn;}});return nodes.get(id);}
  const data={projects:[{id:'p1',name:'项目',canvas:{workflow:'confirmed-materials-v1',assetIds:['a1'],positions:{},viewport:{x:0,y:0,zoom:1}}},{id:'p2'}],shots:[{id:'s1',projectId:'p1'},{id:'s2',projectId:'p2'}],assets:[{id:'a1',projectId:'p1',name:'上传图',kind:'image',mime:'image/png',dataUrl:'/api/media/asset-a1'}],results:[{id:'r1',shotId:'s1',taskId:'t1',name:'生成图',kind:'image',dataUrl:'data:image/png;base64,aQ=='},{id:'r2',shotId:'s2',name:'其他项目图片',kind:'image',dataUrl:'data:image/png;base64,aQ=='}],tasks:[],providers:{openai:'configured'},models:{},videoApiType:'volcengine'};
  let seq=0;
  const context=vm.createContext({generationConfig,projectVideos,setStableMarkup,renderVideoCards,imageRatios,document:{body:node('body'),querySelector:selector=>node(selector.slice(1)),querySelectorAll:()=>[]},window:{location:{hash:'#/project/p1'},addEventListener(type,fn){events[type]=fn;}},structuredClone,console,setTimeout(){},clearTimeout(){},bindSettings(){},fetch:async(path,options)=>{
    const body=options?.body?JSON.parse(options.body):null;calls.push({path,body,method:options?.method});let result=data;
    if(path==='/api/assets'){
      result={...body,id:'local-'+body.name,mediaNumber:data.assets.length+1};
      data.assets.unshift(result);
    }
    if(path==='/api/shots'){result={id:'shot-'+(++seq),...body};data.shots.unshift(result);}
    if(path==='/api/tasks'){result={id:'task-'+seq,...body,status:'completed'};data.tasks.unshift(result);}
    if(path.startsWith('/api/projects/')){data.projects.find(p=>p.id===path.split('/').pop()).canvas=structuredClone(body.canvas);result={ok:true};}
    return{ok:true,json:async()=>structuredClone(result)};
  }});
  vm.runInContext(script,context);await vm.runInContext('refresh()',context);
  assert.match(node('uploadedMaterials').innerHTML,/上传图/);assert.doesNotMatch(node('uploadedMaterials').innerHTML,/生成图/);
  assert.match(node('generatedMaterials').innerHTML,/生成图/);assert.doesNotMatch(node('generatedMaterials').innerHTML,/其他项目图片/);
  node('imagePrompt').value='不选图，创建新场景';await vm.runInContext('generateImage()',context);
  assert.equal(node('imagePrompt').value,'不选图，创建新场景','image submission must preserve the prompt');
  assert.deepEqual(calls.find(c=>c.path==='/api/tasks').body.referenceImageIds,[]);
  vm.runInContext("addImageReference('a1');addImageReference('r1');chooseImage('a1');",context);
  node('imagePrompt').value='融合上传图和生成图';node('imageRatios').handlers.change({target:{value:'1536x864'}});
  await vm.runInContext('refresh()',context);
  assert.equal(node('imagePrompt').value,'融合上传图和生成图');
  await vm.runInContext('generateImage()',context);
  const request=calls.filter(c=>c.path==='/api/tasks').at(-1).body;
  assert.deepEqual(request.referenceImageIds,['a1','r1']);assert.equal(request.params.size,'1536x864');assert.equal(request.imageNodeId,undefined);
  assert.equal(vm.runInContext('JSON.stringify(selectedImageIds)',context),'["a1"]');
  node('clearImageSelection').handlers.click();assert.match(node('imageSelectionHint').textContent,/按文字生成/);
  assert.equal(vm.runInContext('JSON.stringify(confirmedIds)',context),'["a1"]');
  vm.runInContext("addImageReference('r1')",context);
  data.results.push({id:'r3',kind:'image',name:'新的结果',shotId:'s1',taskId:'t3',dataUrl:'data:image/png;base64,aQ=='});
  await vm.runInContext('refresh()',context);assert.match(node('generatedMaterials').innerHTML,/新的结果/);assert.equal(vm.runInContext('JSON.stringify(imageReferenceIds)',context),'["r1"]');
  vm.runInContext("removePrepImage('r1')",context);await vm.runInContext('projectSaveQueue',context);await vm.runInContext('refresh()',context);
  assert.doesNotMatch(node('generatedMaterials').innerHTML,/data-image-id="r1"/);assert.equal(vm.runInContext('JSON.stringify(imageReferenceIds)',context),'[]');
  node('restoreMaterialsButton').handlers.click();await vm.runInContext('projectSaveQueue',context);await vm.runInContext('refresh()',context);assert.match(node('generatedMaterials').innerHTML,/data-image-id="r1"/);
  await vm.runInContext("setProject('p2')",context);assert.equal(node('imagePrompt').value,'');assert.doesNotMatch(node('uploadedMaterials').innerHTML,/上传图/);
  await vm.runInContext("setProject('p1')",context);assert.equal(node('imagePrompt').value,'融合上传图和生成图');
  for(let i=0;i<9;i++)data.assets.push({id:'extra-'+i,projectId:'p1',kind:'image',name:'额外图片'+i,dataUrl:'data:image/png;base64,aA=='});
  await vm.runInContext('refresh()',context);
  vm.runInContext("imageReferenceIds=Array.from({length:8},(_,i)=>'extra-'+i);renderPrep()",context);
  vm.runInContext("addImageReference('extra-8')",context);
  assert.equal(vm.runInContext('imageReferenceIds.length',context),8);
  vm.runInContext('imageReferenceIds=[];renderPrep()',context);
  const drop = (id,projectId='p1',onReference=true) => events.drop({target:{closest:selector=>onReference&&selector==='#imageReferenceZone'?{}:null},dataTransfer:{types:['application/x-flow-image'],files:[],getData:()=>JSON.stringify({id,projectId})},preventDefault(){}});
  drop('a1');drop('a1');drop('r1');
  assert.equal(vm.runInContext('JSON.stringify(imageReferenceIds)',context),'["a1","r1"]','repeat drops must not toggle or duplicate references');
  drop('r3','p2');drop('r3','p1',false);drop('missing');
  assert.equal(vm.runInContext('imageReferenceIds.length',context),2);
  assert.match(node('imageReferenceTray').innerHTML,/data-remove-reference="a1"/);
  assert.doesNotMatch(node('uploadedMaterials').innerHTML,/type="checkbox"/);
  const beforePreview=calls.length;
  vm.runInContext("openImagePreview('a1')",context);
  assert.equal(node('imagePreviewDialog').open,true);assert.equal(node('imagePreviewFull').src,data.assets[0].dataUrl);
  assert.equal(calls.length,beforePreview,'preview must not submit any API request');
  node('closeImagePreview').handlers.click();assert.equal(node('imagePreviewDialog').open,false);
  node('imagePreviewDialog').handlers.close();assert.equal(node('imagePreviewFull').src,undefined);
  vm.runInContext("removeImageReference('a1')",context);
  assert.equal(vm.runInContext('JSON.stringify(imageReferenceIds)',context),'["r1"]');
  assert.ok(data.assets.some(item=>item.id==='a1'),'removing a reference must keep original material');
  assert.equal(vm.runInContext('JSON.stringify(confirmedIds)',context),'["a1"]');
  vm.runInContext("selectedImageIds=[];renderVideo()",context);
  const videoDrop=(id,projectId='p1')=>events.drop({target:{closest:selector=>selector==='#videoReferenceZone'?{}:null},dataTransfer:{types:['application/x-flow-image'],files:[],getData:()=>JSON.stringify({id,projectId})},preventDefault(){}});
  const imageRefs=vm.runInContext('JSON.stringify(imageReferenceIds)',context);
  videoDrop('r1');assert.equal(vm.runInContext('selectedImageIds.length',context),0,'unconfirmed materials must not bypass confirmation');
  videoDrop('a1');videoDrop('a1');assert.equal(vm.runInContext('JSON.stringify(selectedImageIds)',context),'["a1"]');
  assert.match(node('videoPicker').innerHTML,/data-preview-image="a1"/);assert.match(node('videoPicker').innerHTML,/data-remove-video-reference="a1"/);assert.doesNotMatch(node('videoPicker').innerHTML,/video-choice|choice-check/);
  vm.runInContext("removeVideoReference('a1')",context);
  assert.equal(vm.runInContext('selectedImageIds.length',context),0);assert.equal(vm.runInContext('JSON.stringify(confirmedIds)',context),'["a1"]');
  assert.equal(vm.runInContext('JSON.stringify(imageReferenceIds)',context),imageRefs);
  vm.runInContext("confirmedIds=['a1','r1'];state.videoApiType='kyyReactApi';",context);await vm.runInContext('saveProjectMaterials()',context);node('videoFrameMode').value='frames';
  videoDrop('r1');videoDrop('a1');videoDrop('a1');
  assert.equal(vm.runInContext('JSON.stringify(selectedImageIds)',context),'["r1","a1"]');
  assert.match(node('videoPicker').innerHTML,/首帧/);assert.match(node('videoPicker').innerHTML,/尾帧/);
  node('videoPrompt').value='首尾帧过渡';node('videoDuration').value='6';node('videoRatio').value='9:16';node('videoResolution').value='720p';
  await vm.runInContext('generateVideo()',context);const videoBody=calls.filter(c=>c.path==='/api/tasks').at(-1).body;
  assert.equal(node('videoPrompt').value,'首尾帧过渡','video submission must preserve the prompt');
  assert.equal(videoBody.videoMedia.firstImageId,'r1');assert.equal(videoBody.videoMedia.lastImageId,'a1');
  node('clearVideoReferences').handlers.click();assert.equal(vm.runInContext('selectedImageIds.length',context),0);
  assert.equal(vm.runInContext('confirmedIds.length',context),2);
  const previews=new Set();
  context.URL={
    createObjectURL(file){const url='blob:'+file.name;previews.add(url);return url;},
    revokeObjectURL(url){previews.delete(url);}
  };
  context.FileReader=class {
    readAsDataURL(file){
      if(file.name==='broken.png')return this.onerror();
      this.result='data:image/png;base64,aQ==';
      this.onload();
    }
  };
  const dropFiles=(zone,...names)=>events.drop({
    target:{closest:selector=>selector==='#'+zone?{}:null},
    dataTransfer:{types:['Files'],files:names.map(name=>({name,type:name.endsWith('.png')?'image/png':'text/plain'}))},
    preventDefault(){}
  });
  data.videoApiType='kyyReactApi';
  await vm.runInContext('refresh()',context);
  await Promise.all([
    dropFiles('videoReferenceZone','ignore.txt','broken.png','first.png'),
    dropFiles('videoReferenceZone','last.png','excess.png')
  ]);
  await dropFiles('videoReferenceZone','full.png');
  assert.deepEqual(calls.filter(c=>c.path==='/api/assets').map(c=>c.body.name),['first.png','last.png']);
  assert.deepEqual(data.projects[0].canvas.assetIds,['a1','r1','local-first.png','local-last.png']);
  assert.match(node('videoPicker').innerHTML,/图11 · 首帧.*图12 · 尾帧/);
  assert.equal(vm.runInContext('JSON.stringify(imageReferenceIds)',context),imageRefs);
  await vm.runInContext('generateVideo()',context);
  const localVideo=calls.filter(c=>c.path==='/api/tasks').at(-1).body;
  assert.deepEqual(localVideo.videoMedia,{firstImageId:'local-first.png',lastImageId:'local-last.png'});
  assert.equal(localVideo.fixedMentions,true);
  node('clearVideoReferences').handlers.click();
  node('videoFrameMode').value='reference';
  assert.equal(previews.size,0,'failed and excess uploads must release previews');
  const originalFetch=context.fetch;
  const first=Promise.withResolvers(),second=Promise.withResolvers();
  context.fetch=async (path,options)=>{
    if(path==='/api/assets')await (JSON.parse(options.body).name==='one.png'?first:second).promise;
    return originalFetch(path,options);
  };
  const uploading=dropFiles('videoReferenceZone','one.png','two.png');
  assert.match(node('videoPicker').innerHTML,/blob:one.png.*blob:two.png/);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(node('videoPicker').innerHTML,/上传中.*等待上传/);
  assert.equal(node('generateVideoButton').disabled,true);
  first.resolve();
  await new Promise(resolve=>setImmediate(resolve));
  await vm.runInContext('refresh()',context);
  assert.match(node('videoPicker').innerHTML,/data-preview-image="local-one.png".*blob:two.png.*上传中/);
  assert.deepEqual([...previews],['blob:two.png']);
  second.resolve();
  await uploading;
  assert.equal(previews.size,0);
  assert.doesNotMatch(node('videoPicker').innerHTML,/上传中|等待上传|blob:/);
  context.fetch=originalFetch;
  const pendingEdit=dropFiles('imageReferenceZone','edit.png');
  for(const id of ['uploadedMaterials','imageReferenceTray'])assert.match(node(id).innerHTML,/blob:edit.png.*上传中/);
  assert.doesNotMatch(node('videoPicker').innerHTML,/edit.png/);
  await pendingEdit;
  assert.equal(calls.filter(c=>c.path==='/api/assets'&&c.body.name==='edit.png').length,1);
  assert.equal(previews.size,0);
  await vm.runInContext('generateVideo()',context);
  assert.deepEqual(calls.filter(c=>c.path==='/api/tasks').at(-1).body.videoMedia.referenceImageIds,['local-one.png','local-two.png']);
  assert.match(node('imageReferenceTray').innerHTML,/local-edit.png/);
  assert.doesNotMatch(node('confirmedGrid').innerHTML,/local-edit.png/);
  const gate=Promise.withResolvers();
  context.fetch=async (path,options)=>{
    if(path==='/api/assets')await gate.promise;
    return originalFetch(path,options);
  };
  const batch=dropFiles('uploadedMaterials','material.png','next.png');
  events.paste({clipboardData:{files:[{name:'clipboard.png',type:'image/png'}]},preventDefault(){}});
  node('assetInput').handlers.change({target:{files:[{name:'pick.png',type:'image/png'}]}});
  await vm.runInContext('refresh()',context);
  assert.match(node('uploadedMaterials').innerHTML,/blob:material.png.*上传中.*blob:next.png.*等待上传.*blob:clipboard.png.*blob:pick.png/);
  assert.match(node('uploadedCount').textContent,/4 张导入中/);
  assert.doesNotMatch(node('imageReferenceTray').innerHTML+node('videoPicker').innerHTML,/blob:/);
  gate.resolve();
  await batch;
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(previews.size,0);
  assert.doesNotMatch(node('uploadedMaterials').innerHTML,/blob:|等待上传|上传中/);
  assert.match(node('uploadedMaterials').innerHTML,/data-image-id="local-next.png"/);
  context.fetch=originalFetch;
  vm.runInContext('var imported=[];uploadFiles=async files=>imported.push(files.map(file=>file.name));',context);
  let prevented=false;events.paste({clipboardData:{files:[]},preventDefault(){prevented=true;}});assert.equal(prevented,false);
  events.paste({clipboardData:{files:[{name:'paste.png',type:'image/png'}]},preventDefault(){prevented=true;}});assert.equal(prevented,true);assert.equal(vm.runInContext('imported[0][0]',context),'paste.png');
  events.drop({target:{closest:()=>null},dataTransfer:{files:[{name:'drop.png',type:'image/png'}]},preventDefault(){}});assert.equal(vm.runInContext('imported[1][0]',context),'drop.png');
});

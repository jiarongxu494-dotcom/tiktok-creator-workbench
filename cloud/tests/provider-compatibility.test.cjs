'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const transport=require('../.test-build/lib/public-https.js');
const {callCreatorModel,judgeCreator}=require('../.test-build/lib/creator-ai.js');
const config=(overrides={})=>({baseUrl:'https://provider.example/v1',model:'vision-model',protocol:'responses',apiKey:'recipient-test-key',...overrides});
const reply=(value,responses=true)=>({status:200,contentType:'application/json',body:Buffer.from(JSON.stringify(responses?
  {status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]}:
  {choices:[{message:{content:JSON.stringify(value)},finish_reason:'stop'}]}))});
const rejection=(param,message,status=400,code='unsupported_parameter')=>({status,contentType:'application/json',body:Buffer.from(JSON.stringify({error:{param,message,code}}))});
async function withTransport(fake,run){const original=transport.publicHttps;transport.publicHttps=fake;try{return await run();}finally{transport.publicHttps=original;}}
const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6XcAAAAASUVORK5CYII=';
const judgment=product=>({decision:'待核实',reason:'公开样本有限',gender:'无法判断',contentDirection:'维修工具',automotiveRelevance:'有工具内容',realCarEvidence:'无法确认',language:'英语',region:'无法判断',confidence:'低：公开样本有限',tags:['工具'],productJudgments:[{product,decision:'待核实',reason:'待人工核实',tags:[]}]});
const judgeInput=(api,product)=>({config:api,target:{store:'QA',product,requirements:'维修内容',productProfiles:[{product,context:'维修内容'}]},evidence:{status:'ok',handle:'publicsample',url:'https://www.tiktok.com/@publicsample',bio:'Public sample',followers:null,posts:[{id:'1234567890123456789',url:'https://www.tiktok.com/@publicsample/video/1234567890123456789',caption:'Tool review',views:null}],limitations:['QA sample'],images:[{label:'公开封面',dataUrl:image}]}});

test('two recipients concurrently use their own provider, key, model, protocol and image judgments',async()=>{
  const a=config({baseUrl:'https://a.example/openai/responses',model:'codex-vision-a',apiKey:'qa-key-a'});
  const b=config({baseUrl:'https://b.example/v1/chat/completions',model:'vision-b',apiKey:'qa-key-b',protocol:'chat'});
  const seen=[];
  await withTransport(async(url,options)=>{
    const body=JSON.parse(options.body);seen.push({url,key:options.headers.Authorization,body});
    const responses=url.endsWith('/responses'),content=responses?body.input[0].content:body.messages[1].content;
    assert.equal(content[1].type,responses?'input_image':'image_url');
    assert.equal(responses?content[1].image_url:content[1].image_url.url,image);
    assert.equal(body.model,responses?a.model:b.model);
    assert.equal(options.headers.Authorization,'Bearer '+(responses?a.apiKey:b.apiKey));
    return reply(judgment(responses?'Product A':'Product B'),responses);
  },async()=>{
    const [ra,rb]=await Promise.all([judgeCreator(judgeInput(a,'Product A')),judgeCreator(judgeInput(b,'Product B'))]);
    assert.equal(ra.productJudgments[0].product,'Product A');assert.equal(rb.productJudgments[0].product,'Product B');
    assert.equal(seen.length,2);assert.equal(seen[0].url,'https://a.example/openai/responses');assert.equal(seen[1].url,'https://b.example/v1/chat/completions');
    assert.ok(!JSON.stringify([ra,rb]).includes('qa-key-'));
  });
});
test('Responses model rejecting json_object is retried without that optional parameter',async()=>{
  const bodies=[];
  await withTransport(async(url,options)=>{const body=JSON.parse(options.body);bodies.push(body);return bodies.length===1?
    rejection('text.format.type',"Invalid value: 'json_object'. This model does not support json_object."):reply({connected:true});
  },async()=>assert.deepEqual(await callCreatorModel(config(),{},[],true),{connected:true}));
  assert.equal(bodies.length,2);assert.equal(bodies[0].text.format.type,'json_object');assert.equal(bodies[1].text,undefined);
  assert.equal(bodies[1].store,false);assert.equal(bodies[1].max_output_tokens,4500);assert.match(bodies[1].input[0].content[0].text,/JSON/);
});
test('Codex-compatible rejection of output cap and mandatory streaming adapts only those parameters',async()=>{
  const bodies=[];
  await withTransport(async(url,options)=>{
    const body=JSON.parse(options.body);bodies.push(body);
    if(bodies.length===1)return rejection('max_output_tokens','Unsupported parameter: max_output_tokens');
    if(bodies.length===2)return rejection('stream','Stream must be set to true.');
    return {...reply({}),contentType:'text/event-stream',body:Buffer.from('event: response.completed\ndata: '+JSON.stringify({type:'response.completed',response:{status:'completed',output_text:'{"connected":true}'}})+'\n\n')};
  },async()=>assert.deepEqual(await callCreatorModel(config(),{},[],true),{connected:true}));
  assert.equal(bodies.length,3);assert.equal(bodies[1].max_output_tokens,undefined);assert.equal(bodies[2].stream,true);
  assert.equal(bodies[2].store,false);assert.equal(bodies[2].model,'vision-model');
});
test('Chat compatible API can require max_tokens and reject response_format with HTTP 422',async()=>{
  const bodies=[];
  await withTransport(async(url,options)=>{const body=JSON.parse(options.body);bodies.push(body);
    if(bodies.length===1)return rejection('max_completion_tokens','Unknown parameter: max_completion_tokens. Use max_tokens.',422);
    if(bodies.length===2)return rejection('response_format','response_format is not supported by this model.',422);
    return reply({connected:true},false);
  },async()=>assert.deepEqual(await callCreatorModel(config({protocol:'chat'}),{},[],true),{connected:true}));
  assert.equal(bodies.length,3);assert.equal(bodies[1].max_tokens,4500);assert.equal(bodies[1].max_completion_tokens,undefined);
  assert.equal(bodies[2].response_format,undefined);assert.equal(bodies[2].max_tokens,4500);
});
test('auth, model denial, quota, network and successful-but-malformed responses never cause a second paid request',async()=>{
  for(const status of [401,403,429,500]){
    let calls=0;await withTransport(async()=>{calls++;return rejection('text.format','Unsupported parameter; recipient-test-key',status);},async()=>{
      await assert.rejects(callCreatorModel(config(),{},[],true),error=>!error.message.includes('recipient-test-key')&&error.message.includes(String(status)));
    });assert.equal(calls,1);
  }
  for(const result of [rejection('text.format','Model is blocked; unsupported model'),rejection('', 'Invalid request'),reply({}).body]){
    let calls=0;await withTransport(async()=>{calls++;return Buffer.isBuffer(result)?{status:200,body:Buffer.from('<html>Unavailable</html>')}:result;},async()=>{
      await assert.rejects(callCreatorModel(config(),{},[],true));
    });assert.equal(calls,1);
  }
  let calls=0;await withTransport(async()=>{calls++;throw Error('Timeout recipient-test-key');},async()=>{
    await assert.rejects(callCreatorModel(config(),{},[],true),error=>!error.message.includes('recipient-test-key'));
  });assert.equal(calls,1);
});
test('provider errors redact long keys before shortening the displayed message',async()=>{
  const api=config({apiKey:'sensitive-key-prefix-'+'x'.repeat(400)});
  await withTransport(async()=>rejection('',api.apiKey+' has no permission',401),async()=>{
    await assert.rejects(callCreatorModel(api,{},[],true),error=>!error.message.includes('sensitive-key-prefix')&&error.message.includes('[已隐藏]'));
  });
});

function recipient(meta=new Map(),session=new Map()){
  const html=fs.readFileSync(path.join(__dirname,'../public/index.html'),'utf8'),marker=html.indexOf('root.CreatorWebAI=function(D){');
  assert.ok(marker>0);const source=html.slice(html.lastIndexOf('(function(root)',marker),html.indexOf('})(globalThis);',marker)+16);
  const calls=[],root={URL,AbortController,AbortSignal,SyntaxError,setTimeout,CreatorCore:{},location:{origin:'https://shared.example'},document:{cookie:''},navigator:{},
    sessionStorage:{getItem:key=>session.get(key)||null,setItem:(key,value)=>session.set(key,value),removeItem:key=>session.delete(key)},
    fetch:async(url,options)=>{calls.push({url,...JSON.parse(options.body)});return{ok:true,json:async()=>({ok:true,result:{connected:true}})}}};
  const store={get:async(s,id)=>structuredClone(meta.get(s+':'+id)),put:async(s,value)=>meta.set(s+':'+value.id,structuredClone(value))};
  vm.runInNewContext(source,root);return{ai:root.CreatorWebAI(store),meta,session,calls};
}
test('fresh recipient browsers need no local service and never share API settings or keys',async()=>{
  const a=recipient(),b=recipient();assert.equal((await a.ai.call('status')).config.hasKey,false);
  await a.ai.call('config',config({apiKey:'isolated-key-a'}));
  await b.ai.call('config',config({baseUrl:'https://b.example/v2',apiKey:'isolated-key-b',model:'b-model',protocol:'chat'}));
  await Promise.all([a.ai.call('test'),b.ai.call('test')]);
  assert.equal(a.calls[0].url,'https://shared.example/api/creator/test');assert.equal(b.calls[0].url,a.calls[0].url);
  assert.equal(a.calls[0].config.apiKey,'isolated-key-a');assert.equal(b.calls[0].config.apiKey,'isolated-key-b');
  assert.equal(b.calls[0].config.model,'b-model');assert.equal((await recipient().ai.call('status')).config.configured,false);
  for(const user of [a,b])assert.ok(!JSON.stringify([...user.meta]).includes('isolated-key-'));
});
test('pasted full endpoint selects protocol; credentials bind to full API base including same-host paths',async()=>{
  const user=recipient();const saved=await user.ai.call('config',config({baseUrl:'https://shared-provider.example/account-a/chat/completions'}));
  assert.equal(saved.protocol,'chat');assert.equal(saved.baseUrl,'https://shared-provider.example/account-a');
  await assert.rejects(user.ai.call('config',config({baseUrl:'https://shared-provider.example/account-b',apiKey:''})),/Key/);
  assert.equal((await user.ai.call('status')).config.baseUrl,saved.baseUrl);
  assert.equal((await recipient(user.meta,user.session).ai.call('status')).config.hasKey,true);
  const altered=new Map(user.meta);altered.set('meta:web-ai-config',{...altered.get('meta:web-ai-config'),baseUrl:'https://shared-provider.example/account-b'});
  assert.equal((await recipient(altered,user.session).ai.call('status')).config.hasKey,false);
});

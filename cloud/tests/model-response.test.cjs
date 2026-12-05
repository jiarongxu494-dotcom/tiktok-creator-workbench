'use strict';
const assert=require('node:assert/strict'),test=require('node:test');
const {parseCreatorModelReply:parse}=require('../.test-build/lib/creator-model-response.js');
const value={connected:true};
const complete={status:'completed',output:[{type:'message',content:[{type:'output_text',text:JSON.stringify(value)}]}]};
test('Responses JSON and the company gateway complete-message SSE both return the actual JSON',()=>{
  assert.deepEqual(parse(JSON.stringify(complete),true),value);
  assert.deepEqual(parse('\uFEFFevent:message\r\ndata:'+JSON.stringify(complete)+'\r\n\r\ndata:[DONE]\r\n\r\n',true),value);
  assert.deepEqual(parse(JSON.stringify({output:complete.output}),true),value);
  assert.deepEqual(parse('event:response.completed\ndata:'+JSON.stringify({response:{output:complete.output}})+'\n\n',true),value);
});
test('Chat Completions SSE assembles deltas but requires a stop before using them',()=>{
  const chunk=(delta,finish_reason=null)=>'data:'+JSON.stringify({choices:[{delta:{content:delta},finish_reason}]})+'\n\n';
  assert.deepEqual(parse(chunk('{"connected":')+chunk('true}')+chunk('','stop')+'data:[DONE]\n\n',false),value);
  assert.throws(()=>parse(chunk('{"connected":true}'),false),/缺少完成标记/);
  assert.throws(()=>parse(chunk('{"connected":true}','length'),false),/提前结束/);
});
test('Responses partial deltas, incomplete final output and provider errors never become judgments',()=>{
  assert.throws(()=>parse('data:'+JSON.stringify({type:'response.output_text.delta',delta:'{"connected":true}'})+'\n\n',true),/缺少完成标记/);
  assert.throws(()=>parse(JSON.stringify({...complete,status:'incomplete',incomplete_details:{reason:'max_output_tokens'}}),true),/输出上限/);
  assert.throws(()=>parse('event:error\ndata:'+JSON.stringify({error:{message:{error:{message:'Model is blocked'}}}})+'\n\n',true),/Model is blocked/);
  assert.throws(()=>parse(JSON.stringify({code:9999,msg:'Upstream unavailable',data:null}),true),/Upstream unavailable/);
  assert.throws(()=>parse('<html>Service unavailable</html>',true),/服务商可能返回了网页/);
});
test('Cloud requests retain the working local JSON format and output allowance for both connection and full judgment',async()=>{
  const transport=require('../.test-build/lib/public-https.js');
  const original=transport.publicHttps;const bodies=[];
  transport.publicHttps=async(url,options)=>{bodies.push(JSON.parse(options.body));return {status:200,contentType:'text/event-stream',body:Buffer.from('event:message\ndata:'+JSON.stringify(complete)+'\n\n')}};
  try{
    const {callCreatorModel}=require('../.test-build/lib/creator-ai.js');
    const config={baseUrl:'https://example.com/v1',model:'test',protocol:'responses',apiKey:'qa-only'};
    assert.deepEqual(await callCreatorModel(config,{},[],true),value);
    assert.deepEqual(await callCreatorModel(config,{publicSample:'car'},[{dataUrl:'data:image/jpeg;base64,AA=='}]),value);
    for(const body of bodies){assert.equal(body.max_output_tokens,4500);assert.equal(body.text.format.type,'json_object');assert.equal(body.store,false);}
    assert.equal(bodies[1].input[0].content[1].type,'input_image');
  }finally{transport.publicHttps=original;}
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {samplePublicVideos,parsePublicProfileVideos}=require('../.test-build/lib/creator-sample.js');
const transport=require('../.test-build/lib/public-https.js');
const {judgeCreator}=require('../.test-build/lib/creator-ai.js');
const {judgeRequestSchema}=require('../.test-build/lib/api-interface.js');
const post=i=>({id:String(7000000000000000000n+BigInt(i)),url:'',kind:'video',caption:'Car repair',views:i,pinned:null,createdAt:null,thumbnail:'',preview:'',coverStatus:''});
test('cloud sample keeps 30 videos, excludes known pinned, retains zero and distinguishes short/incomplete samples',()=>{
 const posts=Array.from({length:40},(_,i)=>post(i)),sample=samplePublicVideos([{...post(99),pinned:true},...posts,...posts]);
 assert.equal(sample.count,30);assert.equal(sample.mean,15);assert.equal(sample.complete,true);
 assert.equal(samplePublicVideos(posts.slice(0,19)).complete,false);assert.equal(samplePublicVideos([post(0)]).mean,0);
 assert.equal(samplePublicVideos([post(0),{...post(1),views:null}]).mean,null);
});
test('public profile hydration supplies 30 actual same-author videos without mixing recommendations or private posts',()=>{
 const items=Array.from({length:35},(_,i)=>({id:post(i).id,author:{uniqueId:'creator'},stats:{playCount:i},desc:'Car repair',createTime:i+1,video:{cover:'https://p.tiktokcdn.com/image.jpg'}}));
 const data={__DEFAULT_SCOPE__:{'webapp.user-detail':{userInfo:{user:{uniqueId:'creator',id:'uid'}}},'webapp.user-post':{itemList:[{...items[0],author:{uniqueId:'other'}},{...items[1],privateItem:true},...items]}}};
 const html='<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">'+JSON.stringify(data)+'</script>';
 const posts=parsePublicProfileVideos(html,'creator');assert.equal(posts.length,30);assert.equal(posts[0].views,34);
 assert.deepEqual(parsePublicProfileVideos(html,'other'),[]);assert.deepEqual(parsePublicProfileVideos('<html>Login required</html>','creator'),[]);
});
test('the actual model request includes every common requirement, all 30 plays, computed mean and separate imported average',async()=>{
 const old=transport.publicHttps;let sent;
 const target={store:'QA',product:'Tool',requirements:'Car DIY',globalContext:'不要品牌矩阵号\n内容偏好：维修实拍\n平均播放量最低要求：2000',productProfiles:[{product:'Tool',context:'Car DIY'}]};
 const posts=Array.from({length:30},(_,i)=>{const p=post(i);return {...p,url:'https://www.tiktok.com/@creator/video/'+p.id};});
 const request={config:{baseUrl:'https://example.com/v1',apiKey:'qa-key',model:'test',protocol:'responses'},target,imported:{views:12345},evidence:{status:'ok',handle:'creator',url:'https://www.tiktok.com/@creator',bio:'Cars',followers:1000,posts,limitations:[],images:[]}};
 const parsed=judgeRequestSchema.parse(request);assert.equal(parsed.evidence.posts.length,30);assert.throws(()=>judgeRequestSchema.parse({...request,evidence:{...request.evidence,posts:[...posts,posts[0]]}}));
 transport.publicHttps=async(url,options)=>{sent=JSON.parse(options.body);const result={decision:'待核实',reason:'均播低于要求',gender:'无法判断',contentDirection:'汽车维修实拍内容',automotiveRelevance:'汽车',realCarEvidence:'待核实',language:'英语',region:'未知',confidence:'低',tags:[],productJudgments:[{product:'Tool',decision:'待核实',reason:'待核实',tags:[]}]};return {status:200,contentType:'application/json',body:Buffer.from(JSON.stringify({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify(result)}]}]}))};};
 try{await judgeCreator(parsed);const input=JSON.parse(sent.input[0].content[0].text.split('\n').slice(1).join('\n'));assert.equal(input.target.globalContext,target.globalContext);assert.equal(input.profile.posts.length,30);assert.equal(input.viewMetrics.mean,15);assert.equal(input.viewMetrics.complete,true);assert.equal(input.imported.views,12345);assert.match(sent.instructions,/不足20条/);}finally{transport.publicHttps=old;}
});

'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'../../index.html'),'utf8');
const canonical='https://tiktok-creator-workbench-web.vercel.app/';
function run(search=''){
 const script=html.match(/<script id="entry-redirect">([\s\S]*?)<\/script>/u)?.[1];
 assert.ok(script,'Published GitHub page must contain the independent no-launch entry');
 const destinations=[],heading={textContent:''};
 const document={title:'',getElementById:id=>{assert.equal(id,'entry-heading');return heading;}};
 const context=vm.createContext({URLSearchParams,document,location:{search,replace:url=>destinations.push(url)}});
 vm.runInContext(script,context,{timeout:1000});
 return {destinations,heading,document};
}
test('GitHub entry reaches the canonical browser application without local APIs',()=>{
 assert.deepEqual(run().destinations,[canonical]);
 assert.doesNotMatch(html,/<iframe|\bfetch\s*\(|XMLHttpRequest|CreatorStore|\/api\/status/iu);
 assert.match(html,/<meta name="referrer" content="no-referrer">/u);
});
test('incoming query values and fragments never become redirect targets or forwarded tokens',()=>{
 for(const search of ['?next=https://untrusted.example/','?token=private&code=private','?migration=0&url=http://127.0.0.1:8786','?from=legacy#secret'])assert.deepEqual(run(search).destinations,[canonical]);
});
test('explicit migration guide stays open and retains a manual hosted entry',()=>{
 const result=run('?migration=1');assert.deepEqual(result.destinations,[]);assert.equal(result.heading.textContent,'迁移原有名单与 AI 判断');
 assert.match(html,/<a[^>]+href="https:\/\/tiktok-creator-workbench-web\.vercel\.app\/"[^>]*>进入免启动工作台<\/a>/u);
 assert.match(html,/导出业务备份/u);assert.match(html,/导入业务备份/u);assert.match(html,/不会自动搬走或覆盖/u);assert.match(html,/原有 AI 判断/u);
});

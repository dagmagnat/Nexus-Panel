'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.join(__dirname,'../views/nodes.ejs'),'utf8');
function extract(name){const start=source.indexOf('function '+name+'(');assert.ok(start>=0,name);return source.slice(start,source.indexOf('\n}',start)+2);}
function fixture(){
 const make=(id,tag,type='remnawave',enabled='enabled')=>{
  const classes=new Set(),styles=new Map();
  return{hidden:false,dataset:{nodeId:id,nodeTag:tag,physicalNode:type==='auto_select'?'0':'1',nodeType:type,nodeEnabled:enabled,nodeActivity:enabled==='enabled'?'online':'disabled',nodeSearch:('node '+id).toLowerCase()},
   classList:{contains:c=>classes.has(c),remove:c=>classes.delete(c),toggle(c,on){if(on)classes.add(c);else classes.delete(c);}},
   style:{setProperty:(k,v)=>styles.set(k,v),removeProperty:k=>styles.delete(k),getPropertyValue:k=>styles.get(k)||''}};
 };
 const rows=[make('auto-1','none','auto_select'),make('1','8'),make('2','8'),make('3','8','remnawave','disabled'),make('4','none')];
 const inputs={nodeSearchInput:{value:''},nodeTypeFilter:{value:'all'},nodeStateFilter:{value:'all'}};
 const body={classList:{toggle(){}}};let selected='';
 const ctx={document:{querySelectorAll:s=>s==='#nodesOrderBody .node-list-row'?rows:[],getElementById:id=>inputs[id]||(id==='nodesOrderBody'?body:null)},
  applyNodeSort(){},getNodePageSize:()=>20,refreshMobileOrderControls(){},ensureSelectedNodeOnVisiblePage(){},selectNodeDetails:id=>{selected=id;}};
 vm.createContext(ctx);vm.runInContext("let nodeTagFilter='all',nodeCurrentPage=1;"+['getNodeRows','getFilteredNodeRows','renderNodePagination','updateVisibleNodesCount','applyNodeFilters'].map(extract).join('\n'),ctx);
 const filter=tag=>{vm.runInContext('nodeTagFilter='+JSON.stringify(tag),ctx);ctx.applyNodeFilters();};
 return{ctx,rows,inputs,filter,visible:()=>rows.filter(r=>!r.hidden&&r.style.getPropertyValue('display')!=='none').map(r=>r.dataset.nodeId),selected:()=>selected};
}
test('tag filtering hides unrelated physical nodes and auto profiles regardless of theme, then resets cleanly',()=>{
 const h=fixture();h.filter('8');assert.deepEqual(h.visible(),['1','2','3']);assert.equal(h.selected(),'1');
 for(const r of [h.rows[0],h.rows[4]]){assert.equal(r.hidden,true);assert.equal(r.style.getPropertyValue('display'),'none');}
 h.filter('none');assert.deepEqual(h.visible(),['4']);
 h.filter('all');assert.deepEqual(h.visible(),['auto-1','1','2','3','4']);
});
test('tag, search, type and status combine and an empty result stays empty',()=>{
 const h=fixture();h.inputs.nodeStateFilter.value='enabled';h.filter('8');assert.deepEqual(h.visible(),['1','2']);
 h.inputs.nodeSearchInput.value='node 2';h.filter('8');assert.deepEqual(h.visible(),['2']);
 h.inputs.nodeTypeFilter.value='3xui';h.filter('8');assert.deepEqual(h.visible(),[]);
 h.inputs.nodeTypeFilter.value='all';h.inputs.nodeSearchInput.value='';h.inputs.nodeStateFilter.value='all';h.filter('all');assert.equal(h.visible().length,5);
});
test('pagination cannot reveal filtered rows or keep previous-page rows visible',()=>{
 const h=fixture();h.ctx.getNodePageSize=()=>2;h.filter('8');assert.deepEqual(h.visible(),['1','2']);
 vm.runInContext('nodeCurrentPage=2',h.ctx);h.ctx.renderNodePagination();assert.deepEqual(h.visible(),['3']);
 h.filter('none');assert.deepEqual(h.visible(),['4']);
});

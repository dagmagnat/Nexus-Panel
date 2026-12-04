'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),Database=require('better-sqlite3');
const {createNodeTags,attachNodeTagRoutes}=require('../lib_node_tags');
const {permissionFor}=require('../lib_access');
function fixture(){const db=new Database(':memory:');db.pragma('foreign_keys=ON');db.exec('CREATE TABLE nodes(id INTEGER PRIMARY KEY,name TEXT,enabled INTEGER,hide_standalone_json INTEGER); INSERT INTO nodes VALUES(1,\'A\',1,0),(2,\'B\',0,1),(3,\'C\',1,0)');return {db,tags:createNodeTags(db)};}
test('tags migrate idempotently; assigning, renaming and deleting preserves node controls',()=>{
 const {db,tags}=fixture();createNodeTags(db);const before=db.prepare('SELECT id,name,enabled,hide_standalone_json FROM nodes').all();
 const id=tags.create({name:' LTE ',color:'#AA22CC'});assert.equal(tags.assign(['1','2','2'],String(id)),2);assert.equal(tags.list()[0].node_count,2);assert.equal(tags.list()[0].color,'#aa22cc');
 tags.edit(id,{name:'Резерв',color:'#112233'});assert.equal(tags.list()[0].name,'Резерв');assert.equal(db.prepare('SELECT node_tag_id FROM nodes WHERE id=2').get().node_tag_id,id);
 tags.remove(id);assert.equal(tags.list().length,0);assert.equal(db.prepare('SELECT COUNT(*) n FROM nodes WHERE node_tag_id IS NOT NULL').get().n,0);assert.deepEqual(db.prepare('SELECT id,name,enabled,hide_standalone_json FROM nodes').all(),before);db.close();
});
test('invalid input and missing nodes cause no partial assignments',()=>{
 const {db,tags}=fixture(),id=tags.create({name:'Main'});
 assert.throws(()=>tags.create({name:'main'}),/UNIQUE/);assert.throws(()=>tags.create({name:' '}));assert.throws(()=>tags.create({name:'x',color:'red;display:none'}));
 for(const ids of [[],['1','999'],['1','auto-2'],['1','2.5']])assert.throws(()=>tags.assign(ids,id));
 assert.equal(db.prepare('SELECT COUNT(*) n FROM nodes WHERE node_tag_id IS NOT NULL').get().n,0);assert.throws(()=>tags.assign([1],999));assert.throws(()=>tags.assign([1],['1','2']));
 tags.assign([1],id);tags.assign([1],'');assert.equal(db.prepare('SELECT node_tag_id FROM nodes WHERE id=1').get().node_tag_id,null);db.close();
});
test('all tag mutation routes require authentication and node management permission',()=>{
 const {db,tags}=fixture(),routes=[],auth=()=>{};attachNodeTagRoutes({app:{post:(path,guard,handler)=>routes.push({path,guard,handler})},requireAuth:auth,tags});
 assert.equal(routes.length,4);for(const r of routes){assert.equal(r.guard,auth);assert.equal(permissionFor('POST',r.path.replace(':id','1')),'nodes.manage');}
 assert.notEqual(permissionFor('POST','/node-tags/1/unknown'),'nodes.manage');db.close();
});

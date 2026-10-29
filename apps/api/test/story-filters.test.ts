import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterStoryResult } from '../src/story-filters.js';
const body={accepted:true,data:{stories:[
 {text:'AI tools',fields:{url:'https://github.com/a/b'}},
 {text:'AI research',fields:{url:'https://blog.github.com/research'}},
 {text:'Fake AI',fields:{url:'https://notgithub.com/'}},
 {text:'Ask HN',fields:{url:'item?id=123'}}]},checks:[{passed:true}]};
test('combines case-insensitive title and domain, preserves ordering, limits without mutating evidence',()=>{
 const before=JSON.stringify(body);const r=filterStoryResult(body,{q:'aI',domain:'GITHUB.COM',limit:'1'});
 assert.equal(r.status,200);assert.deepEqual((r.body as typeof body).data.stories,[body.data.stories[0]]);assert.equal(JSON.stringify(body),before);
});
test('zero matches succeeds and relative links use the HN origin',()=>{
 assert.deepEqual((filterStoryResult(body,{q:'nonexistent'}).body as typeof body).data.stories,[]);
 assert.deepEqual((filterStoryResult(body,{domain:'news.ycombinator.com'}).body as typeof body).data.stories,[body.data.stories[3]]);
});
test('invalid filters and non-story results fail clearly',()=>{
 for(const query of [{limit:'0'},{limit:'1.5'},{limit:'101'},{q:['a','b']},{domain:'https://github.com'},{unknown:'x'}])assert.equal(filterStoryResult(body,query).status,400);
 assert.equal(filterStoryResult({data:{}},{q:'AI'}).status,400);
 assert.equal(filterStoryResult(body,{}).body,body);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {advance,chapters} from '../src/journey.js';
test('first login blocks automatic continuation until human completes it',()=>{assert.equal(advance(4,false),4);assert.equal(advance(4,true),5)});
test('journey ends at the agent result without overflowing',()=>{assert.equal(chapters.at(-1).label,'Use');assert.equal(advance(chapters.length-1,true),chapters.length-1)});

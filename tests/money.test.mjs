import{test}from'node:test';import assert from'node:assert/strict';import{minor,convert,validateAllocations,date,balanced}from'../lib/money.mjs';
test('decimal money stays exact',()=>{assert.equal(minor('0.29'),29);assert.equal(minor('100.01'),10001);assert.throws(()=>minor('1.234'));assert.throws(()=>minor('NaN'));});
test('historical conversion rounds once and preserves signs',()=>{assert.equal(convert(10001,'83.123456'),831318);assert.equal(convert(-1,'1.5'),-2);assert.throws(()=>convert(100,'0'));});
test('allocation reconciles and rejects unknown clients',()=>{assert.equal(validateAllocations([{client_id:'a',amount:'6200'},{client_id:'b',amount:'3800'},{amount:'2000'}],1200000,['a','b']).length,3);assert.throws(()=>validateAllocations([{amount:'1'}],200,[]));assert.throws(()=>validateAllocations([{client_id:'x',amount:'1'}],100,[]));});
test('real calendar dates only',()=>{assert.equal(date('2026-07-24'),'2026-07-24');assert.throws(()=>date('2026-02-30'));});
test('unbalanced journals cannot post',()=>{assert.throws(()=>balanced([{amount:100},{amount:-99}]));assert.equal(balanced([{amount:100},{amount:-100}]).length,2);});

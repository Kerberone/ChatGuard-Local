const test=require('node:test')
const assert=require('node:assert/strict')
const lib=require('../extension/lib.js')
const raw={mapping:{
  a:{message:{id:'m-a',author:{role:'assistant'},content:{content_type:'text',parts:['[File](sandbox:/mnt/data/demo%20file.html) [Again](sandbox:/mnt/data/demo%20file.html)']}}},
  b:{message:{id:'m-b',author:{role:'assistant'},content:{content_type:'text',parts:['[New](sandbox:/mnt/data/demo%20file.html)']}}},
  c:{message:{id:'m-c',author:{role:'assistant'},content:{content_type:'code',text:'sandbox:/mnt/data/not-a-deliverable'}}},
  d:{message:{id:'m-d',author:{role:'assistant'},content:{content_type:'text',parts:['[Bad](sandbox:/mnt/data/../private)']}}}
}}
test('generated deliverables use message and decoded sandbox path, not filename alone',()=>{
  const {assets,unknownLinks}=lib.collectAssets(raw)
  assert.equal(assets.length,2)
  assert.equal(assets[0].sandboxPath,'/mnt/data/demo file.html')
  assert.equal(assets[0].name,'demo file.html')
  assert.equal(assets[0].messageId,'m-a')
  assert.notEqual(assets[0].id,assets[1].id)
  assert.notEqual(lib.safeAssetName(assets[0]),lib.safeAssetName(assets[1]))
  assert.equal(unknownLinks.length,1)
})

// Reviewed mapping for the read-only replay of 2.0.7 evidence. Never replace
// a frozen checksum with a new source digest or accept an arbitrary revision.
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {readFileSync} from 'node:fs'
import {OP,run,textWords} from './mse-core.mjs'
const binding={
  "old": {
    "critic": [
      "fcb5e34b2cf89d2f3c6cbf72ee46eb95f93cb2798123613e07431eee05e5b520",
      "02f5f1df047f0b717907dd9954c33740d6b889f6656f997869486a569390017e"
    ],
    "frontier": [
      "95ed60861f0419bfb1b5ea467f9ae79039f935150159dffa08a301e39ca9028a",
      "0a2b9cbda083bc81325967cf6bd41005e0184f577cb617008e0d78db440e2136",
      "02f5f1df047f0b717907dd9954c33740d6b889f6656f997869486a569390017e",
      "fcb5e34b2cf89d2f3c6cbf72ee46eb95f93cb2798123613e07431eee05e5b520",
      "601a344a0ccaa375cd30120c5af7c1ab3402b3add37db723fc9e2cf54e9d3918"
    ],
    "order": [
      "6b76decc7dd4ee108d549aafc4e2fcf02849e04da798471548d71be1c25568df",
      "d0a6ea58fd95d2cba309d21f483e1f4f33bf5816f35b87a6476a6d2668bddccd",
      "e8d53a9a2a1ac09c8e4f1aab3e0bb0741f4c0d1fbab1fd01ec01473018a32f43",
      "cd1aae3bfd846387f42bb07171761902ef1f2453e1e9a188ce46ad5469dfdc04",
      "0a2b9cbda083bc81325967cf6bd41005e0184f577cb617008e0d78db440e2136",
      "95ed60861f0419bfb1b5ea467f9ae79039f935150159dffa08a301e39ca9028a",
      "fcb5e34b2cf89d2f3c6cbf72ee46eb95f93cb2798123613e07431eee05e5b520",
      "02f5f1df047f0b717907dd9954c33740d6b889f6656f997869486a569390017e"
    ]
  },
  "rust": {
    "critic": [
      "a8f80f8184023e01ae84446c7356b296e8b820af4feb3a3d37ea41f337260597",
      "014f9c5a2d607f3239d47e0661bdd3b4d47015463aa69e243e03fcfd5228dd3e"
    ],
    "frontier": [
      "d98ec860be9c001ecd2c0c15aba9cbd27eb10e8231c0d3a9b897161634c3c27c",
      "d9364593b662b7c46e1cfc2c448cf60f5bdb452b13e89cca15b64202187f0fc2",
      "014f9c5a2d607f3239d47e0661bdd3b4d47015463aa69e243e03fcfd5228dd3e",
      "a8f80f8184023e01ae84446c7356b296e8b820af4feb3a3d37ea41f337260597",
      "822e93d644c7a1a02c05526209c09337f4007ac7daf088039df946579f77f570"
    ],
    "order": [
      "792e6f0bdcc8ed7f21eb59f7770cc0da0525e0c24d226f9fe41c974e81108ae8",
      "c828b957f9ab0ea2c67ebaf50d4febe040ac958bfc614fb409255ad3c3d1050d",
      "e8d53a9a2a1ac09c8e4f1aab3e0bb0741f4c0d1fbab1fd01ec01473018a32f43",
      "cd1aae3bfd846387f42bb07171761902ef1f2453e1e9a188ce46ad5469dfdc04",
      "d9364593b662b7c46e1cfc2c448cf60f5bdb452b13e89cca15b64202187f0fc2",
      "d98ec860be9c001ecd2c0c15aba9cbd27eb10e8231c0d3a9b897161634c3c27c",
      "a8f80f8184023e01ae84446c7356b296e8b820af4feb3a3d37ea41f337260597",
      "014f9c5a2d607f3239d47e0661bdd3b4d47015463aa69e243e03fcfd5228dd3e"
    ]
  },
  "kernel": {
    "mse-core.wasm": "db8c8bc1471960e41e1bd0193d6c84f650f11276dd537c250eab81c77df25039",
    "mse-laboratory.wasm": "d7bc0b126e0ec250683d7c1052d0ceb26209ce84d1c217c6f1ba7f4763b50a5c",
    "mse-service.wasm": "226fb9752c16e95154a49900f49eacbed85185d61201213a98cd4f56b1bd3e8f",
    "mse-core.mjs": "a649e82f989aa8f86f0f04b4d8287a43f40b4bab92dc97ce755ec0ec73a1f0cf",
    "kernel-hash.mjs": "67b232aba01f15341b77ace942bcde36e19f1a41ea7d211e98c336962ceb3896"
  },
  "previous": "bb3963af8816570a3a35aaf5112ae590894e120c184cc5c60d3bd789c83f9ea4",
  "current": "cfaaf34aab43f6b43664c87877b8ae0278c9726a6cc857a718d8a72d25cadd9f"
}
function checkKernel(){
  for(const [file,expected] of Object.entries(binding.kernel)){
    const bytes=readFileSync(new URL(file,import.meta.url))
    assert.equal(createHash('sha256').update(bytes).digest('hex'),expected)
  }
}
export function assertReplayPair(key,old,current){
  assert.deepEqual(old,binding.old[key])
  assert.deepEqual(current,binding.rust[key])
  checkKernel()
}
// File verification is scoped to one synchronous journal read. Later
// opens must observe any changes to the installed files independently.
export function journalReader(current){
  let verified=false
  return previous=>{
    if(typeof previous!=='string'||previous.length!==64)return 0
    const words=textWords(previous,2)
    words[0]=Number(current===binding.current)
    words[1]=Number(previous===current)
    const [epoch]=run(OP.journalHistory,words)
    if(epoch&&previous!==current&&!verified){checkKernel();verified=true}
    return epoch
  }
}
export function journalVersion(previous,current){
  return journalReader(current)(previous)
}

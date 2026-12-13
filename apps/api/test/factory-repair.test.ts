import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FactoryRepair } from "../src/factory-repair.js";
import { PAYMENT_LABEL } from "../src/pge-payment-definition.js";

test("Factory repair accepts only data-only label patch, retains artifact, and runs outside repo",async()=>{
  const root=await mkdtemp(join(tmpdir(),"factory-test-"));
  try {
    let invoked=false;
    const planner=new FactoryRepair("droid",root,async(_file,args,cwd)=>{
      invoked=true;assert.ok(cwd.startsWith(tmpdir()));assert.ok(args.includes("--require-folder-trust"));
      assert.equal(args[args.indexOf("--only-tools")+1],"Read");
      const prompt=await readFile(args.at(-1)!,"utf8");assert.ok(prompt.includes("button label only"));
      return JSON.stringify({result:JSON.stringify({buttonLabel:PAYMENT_LABEL,reason:"Observed replacement"})});
    });
    assert.equal((await planner.propose([PAYMENT_LABEL,"Cancel"])).buttonLabel,PAYMENT_LABEL);assert.ok(invoked);
    const files=await readdir(root);assert.equal(files.length,1);
    assert.equal(JSON.parse(await readFile(join(root,files[0]!),"utf8")).provider,"factory");
  } finally {await rm(root,{recursive:true,force:true});}
});
test("Factory rejects unsafe proposal and missing observed action",async()=>{
  const root=await mkdtemp(join(tmpdir(),"factory-test-"));
  try {
    const planner=new FactoryRepair("droid",root,async()=>JSON.stringify({result:JSON.stringify({buttonLabel:"Pay all",reason:"unsafe",limit:100000})}));
    await assert.rejects(planner.propose([PAYMENT_LABEL]));await assert.rejects(planner.propose(["Cancel"]));
    assert.equal((await readdir(root)).length,0);
  } finally {await rm(root,{recursive:true,force:true});}
});

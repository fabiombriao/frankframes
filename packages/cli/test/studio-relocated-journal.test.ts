import {test} from "node:test";
import assert from "node:assert/strict";
import {createHash,randomUUID} from "node:crypto";
import {mkdirSync,mkdtempSync,rmSync,statSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {findRelocatedPartialJournal} from "../src/studio-relocated-journal.ts";
import {writeJournal} from "../src/studio-transaction-journal.ts";

test("busca de journal parcial exige identidade única e caminho coerente",()=>{
  const base=mkdtempSync(join(tmpdir(),"ff-relocated-journal-")),root=join(base,"moved"),journals=join(base,"journals");
  try{
    mkdirSync(root);mkdirSync(journals);const info=statSync(root,{bigint:true}),identity={dev:info.dev.toString(),ino:info.ino.toString()};
    const make=(origin:string,id=identity)=>{const directory=join(journals,createHash("sha256").update(origin).digest("hex"));mkdirSync(directory);writeJournal(directory,{version:1,project:origin,transactionId:randomUUID(),markerRequired:true,projectIdentity:id,completed:0,manifest:{version:1,changes:[{path:"a",before:null,after:"b"}]}});return directory;};
    const first=make(join(base,"original"));
    const unrelated=make(join(base,"unrelated"),{dev:identity.dev,ino:(info.ino+1n).toString()});
    const corrupt=join(journals,"f".repeat(64));mkdirSync(corrupt);writeFileSync(join(corrupt,"journal.json"),"{invalido");
    assert.equal(findRelocatedPartialJournal(root,journals),first);
    const second=make(join(base,"other-original"));assert.throws(()=>findRelocatedPartialJournal(root,journals),{code:"E_JOURNAL_CONFLICT"});
    rmSync(second,{recursive:true});rmSync(first,{recursive:true});assert.equal(findRelocatedPartialJournal(root,journals),null);
    assert.ok(unrelated);
  }finally{rmSync(base,{recursive:true,force:true});}
});

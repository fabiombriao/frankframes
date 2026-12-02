import { test } from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, linkSync, symlinkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { applyTransaction, recoverTransaction, withConsistentRead } from "../src/studio-transaction.ts";
import { withJournalLock } from "../src/studio-transaction-journal.ts";
import { planManifestChanges } from "../src/studio-change-manifest.ts";

const manifest = { version: 1, changes: [
  { path: "a", before: "old", after: "new" },
  { path: "b", before: null, after: "created" },
  { path: "c", before: "removed", after: null },
] };
function fixture() {
  const base = mkdtempSync(join(tmpdir(), "ff-transaction-"));
  const root = join(base, "project"), journal = join(base, "journal");
  mkdirSync(root); mkdirSync(journal);
  writeFileSync(join(root, "a"), "old"); writeFileSync(join(root, "c"), "removed");
  return { base, root, journal };
}
test("journal com nome iniciado por dois pontos só é aceito fora do projeto", () => {
  const { base, root } = fixture();
  try {
    const inside = join(root, "..journal");
    const sibling = join(base, "..journal");
    mkdirSync(inside); mkdirSync(sibling);
    assert.throws(() => applyTransaction(root, inside, manifest), { code: "E_TRANSACTION_PATH" });
    assert.equal(readFileSync(join(root, "a"), "utf8"), "old");
    assert.equal(existsSync(join(inside, "journal.json")), false);
    assert.equal(existsSync(join(inside, ".studio-lock.sqlite")), false);
    applyTransaction(root, sibling, manifest);
    assert.equal(readFileSync(join(root, "a"), "utf8"), "new");
  } finally { rmSync(base, { recursive: true, force: true }); }
});
test("cópia independente permite desfazer e refazer após reabertura preservando original", () => {
  const { base, root, journal } = fixture();
  try {
    writeFileSync(join(root, "original.html"), "conteúdo original");
    const copy = { version: 1, changes: [
      { path: "a", before: "old", after: "referência à cópia" },
      { path: "copy.html", before: null, after: "conteúdo original" },
    ] };
    applyTransaction(root, journal, copy);
    const snapshot = JSON.parse(JSON.stringify(copy));
    const current = () => withConsistentRead(root, journal, () => new Map([["a", readFileSync(join(root, "a"), "utf8")], ...(existsSync(join(root, "copy.html")) ? [["copy.html", readFileSync(join(root, "copy.html"), "utf8")] as [string, string]] : [])]));
    applyTransaction(root, journal, { version: 1, changes: planManifestChanges(snapshot, current(), "undo") });
    assert.equal(readFileSync(join(root, "a"), "utf8"), "old");
    assert.equal(existsSync(join(root, "copy.html")), false);
    applyTransaction(root, journal, { version: 1, changes: planManifestChanges(snapshot, current(), "redo") });
    assert.equal(readFileSync(join(root, "copy.html"), "utf8"), "conteúdo original");
    assert.equal(readFileSync(join(root, "original.html"), "utf8"), "conteúdo original");
  } finally { rmSync(base, { recursive: true, force: true }); }
});
test("leitor cooperativo recusa transação interrompida e lê depois da recuperação", () => {
  const { base, root, journal } = fixture();
  try {
    const url = new URL("../src/studio-transaction.ts", import.meta.url).href;
    const code = `import { applyTransaction } from ${JSON.stringify(url)}; applyTransaction(process.argv[1], process.argv[2], ${JSON.stringify(manifest)}, (name) => { if (name === 'published') process.exit(23); });`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code, root, journal]);
    assert.equal(child.status, 23, child.stderr.toString());
    assert.throws(() => withConsistentRead(root, journal, () => "inacessível"), { code: "E_JOURNAL_PENDING" });
    recoverTransaction(root, journal);
    assert.deepEqual(withConsistentRead(root, journal, () => [readFileSync(join(root, "a"), "utf8"), readFileSync(join(root, "b"), "utf8"), existsSync(join(root, "c"))]), ["new", "created", false]);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
test("leitura cooperativa impede escritor concorrente", () => {
  const { base, root, journal } = fixture();
  try {
    const url = new URL("../src/studio-transaction.ts", import.meta.url).href;
    withConsistentRead(root, journal, () => {
      const code = `import { applyTransaction } from ${JSON.stringify(url)}; try { applyTransaction(process.argv[1], process.argv[2], ${JSON.stringify(manifest)}); process.exit(1); } catch (e) { if (e.code !== 'E_JOURNAL_LOCKED') throw e; }`;
      const child = spawnSync(process.execPath, ["--input-type=module", "-e", code, root, journal]);
      assert.equal(child.status, 0, child.stderr.toString());
      assert.equal(readFileSync(join(root, "a"), "utf8"), "old");
    });
    applyTransaction(root, journal, manifest);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
test("recupera após cada publicação e avanço, inclusive conclusão", () => {
  for (const point of ["journal:0", "published:0", "advanced:0", "published:1", "advanced:1", "published:2", "advanced:2", "complete:3"]) {
    const { base, root, journal } = fixture();
    try {
      assert.throws(() => applyTransaction(root, journal, manifest, (name, index) => {
        if (`${name}:${index}` === point) throw new Error("interrupção");
      }), /interrupção/);
      recoverTransaction(root, journal);
      assert.equal(readFileSync(join(root, "a"), "utf8"), "new", point);
      assert.equal(readFileSync(join(root, "b"), "utf8"), "created", point);
      assert.equal(existsSync(join(root, "c")), false, point);
      assert.equal(existsSync(join(journal, "journal.json")), false, point);
    } finally { rmSync(base, { recursive: true, force: true }); }
  }
});

test("recupera projeto renomeado com journal pendente sem aceitar cópia", () => {
  const {base,root,journal}=fixture(),moved=join(base,"moved"),copy=join(base,"copy");
  try{
    assert.throws(()=>applyTransaction(root,journal,manifest,(step,index)=>{if(step==="published"&&index===0)throw new Error("queda");}),/queda/);
    cpSync(root,copy,{recursive:true});
    assert.throws(()=>recoverTransaction(copy,journal,undefined,{allowMoved:true}),{code:"E_JOURNAL_PROJECT"});
    assert.equal(readFileSync(join(copy,"a"),"utf8"),"new");
    renameSync(root,moved);
    recoverTransaction(moved,journal,undefined,{allowMoved:true});
    assert.equal(readFileSync(join(moved,"a"),"utf8"),"new");assert.equal(readFileSync(join(moved,"b"),"utf8"),"created");
    assert.equal(existsSync(join(moved,"c")),false);assert.equal(existsSync(join(journal,"journal.json")),false);
    assert.equal(readFileSync(join(copy,"c"),"utf8"),"removed");
  }finally{rmSync(base,{recursive:true,force:true});}
});

test("transação não pode usar o identificador interno como arquivo do usuário", () => {
  const {base,root,journal}=fixture();
  try{
    assert.throws(()=>applyTransaction(root,journal,{version:1,changes:[{path:".ff-studio-pending-transaction.json",before:null,after:"externo"}]}),{code:"E_TRANSACTION_PATH"});
    assert.equal(existsSync(join(root,".ff-studio-pending-transaction.json")),false);
    assert.equal(existsSync(join(journal,"journal.json")),false);
  }finally{rmSync(base,{recursive:true,force:true});}
});

test("pasta recriada no caminho antigo não recebe journal de projeto movido", () => {
  const {base,root,journal}=fixture(),moved=join(base,"moved");
  try{
    assert.throws(()=>applyTransaction(root,journal,manifest,(step,index)=>{if(step==="published"&&index===0)throw new Error("queda");}),/queda/);
    renameSync(root,moved);mkdirSync(root);writeFileSync(join(root,"a"),"new");writeFileSync(join(root,"c"),"removed");
    assert.throws(()=>recoverTransaction(root,journal),{code:"E_JOURNAL_PROJECT"});
    assert.equal(existsSync(join(root,"b")),false);assert.equal(readFileSync(join(root,"c"),"utf8"),"removed");
    recoverTransaction(moved,journal,undefined,{allowMoved:true});
    assert.equal(readFileSync(join(moved,"b"),"utf8"),"created");
  }finally{rmSync(base,{recursive:true,force:true});}
});

test("renomeação recupera quedas reais em etapas de criação e publicação", () => {
  const module=new URL("../src/studio-transaction.ts",import.meta.url).href;
  for(const point of ["journal:0","published:0","linked:1","advanced:1","complete:3"]){
    const {base,root,journal}=fixture(),moved=join(base,"moved");
    try{
      const code=`import {applyTransaction} from ${JSON.stringify(module)};const [root,journal,point]=process.argv.slice(1);applyTransaction(root,journal,${JSON.stringify(manifest)},(name,index)=>{if(name+':'+index===point)process.exit(23)});`;
      const child=spawnSync(process.execPath,["--input-type=module","-e",code,root,journal,point],{encoding:"utf8",windowsHide:true,timeout:10000});
      assert.equal(child.status,23,`${point}: ${child.stderr}`);renameSync(root,moved);
      recoverTransaction(moved,journal,undefined,{allowMoved:true});
      assert.equal(readFileSync(join(moved,"a"),"utf8"),"new",point);
      assert.equal(readFileSync(join(moved,"b"),"utf8"),"created",point);
      assert.equal(existsSync(join(moved,"c")),false,point);
      assert.equal(existsSync(join(moved,".ff-studio-pending-transaction.json")),false,point);
    }finally{rmSync(base,{recursive:true,force:true});}
  }
});

test("recupera queda antes de criar identificador quando a pasta original é comprovada", () => {
  const {base,root,journal}=fixture(),module=new URL("../src/studio-transaction.ts",import.meta.url).href;
  try{
    const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const open=fs.openSync;fs.openSync=(path,...args)=>{if(String(path).endsWith('.ff-studio-pending-transaction.json'))process.exit(23);return open(path,...args)};syncBuiltinESMExports();const {applyTransaction}=await import(${JSON.stringify(module)});applyTransaction(process.argv[1],process.argv[2],${JSON.stringify(manifest)});`;
    const child=spawnSync(process.execPath,["--input-type=module","-e",code,root,journal],{encoding:"utf8",windowsHide:true,timeout:10000});assert.equal(child.status,23,child.stderr);
    assert.equal(readFileSync(join(root,"a"),"utf8"),"old");recoverTransaction(root,journal);
    assert.equal(readFileSync(join(root,"a"),"utf8"),"new");assert.equal(readFileSync(join(root,"b"),"utf8"),"created");
  }finally{rmSync(base,{recursive:true,force:true});}
});

test("recupera identificador parcialmente escrito apenas na pasta comprovada", () => {
  const {base,root,journal}=fixture(),module=new URL("../src/studio-transaction.ts",import.meta.url).href;
  try{
    const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const write=fs.writeFileSync;fs.writeFileSync=(fd,data,...args)=>{if(typeof data==='string'&&data.includes('"journal":')&&data.includes('"transactionId":')){fs.writeSync(fd,Buffer.from(data).subarray(0,35));process.exit(23)}return write(fd,data,...args)};syncBuiltinESMExports();const {applyTransaction}=await import(${JSON.stringify(module)});applyTransaction(process.argv[1],process.argv[2],${JSON.stringify(manifest)});`;
    const child=spawnSync(process.execPath,["--input-type=module","-e",code,root,journal],{encoding:"utf8",windowsHide:true,timeout:10000});assert.equal(child.status,23,child.stderr);
    assert.equal(readFileSync(join(root,"a"),"utf8"),"old");recoverTransaction(root,journal);
    assert.equal(readFileSync(join(root,"a"),"utf8"),"new");assert.equal(readFileSync(join(root,"b"),"utf8"),"created");
  }finally{rmSync(base,{recursive:true,force:true});}
});

test("não repara identificador parcial divergente ou projeto alterado", () => {
  const module=new URL("../src/studio-transaction.ts",import.meta.url).href;
  for(const scenario of ["marker","source"]){
    const {base,root,journal}=fixture(),marker=join(root,".ff-studio-pending-transaction.json");
    try{
      const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const write=fs.writeFileSync;fs.writeFileSync=(fd,data,...args)=>{if(typeof data==='string'&&data.includes('"journal":')&&data.includes('"transactionId":')){fs.writeSync(fd,Buffer.from(data).subarray(0,35));process.exit(23)}return write(fd,data,...args)};syncBuiltinESMExports();const {applyTransaction}=await import(${JSON.stringify(module)});applyTransaction(process.argv[1],process.argv[2],${JSON.stringify(manifest)});`;
      const child=spawnSync(process.execPath,["--input-type=module","-e",code,root,journal],{encoding:"utf8",windowsHide:true,timeout:10000});assert.equal(child.status,23,child.stderr);
      if(scenario==="marker")writeFileSync(marker,"conteúdo externo");else writeFileSync(join(root,"a"),"externo");
      const markerBefore=readFileSync(marker,"utf8");
      assert.throws(()=>recoverTransaction(root,journal),{code:scenario==="marker"?"E_JOURNAL_INVALID":"E_TRANSACTION_CONFLICT"});
      assert.equal(readFileSync(marker,"utf8"),markerBefore);assert.equal(existsSync(join(root,"b")),false);
      assert.equal(readFileSync(join(root,"a"),"utf8"),scenario==="marker"?"old":"externo");
    }finally{rmSync(base,{recursive:true,force:true});}
  }
});

test("recuperação recusa identificador alterado ou ausente sem modificar arquivos", () => {
  for(const scenario of ["tampered","hardlink","missing-journal"]){
    const {base,root,journal}=fixture(),marker=join(root,".ff-studio-pending-transaction.json");
    try{
      assert.throws(()=>applyTransaction(root,journal,manifest,(step,index)=>{if(step==="published"&&index===0)throw new Error("queda");}),/queda/);
      if(scenario==="tampered"){
        const data=JSON.parse(readFileSync(marker,"utf8"));data.transactionId="00000000-0000-4000-8000-000000000000";writeFileSync(marker,JSON.stringify(data));
        assert.throws(()=>recoverTransaction(root,journal),{code:"E_JOURNAL_PROJECT"});
      }else if(scenario==="hardlink"){
        linkSync(marker,join(base,"external-marker"));assert.throws(()=>recoverTransaction(root,journal),{code:"E_TRANSACTION_PATH"});
      }else{
        rmSync(join(journal,"journal.json"));
        assert.throws(()=>recoverTransaction(root,journal,undefined,{allowAbsent:true}),{code:"E_JOURNAL_MISSING"});
      }
      assert.equal(readFileSync(join(root,"a"),"utf8"),"new");assert.equal(existsSync(join(root,"b")),false);assert.equal(readFileSync(join(root,"c"),"utf8"),"removed");
    }finally{rmSync(base,{recursive:true,force:true});}
  }
});

test("transação para se identificador desaparecer durante publicação", () => {
  const {base,root,journal}=fixture(),marker=join(root,".ff-studio-pending-transaction.json");
  try{
    assert.throws(()=>applyTransaction(root,journal,manifest,(step,index)=>{if(step==="published"&&index===0)rmSync(marker);}),{code:"E_JOURNAL_PROJECT"});
    assert.equal(readFileSync(join(root,"a"),"utf8"),"new");assert.equal(existsSync(join(root,"b")),false);
    assert.equal(readFileSync(join(root,"c"),"utf8"),"removed");assert.equal(existsSync(join(journal,"journal.json")),true);
    recoverTransaction(root,journal);assert.equal(readFileSync(join(root,"b"),"utf8"),"created");
  }finally{rmSync(base,{recursive:true,force:true});}
});

test("recupera queda após remover identificador e antes de limpar journal concluído", () => {
  const {base,root,journal}=fixture(),module=new URL("../src/studio-transaction.ts",import.meta.url).href;
  try{
    const code=`import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';import {basename} from 'node:path';const unlink=fs.unlinkSync;fs.unlinkSync=(path)=>{if(basename(path)==='journal.json')process.exit(23);return unlink(path)};syncBuiltinESMExports();const {applyTransaction}=await import(${JSON.stringify(module)});applyTransaction(process.argv[1],process.argv[2],${JSON.stringify(manifest)});`;
    const child=spawnSync(process.execPath,["--input-type=module","-e",code,root,journal],{encoding:"utf8",windowsHide:true,timeout:10000});assert.equal(child.status,23,child.stderr);
    assert.equal(existsSync(join(root,".ff-studio-pending-transaction.json")),false);assert.equal(existsSync(join(journal,"journal.json")),true);
    recoverTransaction(root,journal);assert.equal(existsSync(join(journal,"journal.json")),false);
    assert.equal(readFileSync(join(root,"a"),"utf8"),"new");assert.equal(readFileSync(join(root,"b"),"utf8"),"created");assert.equal(existsSync(join(root,"c")),false);
  }finally{rmSync(base,{recursive:true,force:true});}
});
test("conflito prévio não inicia e conflito externo durante recuperação preserva dados", () => {
  const { base, root, journal } = fixture();
  try {
    writeFileSync(join(root, "b"), "externo");
    assert.throws(() => applyTransaction(root, journal, manifest), { code: "E_TRANSACTION_CONFLICT" });
    assert.equal(readFileSync(join(root, "a"), "utf8"), "old");
    rmSync(join(root, "b"));
    assert.throws(() => applyTransaction(root, journal, manifest, (name) => { if (name === "published") throw new Error("queda"); }), /queda/);
    writeFileSync(join(root, "b"), "externo");
    assert.throws(() => recoverTransaction(root, journal), { code: "E_TRANSACTION_CONFLICT" });
    assert.equal(readFileSync(join(root, "b"), "utf8"), "externo");
    assert.ok(existsSync(join(journal, "journal.json")));
    assert.throws(() => withJournalLock(journal, () => recoverTransaction(root, journal)), { code: "E_JOURNAL_LOCKED" });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("rechecagem bloqueia mudança entre validação e publicação", () => {
  const { base, root, journal } = fixture();
  try {
    assert.throws(() => applyTransaction(root, journal, manifest, (name) => {
      if (name === "checked") writeFileSync(join(root, "a"), "externo");
    }), { code: "E_TRANSACTION_CONFLICT" });
    assert.equal(readFileSync(join(root, "a"), "utf8"), "externo");
    assert.equal(existsSync(join(root, "b")), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("criação concorrente na publicação nunca é sobrescrita", () => {
  const { base, root, journal } = fixture();
  try {
    const create = { version: 1, changes: [{ path: "b", before: null, after: "cópia" }] };
    assert.throws(() => applyTransaction(root, journal, create, name => {
      if (name === "before-publish") writeFileSync(join(root, "b"), "externo");
    }), { code: "E_TRANSACTION_CONFLICT" });
    assert.equal(readFileSync(join(root, "b"), "utf8"), "externo");
    assert.throws(() => recoverTransaction(root, journal), { code: "E_TRANSACTION_CONFLICT" });
    assert.ok(existsSync(join(journal, "journal.json")));
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("colisão de temporário no journal preserva os bytes de terceiros", () => {
  const { base, root, journal } = fixture();
  try {
    let collision = "";
    assert.throws(() => applyTransaction(root, journal, manifest, (step, index) => {
      if (step !== "before-publish" || index !== 0) return;
      const { transactionId } = JSON.parse(readFileSync(join(journal, "journal.json"), "utf8")) as { transactionId: string };
      collision = join(root, `.ff-transaction-${transactionId}-0.tmp`);
      writeFileSync(collision, "arquivo de outro processo", { flag: "wx" });
    }), { code: "EEXIST" });
    assert.equal(readFileSync(collision, "utf8"), "arquivo de outro processo");
    assert.equal(readFileSync(join(root, "a"), "utf8"), "old");
    assert.throws(() => recoverTransaction(root, journal), { code: "E_TRANSACTION_CONFLICT" });
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("recupera queda real após vínculo exclusivo e preserva cópia", () => {
  const { base, root, journal } = fixture();
  try {
    const url = new URL("../src/studio-transaction.ts", import.meta.url).href;
    const create = { version: 1, changes: [{ path: "b", before: null, after: "cópia" }] };
    const code = `import { applyTransaction } from ${JSON.stringify(url)}; applyTransaction(process.argv[1], process.argv[2], ${JSON.stringify(create)}, name => { if (name === 'linked') process.exit(23); });`;
    const child = spawnSync(process.execPath, ["--input-type=module", "-e", code, root, journal]);
    assert.equal(child.status, 23, child.stderr.toString());
    assert.equal(readFileSync(join(root, "b"), "utf8"), "cópia");
    recoverTransaction(root, journal);
    assert.equal(readFileSync(join(root, "b"), "utf8"), "cópia");
    assert.equal(existsSync(join(journal, "journal.json")), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("recupera temporário parcialmente escrito, inclusive UTF-8 interrompido", () => {
  for (const length of [0, 2, 3]) {
    const { base, root, journal } = fixture();
    try {
      const create = { version: 1, changes: [{ path: "b", before: null, after: "cópia" }] };
      assert.throws(() => applyTransaction(root, journal, create, name => { if (name === "journal") throw new Error("queda"); }), /queda/);
      const saved = JSON.parse(readFileSync(join(journal, "journal.json"), "utf8")) as { transactionId: string };
      const temporary = join(root, `.ff-transaction-${saved.transactionId}-0.tmp`);
      writeFileSync(temporary, Buffer.from("cópia").subarray(0, length));
      recoverTransaction(root, journal);
      assert.equal(readFileSync(join(root, "b"), "utf8"), "cópia");
      assert.equal(existsSync(temporary), false);
    } finally { rmSync(base, { recursive: true, force: true }); }
  }
});

test("recuperação preserva temporário com conteúdo divergente", () => {
  const { base, root, journal } = fixture();
  try {
    const create = { version: 1, changes: [{ path: "b", before: null, after: "cópia" }] };
    assert.throws(() => applyTransaction(root, journal, create, name => { if (name === "journal") throw new Error("queda"); }), /queda/);
    const saved = JSON.parse(readFileSync(join(journal, "journal.json"), "utf8")) as { transactionId: string };
    const temporary = join(root, `.ff-transaction-${saved.transactionId}-0.tmp`);
    writeFileSync(temporary, "externo");
    assert.throws(() => recoverTransaction(root, journal), { code: "E_TRANSACTION_CONFLICT" });
    assert.equal(readFileSync(temporary, "utf8"), "externo");
    assert.equal(existsSync(join(root, "b")), false);
  } finally { rmSync(base, { recursive: true, force: true }); }
});

test("recuperação recusa outro projeto e mantém journal e arquivos", () => {
  const { base, root, journal } = fixture();
  try {
    assert.throws(() => applyTransaction(root, journal, manifest, name => { if (name === "journal") throw new Error("queda"); }), /queda/);
    const other = join(base, "other"); mkdirSync(other);
    writeFileSync(join(other, "a"), "old"); writeFileSync(join(other, "c"), "removed");
    assert.throws(() => recoverTransaction(other, journal), { code: "E_JOURNAL_PROJECT" });
    assert.equal(readFileSync(join(other, "a"), "utf8"), "old");
    assert.ok(existsSync(join(journal, "journal.json")));
    recoverTransaction(root, journal);
  } finally { rmSync(base, { recursive: true, force: true }); }
});
test("recusa hardlink de destino e journal simbólico sem alterar dados", t => {
  const { base, root, journal } = fixture();
  try {
    const alias = join(base, "alias"); linkSync(join(root, "a"), alias);
    assert.throws(() => applyTransaction(root, journal, manifest), { code: "E_TRANSACTION_PATH" });
    assert.equal(readFileSync(alias, "utf8"), "old");
    rmSync(alias);
    const outside = join(base, "outside"); writeFileSync(outside, "protegido");
    try { symlinkSync(outside, join(journal, "journal.json"), "file"); }
    catch (error) { if (["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException).code ?? "")) { t.diagnostic("link simbólico indisponível neste ambiente"); return; } throw error; }
    assert.throws(() => applyTransaction(root, journal, manifest), { code: "E_TRANSACTION_PATH" });
    assert.equal(readFileSync(outside, "utf8"), "protegido");
  } finally { rmSync(base, { recursive: true, force: true }); }
});

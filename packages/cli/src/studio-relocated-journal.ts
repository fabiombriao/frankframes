// FrankFrames — proprietário. Ver LICENSE na raiz.
import {createHash} from "node:crypto";
import {lstatSync,readdirSync,realpathSync,statSync} from "node:fs";
import {join} from "node:path";
import {JournalError,readJournal} from "./studio-transaction-journal.ts";

/** Encontra um único journal inicial pela identidade física, sem confiar em cópias. */
export function findRelocatedPartialJournal(project:string,base:string):string|null {
  const root=realpathSync(project),identity=statSync(root,{bigint:true});
  if(identity.ino===0n)return null;
  const parent=realpathSync(base),matches:string[]=[];
  for(const name of readdirSync(parent)){
    if(!/^[0-9a-f]{64}$/.test(name))continue;
    const path=join(parent,name);
    let journal;
    try{
      const info=lstatSync(path);if(!info.isDirectory()||info.isSymbolicLink())continue;
      journal=readJournal(path);
    }catch{continue;}
    if(!journal?.markerRequired||!journal.transactionId||journal.completed!==0||journal.project===root||
       journal.projectIdentity?.dev!==identity.dev.toString()||journal.projectIdentity.ino!==identity.ino.toString()||
       createHash("sha256").update(journal.project).digest("hex")!==name)continue;
    matches.push(path);
  }
  if(matches.length>1)throw new JournalError("E_JOURNAL_CONFLICT","mais de um journal corresponde à pasta; preserve o projeto para recuperação");
  return matches[0]??null;
}

import { startStudio } from "../../packages/cli/src/studio-server.ts";
import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
const entry = process.env.A001_ENTRY!;
const output = resolve(process.env.A001_OUT!);
const server = await startStudio({entry});
try {
 const start = await fetch(server.url+"api/export", {method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({preset:"standard",codec:"av1",output,vram:true,strictVram:true})});
 console.log("start", start.status, await start.text());
 if (start.status !== 202) throw new Error("start falhou");
 let job;
 for (let i=0;i<2400;i++) {
  job=(await (await fetch(server.url+"api/export")).json()).job;
  if (existsSync(process.env.A001_MARKER!)) break;
  if (job.status !== "running") throw new Error("terminou antes do frame 0: "+JSON.stringify(job));
  await new Promise(r=>setTimeout(r,50));
 }
 if (!existsSync(process.env.A001_MARKER!)) throw new Error("frame 0 não observado");
 console.log("frame 0 Vulkan observado", JSON.stringify(job));
 const cancel=await fetch(server.url+"api/export/cancel",{method:"POST"});
 console.log("cancel",cancel.status,await cancel.text());
 job=(await (await fetch(server.url+"api/export")).json()).job;
 console.log("final",JSON.stringify(job),"output existe",existsSync(output),"temp",JSON.stringify(readdirSync(process.env.TEMP!)));
 if (cancel.status!==200 || job.status!=="canceled" || existsSync(output) || readdirSync(process.env.TEMP!).length) process.exitCode=1;
} finally {await server.close();}

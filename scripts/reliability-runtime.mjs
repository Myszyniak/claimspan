// Copy the production dependency closure from a native build, never its application code.
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createRequire,isBuiltin} from 'node:module';
const [appRoot,existing]=process.argv.slice(2),base=path.join(existing,'node_modules'),seen=new Set();
async function copyPackage(name,from){
  if(isBuiltin(name))return;
  const require=createRequire(from);let dir=path.dirname(require.resolve(name)),manifest;
  for(;;){try{const m=JSON.parse(await fs.readFile(path.join(dir,'package.json'),'utf8'));if(m.name===name){manifest=m;break;}}catch{}const next=path.dirname(dir);if(next===dir)throw new Error('Package root unavailable: '+name);dir=next;}
  if(seen.has(dir))return;seen.add(dir);
  const relative=path.relative(base,dir);if(relative.startsWith('..')||path.isAbsolute(relative))throw new Error('Dependency escaped existing node_modules');
  await fs.cp(dir,path.join(appRoot,'node_modules',relative),{recursive:true});
  for(const dep of Object.keys(manifest.dependencies??{}))await copyPackage(dep,path.join(dir,'package.json'));
}
for(const name of ['archiver','yauzl'])await copyPackage(name,path.join(existing,'package.json'));
console.log(JSON.stringify({copiedPackages:seen.size}));

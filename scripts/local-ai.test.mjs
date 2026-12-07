import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createServer } from 'node:http';
import { spawnSync } from 'node:child_process';

const require = createRequire(import.meta.url);
const { LOCAL_AI_MODEL_CATALOG, localAICompatibility, mergeGpuInventories, parseOllamaModelList } = require('../dist-electron/electron/localAI.js');
const { LocalAIService } = require('../dist-electron/electron/localAI.js');
const { PROVIDERS, providerEndpoint } = require('../dist-electron/electron/validation.js');

const GIB = 1024 ** 3;

test('REM-021 vanished Ollama executable rejects startup instead of crashing its owner',()=>{
  const modulePath=require.resolve('../dist-electron/electron/localAI.js'),processPath=require.resolve('../dist-electron/electron/process.js');
  const script=`
    const processModule=require(${JSON.stringify(processPath)});
    processModule.resolveExecutable=async()=>require('node:path').join(require('node:os').tmpdir(),'claimspan-absent-'+require('node:crypto').randomUUID());
    processModule.runProcess=async()=>({stdout:'fixture-version',stderr:''});
    global.fetch=async()=>{throw new Error('Controlled unavailable loopback runtime');};
    const {LocalAIService}=require(${JSON.stringify(modulePath)});
    new LocalAIService(()=>{}).startRuntime().then(()=>{process.exitCode=2;},error=>{
      if(error.code!=='ENOENT')throw error;
      process.stdout.write('HANDLED_ENOENT');process.exitCode=0;
    });
  `;
  const result=spawnSync(process.execPath,['-e',script],{encoding:'utf8',timeout:8000});
  assert.equal(result.error,undefined);assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout,'HANDLED_ENOENT');
});
const hardware = (patch = {}) => ({
  platform: 'linux', arch: 'x64', cpu: 'Test CPU', logicalCpuCount: 8,
  totalMemoryBytes: 16 * GIB, freeMemoryBytes: 8 * GIB, freeDiskBytes: 100 * GIB,
  gpus: [{ vendor: 'nvidia', name: 'Test GPU', vramBytes: 8 * GIB }], gpu: { vendor: 'nvidia', name: 'Test GPU', vramBytes: 8 * GIB }, notices: [], ...patch
});

test('Local AI is a validated provider with a loopback-only default endpoint', () => {
  assert.ok(PROVIDERS.includes('local-ai'));
  assert.equal(providerEndpoint('local-ai', {}), 'http://127.0.0.1:11434/v1');
});

test('Ollama model inventory parser preserves safe metadata and removes duplicates', () => {
  assert.deepEqual(parseOllamaModelList({ models: [
    { name: 'qwen3:4b', size: 2_500_000_000, details: { parameter_size: '4.0B', quantization_level: 'Q4_K_M' } },
    { model: 'qwen3:4b', size: 2_500_000_000 },
    { name: 'local-model:latest', size: 123 }
  ] }), [
    { name: 'qwen3:4b', size: 2_500_000_000, parameterSize: '4.0B', quantization: 'Q4_K_M' },
    { name: 'local-model:latest', size: 123, parameterSize: undefined, quantization: undefined }
  ]);
  assert.throws(() => parseOllamaModelList({ data: [] }), /invalid model list/);
});

test('hardware assessment distinguishes recommended, limited, and insufficient-disk models', () => {
  const entry = { estimatedDownloadBytes: 5 * GIB, minMemoryBytes: 12 * GIB, recommendedMemoryBytes: 16 * GIB, minVramBytes: 6 * GIB };
  assert.equal(localAICompatibility(hardware(), entry).compatibility, 'recommended');
  assert.equal(localAICompatibility(hardware({ totalMemoryBytes: 8 * GIB }), entry).compatibility, 'limited');
  assert.equal(localAICompatibility(hardware({ freeDiskBytes: 2 * GIB }), entry).compatibility, 'insufficient-disk');
  assert.notEqual(localAICompatibility(hardware({ freeDiskBytes: 2 * GIB }), entry, true).compatibility, 'insufficient-disk');
});

test('hybrid laptops retain both the discrete NVIDIA GPU and integrated adapter', () => {
  const gpus = mergeGpuInventories(
    [{ vendor: 'nvidia', name: 'NVIDIA GeForce RTX 4050 Laptop GPU', vramBytes: 6 * GIB }],
    [
      { vendor: 'nvidia', name: 'NVIDIA GPU (0x28e1)' },
      { vendor: 'amd', name: 'AMD Radeon 780M', vramBytes: 2 * GIB }
    ]
  );
  assert.deepEqual(gpus.map((gpu) => gpu.name), ['NVIDIA GeForce RTX 4050 Laptop GPU', 'AMD Radeon 780M']);
  assert.equal(gpus[0].vramBytes, 6 * GIB);
});

test('reviewed Local AI catalog has unique explicit model tags and secure source links', () => {
  assert.ok(LOCAL_AI_MODEL_CATALOG.length >= 4);
  assert.equal(new Set(LOCAL_AI_MODEL_CATALOG.map((item) => item.id)).size, LOCAL_AI_MODEL_CATALOG.length);
  for (const model of LOCAL_AI_MODEL_CATALOG) {
    assert.match(model.id, /:/);
    assert.ok(model.estimatedDownloadBytes > 0);
    assert.ok(model.recommendedMemoryBytes >= model.minMemoryBytes);
    assert.match(model.sourceUrl, /^https:\/\/ollama\.com\/library\//);
    assert.ok(model.licenseLabel);
  }
});

// Controlled loopback service, not a live Ollama installation. All production
// request/stream/cancellation code runs; only the fixed API origin is redirected.
async function localServer(t,handler){
  const nativeFetch=global.fetch;
  const server=createServer(handler);await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin=`http://127.0.0.1:${server.address().port}`;
  global.fetch=(input,init)=>{const url=new URL(String(input));assert.equal(url.origin,'http://127.0.0.1:11434');return nativeFetch(origin+url.pathname+url.search,init);};
  t.after(async()=>{global.fetch=nativeFetch;server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
}
async function until(predicate,timeout=5000){const start=Date.now();while(!predicate()){if(Date.now()-start>timeout)throw new Error('Timed out waiting for Local AI condition');await new Promise(resolve=>setTimeout(resolve,10));}}
function statusReply(request,response){if(request.url==='/api/version'){response.end('{"version":"controlled-fixture"}');return true;}if(request.url==='/api/tags'){response.end('{"models":[]}');return true;}return false;}
test('SEC-002 cancel after headers closes model stream and permits immediate retry',async t=>{
  const events=[],responses=[];let closed=0;
  await localServer(t,(request,response)=>{if(statusReply(request,response))return;assert.equal(request.url,'/api/pull');responses.push(response);response.on('close',()=>closed++);response.writeHead(200,{'content-type':'application/x-ndjson'});response.write('{"status":"downloading","total":100,"completed":10}\n');});
  const service=new LocalAIService(event=>events.push(event));
  for(let repeat=0;repeat<3;repeat++){
    const id=service.startInstall('qwen3:4b');await until(()=>events.some(e=>e.id===id&&e.status==='progress'));
    assert.equal(service.cancel(id),true);await until(()=>events.some(e=>e.id===id&&e.status==='cancelled'),1500);
    assert.equal(service.cancel(id),false);await until(()=>closed===repeat+1);
    responses[repeat].end('{"status":"success"}\n');
    assert.deepEqual(events.filter(e=>e.id===id&&['complete','cancelled','failed'].includes(e.status)).map(e=>e.status),['cancelled']);
  }
});
test('SEC-002 status deadline covers a body stalled after headers',async t=>{
  let closed=false;await localServer(t,(request,response)=>{if(request.url==='/api/version'){response.on('close',()=>closed=true);response.write('{"version":');}else statusReply(request,response);});
  const service=new LocalAIService(()=>{}),start=Date.now();
  // API-only preflight avoids hardware inventory timing masking the request deadline.
  const result=await Promise.race([service.apiState(),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(new Error('Body outlived the 3-second deadline')),4500);t.after(()=>clearTimeout(timer));})]);
  assert.equal(result.running,false);assert.ok(Date.now()-start>=2900);await until(()=>closed,1000);
});
test('SEC-002 cancellation interrupts status preflight before model pull',async t=>{
  let began=false,closed=false,pulls=0;await localServer(t,(request,response)=>{if(request.url==='/api/version'){began=true;response.on('close',()=>closed=true);response.write('{"version":');}else if(request.url==='/api/pull'){pulls++;response.end('{"status":"success"}\n');}else statusReply(request,response);});
  const events=[],service=new LocalAIService(e=>events.push(e)),id=service.startInstall('qwen3:4b');await until(()=>began);
  service.cancel(id);await until(()=>events.some(e=>e.id===id&&e.status==='cancelled'),1500);await until(()=>closed);assert.equal(pulls,0);
});
test('Local AI download preserves split UTF-8 progress and releases failed streams',async t=>{
  let mode='unicode',closed=0;const timers=[];
  t.after(()=>timers.forEach(clearTimeout));
  await localServer(t,(request,response)=>{
    if(statusReply(request,response))return;
    response.on('close',()=>closed++);response.writeHead(200,{'content-type':'application/x-ndjson'});
    if(mode==='unicode'){const bytes=Buffer.from('{"status":"下载模型 Δ"}\n'),at=bytes.indexOf(Buffer.from('下'))+1;response.write(bytes.subarray(0,at));timers.push(setTimeout(()=>response.end(Buffer.concat([bytes.subarray(at),Buffer.from('{"status":"success"}\n')])),30));}
    else if(mode==='invalid')response.write('not json\n');
    else response.write('x'.repeat(1024*1024+1));
  });
  const events=[],service=new LocalAIService(e=>events.push(e));
  const first=service.startInstall('qwen3:4b');await until(()=>events.some(e=>e.id===first&&e.status==='complete'));assert.ok(events.some(e=>e.message==='下载模型 Δ'));
  for(mode of ['invalid','oversize']){const id=service.startInstall('qwen3:4b');await until(()=>events.some(e=>e.id===id&&e.status==='failed'));assert.equal(service.cancel(id),false);}
  await until(()=>closed===3);
});
test('Local AI delete waits for its bounded response body before reporting success',async t=>{
  let deleting=false,release;await localServer(t,(request,response)=>{if(statusReply(request,response))return;assert.equal(request.url,'/api/delete');deleting=true;response.writeHead(200);response.flushHeaders();release=()=>response.end('{}');});
  const service=new LocalAIService(()=>{});service.status=async()=>({runtimeRunning:true});let settled=false;
  const pending=service.deleteModel('qwen3:4b').then(result=>{settled=true;return result;});await until(()=>deleting);await new Promise(resolve=>setTimeout(resolve,100));assert.equal(settled,false);release();await pending;
});

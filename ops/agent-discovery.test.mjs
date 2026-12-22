import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
import {discover} from './agent-discovery.mjs'
function fixture(t){
 const base=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'ميزان private-fixture-')) // on macOS the temp folder is behind a link
 t.after(()=>fs.rmSync(base,{force:true,recursive:true}))
 const home=path.join(base,'owner'),applications=path.join(base,'Applications')
 const executable=new Set()
 // NTFS does not expose POSIX execute bits. Model only those bits for mock files.
 if(process.platform==='win32'){
  const original=fs.lstatSync
  fs.lstatSync=(p,...args)=>{
   const stat=original(p,...args)
   if(executable.has(p)&&stat?.isFile())stat.mode|=0o100
   return stat
  }
  t.after(()=>{fs.lstatSync=original})
 }
 const cfg={home,applications,platform:'darwin',pathEnv:''}
 const add=(p,value='dummy')=>{fs.mkdirSync(path.dirname(p),{recursive:true});fs.writeFileSync(p,value,{mode:0o700});executable.add(p)}
 const cache=path.join(home,'Library/Application Support/Claude/claude-code')
 const claude=(v,h='123456abcdef')=>path.join(cache,v,h,'claude.app/Contents/MacOS/claude')
 const codex=path.join('ChatGPT.app','Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')
 return {base,home,applications,cfg,add,cache,claude,codex,executable}
}
test('observed Mac layout off PATH, without subprocesses or output of paths and hashes',t=>{
 const {cfg,applications,add,claude,codex}=fixture(t)
 add(claude('2.1.347'));add(path.join(applications,codex))
 fs.mkdirSync(path.join(applications,'Claude.app'))
 const original=cp.spawnSync
 let calls=0
 try{
  cp.spawnSync=()=>{calls++;throw Error('unexpected launch')};syncBuiltinESMExports()
  const r=discover(cfg)
  assert.equal(r.agents.claude.desktopHost,true);assert.equal(r.hosts.chatgpt,true)
  assert.equal(r.agents.codex.desktopHost,false)
  for(const a of [r.agents.claude,r.agents.codex]){
    assert.equal(a.pathCandidate,false);assert.equal(a.embeddedCandidates,1)
    assert.equal(a.dispatchAllowed,false);assert.equal(a.readiness,'unknown')
    assert.equal(a.execution,'not-tested');assert.equal(a.verifiedVersion,null)
  }
  assert.doesNotMatch(JSON.stringify(r),/123456abcdef|private-fixture|2\.1\.347|owner/)
  assert.equal(calls,0)
 }finally{cp.spawnSync=original;syncBuiltinESMExports()}
})
test('ChatGPT host alone is not Codex',t=>{
 const {applications,cfg}=fixture(t)
 fs.mkdirSync(path.join(applications,'ChatGPT.app'),{recursive:true})
 const r=discover(cfg);assert(r.hosts.chatgpt);assert.equal(r.agents.codex.embeddedStatus,'not-found')
})
test('new version, multiple hashes, invalid cache and user Applications',t=>{
 const {home,cfg,add,claude,codex}=fixture(t)
 add(claude('2.1.347'));add(claude('2.1.347','abcd1234abcd'))
 add(claude('2.1.349-beta.1'));add(claude('notes'));add(claude('2.1.348','not-a-build'))
 add(path.join(home,'Applications',codex))
 const r=discover(cfg);assert.equal(r.agents.claude.embeddedCandidates,3);assert.equal(r.agents.codex.embeddedCandidates,1)
 fs.unlinkSync(claude('2.1.347'));assert.equal(discover(cfg).agents.claude.embeddedCandidates,2)
})
test('empty executables and directory lookalikes rejected',t=>{
 const {cfg,add,claude,applications,codex,executable}=fixture(t)
 add(claude('2.1.347'),'');add(claude('0.0.0'));executable.delete(claude('0.0.0'));fs.chmodSync(claude('0.0.0'),0o600);fs.mkdirSync(path.join(applications,codex),{recursive:true})
 const r=discover(cfg);assert.equal(r.agents.claude.embeddedCandidates,0);assert.equal(r.agents.codex.embeddedCandidates,0)
})
test('junction skipped',t=>{
 const {cfg,cache,add,base}=fixture(t)
 const other=path.join(base,'other')
 add(path.join(other,'2.1.347/123456789abc/claude.app/Contents/MacOS/claude'))
 fs.mkdirSync(path.dirname(cache),{recursive:true});fs.symlinkSync(other,cache,'junction')
 const r=discover(cfg);assert(r.warnings.includes('link-skipped'));assert.equal(r.agents.claude.embeddedCandidates,0)
})
test('bounded enumeration and no relative lookup',t=>{
 const {cfg,cache}=fixture(t)
 for(let i=0;i<70;i++)fs.mkdirSync(path.join(cache,'2.0.'+i),{recursive:true})
 const r=discover({...cfg,pathEnv:Array(132).fill('relative').join(':')})
 assert(r.warnings.includes('directory-limit'));assert(r.warnings.includes('path-limit'));assert(r.warnings.includes('non-local-or-relative'))
})
test('independent PATH evidence',t=>{
 const {cfg,base,add}=fixture(t)
 add(path.join(base,'codex.exe'))
 const r=discover({...cfg,platform:'win32',packages:[],pathEnv:base})
 assert(r.agents.codex.pathCandidate);assert.equal(r.agents.codex.embeddedCandidates,0)
})
test('a command installed through a link is on PATH',t=>{
 const {cfg,base,add}=fixture(t),win=process.platform==='win32'
 add(path.join(base,'lib',win?'codex.exe':'codex'));fs.symlinkSync(path.join(base,'lib'),path.join(base,'bin'),'junction')
 const scan=dir=>discover({...cfg,platform:process.platform,packages:[],pathEnv:dir}).agents
 assert(scan(path.join(base,'bin')).codex.pathCandidate);assert.equal(scan(path.join(base,'bin')).claude.pathCandidate,false)
 if(!win){fs.mkdirSync(path.join(base,'one'));fs.symlinkSync('../lib/codex',path.join(base,'one/codex'));assert(scan(path.join(base,'one')).codex.pathCandidate)}
})
test('Windows store family filter and Claude cache',t=>{
 const {cfg,base,home,add}=fixture(t)
 add(path.join(home,'AppData/Roaming/Claude/claude-code/2.1.345/123456abcdef/claude.exe'))
 add(path.join(base,'app/resources/codex.exe'))
 const p={Name:'OpenAI.Codex',InstallLocation:base,PackageFamilyName:'OpenAI.Codex_2p2nqsd0c76g0'}
 const scan=packages=>discover({...cfg,platform:'win32',packages})
 assert.equal(scan([p]).agents.codex.embeddedCandidates,1)
 assert.equal(scan([p]).agents.claude.embeddedCandidates,1)
 assert.equal(scan([{...p,PackageFamilyName:'invalid'}]).agents.codex.embeddedCandidates,0)
 assert.equal(scan(null).agents.codex.desktopHost,null)
 assert.equal(scan(null).agents.ollama.embeddedStatus,'not-checked')
})

test('Windows Meta Muse store detection and family filter',t=>{
 const {cfg,base,add}=fixture(t)
 add(path.join(base,'Muse.Root.exe'))
 const p={Name:'Facebook.Muse',InstallLocation:base,PackageFamilyName:'Facebook.Muse_8xx8rvfyw5nnt'}
 const r=discover({...cfg,platform:'win32',packages:[p]})
 assert.equal(r.agents.muse.desktopHost,true)
 assert.equal(r.agents.muse.embeddedCandidates,1)
 assert.deepEqual(r.agents.muse.sources,['muse-store'])
 assert.equal(r.agents.muse.embeddedStatus,'candidate')
 const bad=discover({...cfg,platform:'win32',packages:[{...p,PackageFamilyName:'invalid'}]})
 assert.equal(bad.agents.muse.desktopHost,false)
 assert.equal(bad.agents.muse.embeddedCandidates,0)
})


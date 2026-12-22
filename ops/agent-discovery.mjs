// Personal Mizan. Metadata only. Never return a command, path, account or execution grant.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const versions=/^\d{1,6}\.\d{1,6}\.\d{1,6}(?:[-+][a-z0-9.-]{1,32})?$/i
const builds=/^[0-9a-f]{8,64}$/i
const families={Claude:'pzs8sxrjxfjjc','OpenAI.Codex':'2p2nqsd0c76g0','Facebook.Muse':'8xx8rvfyw5nnt'}

// Query only registered packages for the current user. No PATH lookup, profile, agent or app launch.
function windowsPackages(){
  if(process.platform!=='win32')return []
  const system=process.env.SystemRoot
  if(!/^[a-z]:\\Windows$/i.test(system||''))return null
  const exe=path.join(system,'System32','WindowsPowerShell','v1.0','powershell.exe')
  const query="$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); @('Claude','OpenAI.Codex','Facebook.Muse') | ForEach-Object { Appx\\Get-AppxPackage -Name $_ } | Select-Object Name,PackageFamilyName,InstallLocation | ConvertTo-Json -Compress"
  const r=spawnSync(exe,['-NoLogo','-NoProfile','-NonInteractive','-Command',query],
    {windowsHide:true,encoding:'utf8',timeout:8000,maxBuffer:65536,cwd:system,
     env:{SystemRoot:system,windir:system,PSModulePath:path.join(system,'System32','WindowsPowerShell','v1.0','Modules'),PATH:path.join(system,'System32')}})
  if(r.error||r.status!==0)return null
  try{return r.stdout.trim()?[JSON.parse(r.stdout)].flat():[]}catch{return null}
}

export function discover({platform=process.platform,home=os.homedir(),applications='/Applications',
  pathEnv=process.env.PATH||'',packages,roaming}={}){
  const win=platform==='win32',mac=platform==='darwin'
  const warnings=new Set()
  const warn=k=>{warnings.add(k);return null}
  const local=p=>typeof p==='string'&&path.isAbsolute(p)&&!/^[/\\]{2}/.test(p)&&
    (process.platform!=='win32'||/^[a-z]:\\/i.test(p))
  const memo=new Map()
  // Walk lexical ancestors before statting children. A junction or symlink is not evidence.
  function inspect(p){
    if(!local(p))return warn('non-local-or-relative')
    p=path.normalize(p)
    if(memo.has(p))return memo.get(p)
    if(p.split(path.sep).length>64)return warn("path-depth")
    const parent=path.dirname(p)
    if(parent!==p&&!inspect(parent)?.isDirectory())return null
    try{
      const s=fs.lstatSync(p,{throwIfNoEntry:false})
      const value=s?.isSymbolicLink()?warn('link-skipped'):s
      memo.set(p,value)
      return value
    }catch{return warn('inaccessible')}
  }
  function file(p){
    const s=inspect(p)
    return !!(s?.isFile()&&s.size>0&&(win||(s.mode&0o111)))
  }
  function list(p,filter){
    if(!inspect(p)?.isDirectory())return []
    const result=[]
    let d
    try{
      d=fs.opendirSync(p,{bufferSize:8})
      for(let i=0;i<=64;i++){
        const item=d.readSync()
        if(!item)break
        if(i===64){warn('directory-limit');break}
        if(filter.test(item.name)&&inspect(path.join(p,item.name))?.isDirectory())result.push(item.name)
      }
    }catch{warn('inaccessible')}finally{d?.closeSync()}
    return result
  }
  const bins=pathEnv.split(win?';':':').filter(Boolean)
  if(bins.length>128)warn('path-limit')
  // Links are followed here only: npm and Homebrew install every command as one, and the shell would run it.
  function command(p){
    try{
      const s=fs.statSync(p,{throwIfNoEntry:false})
      return !!(s?.isFile()&&s.size>0&&(win||(s.mode&0o111)))
    }catch{return false}
  }
  function onPath(name){
    return bins.slice(0,128).some(folder=>{
      if(!local(folder)){warn('non-local-or-relative');return false}
      return (win?['.exe','.cmd','.ps1','.bat']:['']).some(suffix=>command(path.join(folder,name+suffix)))
    })
  }
  const agent=name=>({pathCandidate:onPath(name),desktopHost:false,embeddedCandidates:0,
    sources:[],verifiedVersion:null,execution:'not-tested',readiness:'unknown',dispatchAllowed:false})
  const claude=agent('claude'),codex=agent('codex'),ollama=agent('ollama'),muse=agent('muse')
  // PATH evidence only: these three have no verified package to look for.
  const antigravity=agent('agy'),cursor=agent('cursor'),opencode=agent('opencode')
  for(const tool of [antigravity,cursor,opencode])Object.assign(tool,{desktopHost:null,embeddedCandidates:null,embeddedStatus:'not-checked'})
  const hosts={chatgpt:mac?false:null}
  if(!mac)ollama.desktopHost=null
  if(!mac&&!win)claude.desktopHost=codex.desktopHost=muse.desktopHost=null
  function candidate(agent,source,p){
    if(!file(p))return
    agent.embeddedCandidates++
    if(!agent.sources.includes(source))agent.sources.push(source)
  }
  if(mac){
    for(const base of new Set([applications,path.join(home,'Applications')])){
      const app=n=>path.join(base,n+'.app')
      const has=n=>!!inspect(app(n))?.isDirectory()
      claude.desktopHost ||= has('Claude')
      ollama.desktopHost ||= has('Ollama')
      codex.desktopHost ||= has('Codex')
      if(has('ChatGPT')){
        hosts.chatgpt=true
        candidate(codex,'chatgpt-bundle',path.join(app('ChatGPT'),'Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'))
      }
    }
  }
  if(win){
    const rows=packages===undefined?windowsPackages():packages
    if(!Array.isArray(rows)){
      warn('package-inventory-unavailable')
      claude.desktopHost=codex.desktopHost=muse.desktopHost=null
    }
    for(const row of Array.isArray(rows)?rows:[]){
      const {Name:n,PackageFamilyName:family,InstallLocation:dir}=row
      if(!Object.hasOwn(families,n)||family!==n+'_'+families[n]||!local(dir))continue
      if(!inspect(dir)?.isDirectory()){
        warn('package-path-unavailable')
        const tool=n==='Claude'?claude:n==='Facebook.Muse'?muse:codex
        if(!tool.desktopHost)tool.desktopHost=null
        continue
      }
      if(n==='Claude')claude.desktopHost=true
      else if(n==='Facebook.Muse'){
        muse.desktopHost=true
        candidate(muse,'muse-store',path.join(dir,'Muse.Root.exe'))
      }else{
        codex.desktopHost=true
        candidate(codex,'codex-store',path.join(dir,'app/resources/codex.exe'))
      }
    }
  }
  if(mac||win){
    const base=mac?path.join(home,'Library/Application Support'):(roaming||path.join(home,'AppData/Roaming'))
    const cache=path.join(base,'Claude','claude-code')
    let visits=0
    outer:for(const version of list(cache,versions)){
      const folder=path.join(cache,version)
      for(const build of list(folder,builds)){
        if(++visits>64){warn('candidate-limit');break outer}
        candidate(claude,'claude-cache',path.join(folder,build,win?'claude.exe':'claude.app/Contents/MacOS/claude'))
      }
    }
  }
  for(const tool of [claude,codex,ollama,muse]){
    const supported=tool===muse?win:(tool!==ollama&&(mac||win))
    tool.embeddedStatus=!supported?'not-checked':tool.embeddedCandidates>0?'candidate':warnings.size?'inconclusive':'not-found'
    if(!supported)tool.embeddedCandidates=null
  }
  return {schema:1,platform,mode:'metadata-only',hosts,agents:{claude,codex,ollama,muse,antigravity,cursor,opencode},warnings:[...warnings].sort()}
}
export function main(args){
  if(args.length){console.error('Usage: mizan agents discover');process.exitCode=2;return}
  console.log(JSON.stringify(discover(),null,2))
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main(process.argv.slice(2))


import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MaterialSelection } from '@application/materials';
import { NativeMaterialService, type NativeMaterialOptions } from '@extension/materials/native-service';
import { MaterialSqliteStore } from '@extension/materials/sqlite-store';
import type { MaterialDurableIntent } from '@extension/materials/store-model';

let root: string;
let service: NativeMaterialService;
let options: NativeMaterialOptions;
let currentView: {viewId:string;epoch:string};
const openCalls: {uri:string; selected:MaterialSelection}[] = [];
let closeDocument: (()=>void) | undefined;
let allowed = true;
let revokeAtPicker = false;
let destinationPicker: (()=>Promise<string|undefined>) | undefined;
const grants = new Set<string>();
const signal = () => new AbortController().signal;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'native-material-'));
  await mkdir(join(root, 'storage'));
  currentView = { viewId: randomUUID(), epoch: randomUUID() };
  openCalls.length = 0; allowed = true; revokeAtPicker = false; destinationPicker=undefined; grants.clear(); closeDocument = undefined;
  options = {
    storageRoot: join(root, 'storage'), lockCapability: 'verified',
    authorize: async ({uri, storage}) => storage === 'source-reference' ? (allowed && grants.has(uri) ? 'source-grant-v1' : undefined)
      : allowed ? 'workspace-trust-v1' : undefined,
    chooseDestination: async () => { if(revokeAtPicker) allowed=false; return destinationPicker ? destinationPicker() : pathToFileURL(join(root, 'copy.jsonl')).href; },
    openFile: async ({uri,selected}) => {
      openCalls.push({uri,selected});
      let done!: ()=>void; const closed = new Promise<void>(resolve => { done=resolve; });
      closeDocument = done;
      return {ok:true,value:{state:'opened',closed}};
    },
  };
  const created = await NativeMaterialService.create(options, signal());
  if (!created.ok) throw new Error('Native service failed: ' + created.code);
  service = created.value;
  service.activateView(currentView.viewId,currentView.epoch);
});
afterEach(async () => { await service.dispose(); await rm(root,{recursive:true,force:true}); });

describe('Native material Host with real local SQLite/files', () => {
  it('retains exact managed paste bytes across service restart and opens the selected blob', async () => {
    const exact = '\uFEFF{"text":"文😀"}\r\nnull\n';
    const imported = await service.importPaste({...currentView,text:exact,displayName:'paste.jsonl'},signal());
    expect(imported.ok).toBe(true); if (!imported.ok) return;
    const firstOpen = await service.open({materialId:imported.value.material.materialId,expectedRevision:'1'},signal());
    expect(firstOpen.ok).toBe(true);
    expect(openCalls.at(-1)?.selected.materialId).toBe(imported.value.material.materialId);
    expect(await readFile(new URL(openCalls.at(-1)!.uri),'utf8')).toBe(exact);
    closeDocument?.();
    await service.dispose();
    const reopened = await NativeMaterialService.create(options,signal());
    expect(reopened.ok).toBe(true); if (!reopened.ok) return;
    service=reopened.value; service.activateView(currentView.viewId,currentView.epoch);
    const page = await service.list({limit:10},signal());
    expect(page.ok && page.value.items).toHaveLength(1);
    const material = page.ok ? page.value.items[0]! : undefined;
    expect(material?.materialId).toBe(imported.value.material.materialId);
    const openAgain = await service.open({materialId:material!.materialId,expectedRevision:material!.revision},signal());
    expect(openAgain.ok).toBe(true);
    expect(await readFile(new URL(openCalls.at(-1)!.uri),'utf8')).toBe(exact);
    closeDocument?.();
  });

  it('retains an original reference, opens that exact authorized file, and Save As leaves its binding unchanged', async () => {
    const original = join(root,'original.jsonl');
    const exact = '{"original":"保留"}\r\nnull';
    await writeFile(original,exact,'utf8');
    const uri=pathToFileURL(original).href; grants.add(uri);
    const imported=await service.importReference({...currentView,uri,displayName:'original.jsonl',origin:'studio-drop'},signal());
    expect(imported.ok).toBe(true); if(!imported.ok)return;
    const selected={materialId:imported.value.material.materialId,expectedRevision:'1'};
    expect((await service.open(selected,signal())).ok).toBe(true);
    expect(openCalls.at(-1)?.uri).toBe(uri); closeDocument?.();
    const ticket=service.issueSaveAs(selected,currentView);
    expect(ticket.ok).toBe(true); if(!ticket.ok)return;
    const receipt=await service.saveAs({...currentView,selected,operationId:ticket.value.operationId},signal());
    expect(receipt.ok).toBe(true);
    expect(await readFile(join(root,'copy.jsonl'),'utf8')).toBe(exact);
    expect(await readFile(original,'utf8')).toBe(exact);
    const material=await service.view(selected,signal());
    expect(material.ok && material.value.storage).toBe('source-reference');
    expect(openCalls.at(-1)?.uri).toBe(uri);
  });

  it('fails closed when authorization is revoked or the source is replaced after picker', async () => {
    const original=join(root,'revoked.jsonl'); await writeFile(original,'{}\n');
    const uri=pathToFileURL(original).href; grants.add(uri);
    const imported=await service.importReference({...currentView,uri,displayName:'revoked.jsonl',origin:'studio-pick'},signal());
    expect(imported.ok).toBe(true); if(!imported.ok)return;
    const selected={materialId:imported.value.material.materialId,expectedRevision:'1'};
    const ticket=service.issueSaveAs(selected,currentView); expect(ticket.ok).toBe(true); if(!ticket.ok)return;
    revokeAtPicker=true;
    expect(await service.saveAs({...currentView,selected,operationId:ticket.value.operationId},signal())).toEqual({ok:false,code:'unauthorized'});
    expect(openCalls).toHaveLength(0); expect(await readFile(original,'utf8')).toBe('{}\n');
  });

  it.each(['copy.jsonl', 'blobs/copy.jsonl', 'history.sqlite'])('rejects Save As inside owned storage: %s', async (name) => {
    await assertInternalTargetRejected(join(options.storageRoot, name));
  });

  it('rejects a Save As parent junction or directory symlink into owned storage', async (context) => {
    const alias = join(root, 'storage-alias');
    try { await symlink(options.storageRoot, alias, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (error && typeof error === 'object' && 'code' in error && ['EPERM', 'EACCES', 'ENOTSUP'].includes(String(error.code))) {
        context.skip(); return;
      }
      throw error;
    }
    await assertInternalTargetRejected(join(alias, 'blobs', 'alias-copy.jsonl'));
  });

  it('rejects an occupied destination before intent, preserves it and permits the next valid Save As', async () => {
    const occupied=join(root,'occupied.jsonl'); const userBytes='user-owned\n';
    await writeFile(occupied,userBytes);
    await assertInternalTargetRejected(occupied);
    expect(await readFile(occupied,'utf8')).toBe(userBytes);
    const page=await service.list({limit:10},signal()); expect(page.ok).toBe(true); if(!page.ok)return;
    const selected={materialId:page.value.items[0]!.materialId,expectedRevision:page.value.items[0]!.revision};
    const valid=join(root,'valid-copy.jsonl'); destinationPicker=async()=>pathToFileURL(valid).href;
    const ticket=service.issueSaveAs(selected,currentView); expect(ticket.ok).toBe(true); if(!ticket.ok)return;
    const saved=await service.saveAs({...currentView,selected,operationId:ticket.value.operationId},signal());
    expect(saved.ok).toBe(true);
    expect(await readFile(valid,'utf8')).toBe('{"retained":"original"}\r\n');
    expect(await readFile(occupied,'utf8')).toBe(userBytes);
  });

  it('rejects saving over the original source before accepting a new operation', async () => {
    await assertInternalTargetRejected(join(root,'vault-source.jsonl'));
  });

  it('retires a view epoch while a native picker is open before any accepted intent', async () => {
    const original=join(root,'epoch.jsonl'); await writeFile(original,'{}\n');
    const uri=pathToFileURL(original).href; grants.add(uri);
    const imported=await service.importReference({...currentView,uri,displayName:'epoch.jsonl',origin:'studio-pick'},signal());
    expect(imported.ok).toBe(true); if(!imported.ok)return;
    const selected={materialId:imported.value.material.materialId,expectedRevision:'1'};
    const ticket=service.issueSaveAs(selected,currentView); expect(ticket.ok).toBe(true); if(!ticket.ok)return;
    let pickerStarted!:()=>void; const started=new Promise<void>(resolve=>{pickerStarted=resolve;});
    let finishPicker!:(value:string)=>void; const picker=new Promise<string>(resolve=>{finishPicker=resolve;});
    destinationPicker=async()=>{pickerStarted();return picker;};
    const save=service.saveAs({...currentView,selected,operationId:ticket.value.operationId},signal());
    await started; service.retireView(currentView.viewId);
    finishPicker(pathToFileURL(join(root,'copy.jsonl')).href);
    expect(await save).toEqual({ok:false,code:'cancelled'});
    expect(await readFile(original,'utf8')).toBe('{}\n');
    expect(await import('node:fs/promises').then(fs=>fs.stat(join(root,'copy.jsonl')).then(()=>true,()=>false))).toBe(false);
  });

  it('disposes while a cancellation-ignorant picker is pending and ignores its late path', async () => {
    const original=join(root,'dispose.jsonl'); await writeFile(original,'{}\n');
    const uri=pathToFileURL(original).href; grants.add(uri);
    const imported=await service.importReference({...currentView,uri,displayName:'dispose.jsonl',origin:'studio-pick'},signal());
    expect(imported.ok).toBe(true); if(!imported.ok)return;
    const selected={materialId:imported.value.material.materialId,expectedRevision:'1'};
    const ticket=service.issueSaveAs(selected,currentView); expect(ticket.ok).toBe(true); if(!ticket.ok)return;
    let pickerStarted!:()=>void; const started=new Promise<void>(resolve=>{pickerStarted=resolve;});
    let finishPicker!:(value:string)=>void; const picker=new Promise<string>(resolve=>{finishPicker=resolve;});
    destinationPicker=async()=>{pickerStarted();return picker;};
    const save=service.saveAs({...currentView,selected,operationId:ticket.value.operationId},signal());
    await started;
    const queuedTicket=service.issueSaveAs(selected,currentView); expect(queuedTicket.ok).toBe(true); if(!queuedTicket.ok)return;
    const queued=service.saveAs({...currentView,selected,operationId:queuedTicket.value.operationId},signal());
    await service.dispose();
    expect(await save).toEqual({ok:false,code:'cancelled'});
    expect(await queued).toEqual({ok:false,code:'cancelled'});
    finishPicker(pathToFileURL(join(root,'late-copy.jsonl')).href);
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(await import('node:fs/promises').then(fs=>fs.stat(join(root,'late-copy.jsonl')).then(()=>true,()=>false))).toBe(false);
  });

  it('settles cancelled queued tickets without exhausting the current view admission capacity', async () => {
    const original=join(root,'queue-source.jsonl'); await writeFile(original,'{}\n');
    const uri=pathToFileURL(original).href; grants.add(uri);
    const imported=await service.importReference({...currentView,uri,displayName:'queue-source.jsonl',origin:'studio-pick'},signal());
    expect(imported.ok).toBe(true); if(!imported.ok)return;
    const selected={materialId:imported.value.material.materialId,expectedRevision:'1'};
    const activeTicket=service.issueSaveAs(selected,currentView); expect(activeTicket.ok).toBe(true); if(!activeTicket.ok)return;
    let started!:()=>void; const entered=new Promise<void>(resolve=>{started=resolve;});
    let finish!:(value:string)=>void; const picker=new Promise<string>(resolve=>{finish=resolve;});
    destinationPicker=async()=>{started();return picker;};
    const active=service.saveAs({...currentView,selected,operationId:activeTicket.value.operationId},signal());
    await entered;
    for(let index=0;index<8;index++) {
      const ticket=service.issueSaveAs(selected,currentView); expect(ticket.ok).toBe(true); if(!ticket.ok)throw new Error('Queued ticket leaked');
      const controller=new AbortController();
      const queued=service.saveAs({...currentView,selected,operationId:ticket.value.operationId},controller.signal);
      controller.abort();
      expect(await queued).toEqual({ok:false,code:'cancelled'});
      expect(await service.lookup(ticket.value.operationId,signal())).toEqual({ok:true,value:null});
    }
    finish(pathToFileURL(join(root,'queue-copy.jsonl')).href);
    expect((await active).ok).toBe(true);
    expect(service.issueSaveAs(selected,currentView).ok).toBe(true);
  });

  it('recovers a flushed managed paste after its creating process is killed before metadata commit', async () => {
    await service.dispose();
    const storageRoot=join(root,'storage'); const blobsRoot=join(storageRoot,'blobs');
    const operationId=randomUUID(); const materialId=randomUUID(); const blobId=randomUUID();
    const exact='\uFEFF{"text":"process recovery 文😀"}\r\n'; const bytes=Buffer.from(exact,'utf8');
    const intent:MaterialDurableIntent={kind:'retain-managed',selected:{materialId,expectedRevision:'1'},displayName:'process.jsonl',
      blobId,stagePath:join(blobsRoot,operationId+'-'+blobId+'.part'),sizeBytes:String(bytes.length),
      sha256:createHash('sha256').update(bytes).digest('hex')};
    const opened=await MaterialSqliteStore.open({databasePath:join(storageRoot,'history.sqlite'),lockPath:join(storageRoot,'lock.sqlite'),blobsRoot},signal());
    expect(opened.ok).toBe(true); if(!opened.ok)return;
    const store=opened.value;
    const accepted=await store.mutate(async session=>session.accept({operationId,viewId:currentView.viewId,epoch:currentView.epoch,
      payloadDigest:createHash('sha256').update(bytes).digest('hex')},intent),signal());
    expect(accepted.ok).toBe(true);
    const script=`import { open } from 'node:fs/promises';
const path=process.argv[1], bytes=Buffer.from(process.argv[2],'utf8');
const file=await open(path,'wx+',0o600); await file.writeFile(bytes); await file.sync();
const stat=await file.stat({bigint:true}); process.stdout.write(JSON.stringify({device:String(stat.dev),inode:String(stat.ino)})+'\\n');
setInterval(()=>{},1000);`;
    const child=spawn(process.execPath,['--input-type=module','-e',script,intent.stagePath,exact],{stdio:['ignore','pipe','pipe']});
    try {
      const [line]=await once(child.stdout,'data');
      const identity=JSON.parse(String(line).trim()) as {device:string;inode:string};
      const recorded=await store.mutate(async session=>session.identifyStage(operationId,identity),signal());
      expect(recorded.ok).toBe(true);
      child.kill(); await once(child,'exit');
    } finally {
      if(child.exitCode===null&&child.signalCode===null){child.kill();await once(child,'exit');}
      store.close();
    }
    const reopened=await NativeMaterialService.create(options,signal());
    expect(reopened.ok).toBe(true); if(!reopened.ok)return;
    service=reopened.value; service.activateView(currentView.viewId,currentView.epoch);
    const page=await service.list({limit:10},signal());
    expect(page.ok&&page.value.items.map(item=>item.materialId)).toContain(materialId);
    const receipt=await service.lookup(operationId,signal());
    expect(receipt.ok&&receipt.value?.state).toBe('terminal');
    expect(await readFile(intent.stagePath,'utf8')).toBe(exact);
  });
});

async function assertInternalTargetRejected(path: string): Promise<void> {
  const original = join(root, 'vault-source.jsonl');
  const exact = '{"retained":"original"}\r\n';
  await writeFile(original, exact, 'utf8');
  const uri = pathToFileURL(original).href; grants.add(uri);
  const imported = await service.importReference({...currentView,uri,displayName:'vault-source.jsonl',origin:'studio-pick'},signal());
  expect(imported.ok).toBe(true); if(!imported.ok)return;
  const selected={materialId:imported.value.material.materialId,expectedRevision:'1'};
  const beforeRoot=await readdir(options.storageRoot); const beforeBlobs=await readdir(join(options.storageRoot,'blobs'));
  const beforeDestinationParent=await readdir(dirname(path));
  destinationPicker=async()=>pathToFileURL(path).href;
  const ticket=service.issueSaveAs(selected,currentView); expect(ticket.ok).toBe(true); if(!ticket.ok)return;
  expect(await service.saveAs({...currentView,selected,operationId:ticket.value.operationId},signal())).toEqual({ok:false,code:'invalid-input'});
  expect(await service.lookup(ticket.value.operationId,signal())).toEqual({ok:true,value:null});
  expect(await readFile(original,'utf8')).toBe(exact);
  expect(await readdir(options.storageRoot)).toEqual(beforeRoot);
  expect(await readdir(join(options.storageRoot,'blobs'))).toEqual(beforeBlobs);
  expect(await readdir(dirname(path))).toEqual(beforeDestinationParent);
  const current=await service.view(selected,signal());
  expect(current.ok&&current.value).toMatchObject({storage:'source-reference',verifiedCopyCount:0,savedCopy:false,copyReceipts:[]});
  const db=new DatabaseSync(join(options.storageRoot,'history.sqlite'),{readOnly:true});
  try {
    expect(db.prepare('SELECT count(*) n FROM operations').get()?.n).toBe(1);
    expect(db.prepare('SELECT sum(reserved_managed_items) items,sum(reserved_managed_bytes) managed,sum(reserved_save_bytes) saved FROM operations').get())
      .toMatchObject({items:0,managed:0,saved:0});
    expect(db.prepare('SELECT count(*) n FROM saved_copies').get()?.n).toBe(0);
  } finally { db.close(); }
  expect((await service.open(selected,signal())).ok).toBe(true);
  expect(openCalls.at(-1)?.uri).toBe(uri); closeDocument?.();
}

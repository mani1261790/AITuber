// Only setup uses the network. The worker always receives an explicit local GGUF.
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, copyFileSync, constants} from 'node:fs';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const dir=join(root,'.data/irodori-v5');
const platform=(process.platform==='darwin'?'macos':process.platform)+'-'+process.arch;
const hashes={
  'macos-arm64':'acaa17ff7b387038c2a046bb5697cfb0b44c6e1517c6bfec42cbae7fd174b33d',
  'linux-x64':'536ce2c9130ad984146b5cc87dc073e5e08a3a456c22694e6a162f185af539fd',
  'linux-arm64':'384765a6e2239fef7cea77ccb06482d5eabf71c202d251df463befee52913160'
};
if(!Object.hasOwn(hashes,platform))throw Error('Apple Silicon Mac または Linux (x64/arm64) が必要です。');
async function verify(path,expected){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path))hash.update(chunk);
  if(hash.digest('hex')!==expected)throw Error('SHA-256 mismatch: '+path);
}
const reference=join(root,'assets/voice/teacher-mf-anime/reference.wav');
await verify(reference,'498432f0267ffd5049d60bc80ff44136c970cace931841ad1049510509ab9502');
mkdirSync(dir,{recursive:true});
const tmp=mkdtempSync(join(dir,'install-'));
try {
  const release='irodori-cpu-0.2.1-'+platform;
  const archive=join(dir,release+'.tar.gz');
  if(!existsSync(archive)){
    execFileSync('curl',['-fsSL','--retry','3','--proto','=https','--proto-redir','=https','-o',join(tmp,'release'),'https://github.com/nyosegawa/irodori-cpu/releases/download/v0.2.1/'+release+'.tar.gz'],{stdio:'inherit'});
    await verify(join(tmp,'release'),hashes[platform]);
    renameSync(join(tmp,'release'),archive);
  }
  await verify(archive,hashes[platform]);
  execFileSync('tar',['-xzf',archive,'-C',tmp,release+'/irodori-cpu']);
  const bin=join(tmp,release,'irodori-cpu');
  const model=join(dir,'pdd4-q8.gguf');
  const digest='33b87bec3b9bcc7d777b7ecdaebd2b987584883098e119949f9aaf40cb3ad25d';
  if(!existsSync(model)){
    const path=execFileSync(bin,['pull','irodori-tts-v5-pdd4'],{encoding:'utf8',stdio:['ignore','pipe','inherit']}).trim();
    copyFileSync(resolve(path),join(tmp,'model.gguf'),constants.COPYFILE_FICLONE);
    await verify(join(tmp,'model.gguf'),digest);
    renameSync(join(tmp,'model.gguf'),model);
  }else await verify(model,digest);
  execFileSync(bin,['voice','--model',model,reference,join(tmp,'teacher.voice.gguf')],{stdio:'inherit'});
  for(const path of ['teacher.voice.gguf','irodori-cpu'])renameSync(path==='irodori-cpu'?bin:join(tmp,path),join(dir,path));
  console.log('Irodori v5 PDD 4-step と先生の声を準備しました。pnpm verify:tts で確認できます。');
}finally{rmSync(tmp,{force:true,recursive:true});}

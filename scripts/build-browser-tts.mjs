import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {closeSync,copyFileSync,cpSync,createReadStream,existsSync,mkdirSync,openSync,readFileSync,readSync,renameSync,writeFileSync} from 'node:fs';

const directory='.data/irodori-v5';
const source='assets/voice/irodori-web';
const target='dist/cloudflare/operator/voice-v2';
const model=directory+'/pdd4-q8.gguf';
const url='https://huggingface.co/sakasegawa/Irodori-TTS-v5-Small-PDD-4step-GGUF/resolve/555e378bc9b97d75ea17888bfc2c03dcd256d479/Irodori-TTS-1.3B-PDD-4step-v5-Q8_0.gguf';
const digest='33b87bec3b9bcc7d777b7ecdaebd2b987584883098e119949f9aaf40cb3ad25d';
const sha=data=>createHash('sha256').update(data).digest('hex');
async function check(path){
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(path))hash.update(chunk);
  if(hash.digest('hex')!==digest)throw Error('Unexpected Irodori PDD4 Q8 model');
}
mkdirSync(directory,{recursive:true});
if(!existsSync(model)){
  execFileSync('curl',['-fsSL','--retry','4','--max-time','600','--proto','=https',url,'-o',model+'.part'],{stdio:'inherit'});
  await check(model+'.part');
  renameSync(model+'.part',model);
}else await check(model);

if(sha(readFileSync('assets/voice/teacher-mf-anime/reference.wav'))!=='498432f0267ffd5049d60bc80ff44136c970cace931841ad1049510509ab9502' ||
   sha(readFileSync(source+'/teacher.voice.gguf'))!=='3d80f94ca88ddfd61f0c98adaa78f927922fd5c37f47c6a76cbe3a5a86713041')
  throw Error('Rebuild the teacher voice and update its version first');
mkdirSync(target,{recursive:true});
cpSync('scripts/browser-tts',target,{recursive:true});
for(const name of ['irodori-mt.wasm','teacher.voice.gguf','LICENSE-APACHE-2.0','LICENSE-MIT','MODIFICATIONS.md','pdd4.patch']){
  copyFileSync(source+'/'+name,target+'/'+name);
}
copyFileSync(source+'/irodori-mt.js.txt',target+'/irodori-mt.js');

// Byte ranges in the pinned GGUF, validated against the WebAssembly reader.
// Skip the caption embedding, continuation encoder, reference audio encoder and
// optional decoders. Keep the original GGUF offsets and full 48 kHz decoder.
const ranges=[[0,337062528],[671464224,673287968],[676935456,752798496],
              [828661536,1287865728],[1397147648,1658520352]];
const chunks=[];
const fd=openSync(model,'r');
try{
  for(const [start,end] of ranges){
    for(let offset=start;offset<end;){
      const size=Math.min(end-offset,20*1024*1024);
      const bytes=Buffer.allocUnsafe(size);
      if(readSync(fd,bytes,0,size,offset)!==size)throw Error('Short model read');
      const hash=sha(bytes);
      writeFileSync(target+'/'+hash+'.bin',bytes);
      chunks.push({offset,size,hash});
      offset+=size;
    }
  }
}finally{closeSync(fd);}
writeFileSync(target+'/model.json',JSON.stringify({size:1759757216,chunks}));
console.log('Irodori PDD4, teacher-mf-anime:',chunks.length,'parts,',chunks.reduce((n,c)=>n+c.size,0),'bytes');

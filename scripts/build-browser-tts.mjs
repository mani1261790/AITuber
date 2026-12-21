import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {cpSync, mkdirSync, readFileSync, readdirSync, existsSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';

// Build time only. Classroom text and operator credentials never leave our origin.
const cache = '.data/piper';
const target = 'dist/cloudflare/tts-v1';
const model = 'https://huggingface.co/ayousanz/piper-plus-css10-ja-6lang/resolve/bd0d812d4db9182ecdb907ef074becf9e230c17f/';
mkdirSync(cache, {recursive:true});
mkdirSync(target, {recursive:true});
function download(file,url,hash,folder) {
  const path=join(cache,file);
  const valid=()=>existsSync(path)&&createHash('sha256').update(readFileSync(path)).digest('hex')===hash;
  if(!valid()) execFileSync('curl',['-fsSL','--retry','4','--max-time','240',url,'-o',path]);
  if(!valid()) throw new Error('Unexpected TTS asset: '+file);
  if(folder) {
    mkdirSync(join(cache,folder),{recursive:true});
    execFileSync('tar',['xzf',path,'-C',join(cache,folder)]);
  }
}
download('piper.tgz','https://registry.npmjs.org/piper-plus/-/piper-plus-0.9.1.tgz','4f8f63cdadd4391fc37fec33ae3541aa76326d7a368b5da5a9d6fc1b87cbfafc','.');
download('g2p.tgz','https://registry.npmjs.org/@piper-plus/g2p/-/g2p-0.5.0.tgz','c5f69a9d0cd9bab792bcd2db0014a4c473651db6db5e8e26f7e1bef64a33395b','g2p');
download('ort.tgz','https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.31.1.tgz','bdccdb9fbb9ab537247c0c734e9b1d2b1b338b4f2a09faa58f0dc1cfa27c312c','ort');
download('model.onnx',model+'css10-ja-6lang-fp16.onnx','5ebc51dbf897238523f3df0d6e0f6c93033bc5cda3f8602a8379ebe2a4738c42');
download('model.onnx.json',model+'config.json','3c613dacf139349c20159433559b2e94e6364e9a340d95245f3de6006f453fcc');
download('MODEL.md',model+'README.md','0f80f0446aae49580e085b978db9e39809f95e334100064a95d8df0784efd192');
const ortSource='https://raw.githubusercontent.com/microsoft/onnxruntime/v1.31.1/';
download('ORT-LICENSE.txt',ortSource+'LICENSE','2f07c72751aed99790b8a4869cf2311df85a860b22ded05fa22803587a48922c');
download('ORT-NOTICES.txt',ortSource+'ThirdPartyNotices.txt','143764b952fdb1a7c69ce653bfba74a7744d6a8a573bfb73e235fba356c83de3');
copy('ORT-LICENSE.txt');
copy('ORT-NOTICES.txt');
function copy(from,to=from) {cpSync(join(cache,from),join(target,to),{recursive:true});}
for(const file of ['src','assets','LICENSE.md','THIRD-PARTY-LICENSES.md'])copy('package/'+file,file);
for(const file of ['src','data','LICENSE.md','THIRD_PARTY_LICENSES.md'])copy('g2p/package/'+file,'g2p/'+file);
for(const file of readdirSync(target+'/src',{recursive:true})) if(file.endsWith('.js')){
  const path=join(target,'src',file);
  writeFileSync(path,readFileSync(path,'utf8').replaceAll('"@piper-plus/g2p"','"/tts-v1/g2p/src/index.js"'));
}
for(const file of ['ort.wasm.bundle.min.mjs','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm'])copy('ort/package/dist/'+file,file);
copy('package/dist/rust-wasm/piper_plus_wasm.js','piper_plus_wasm.js');
copy('model.onnx.json');
copy('MODEL.md');
// Workers Static Assets has a 25 MiB per-file limit.
function split(from,name) {
  const bytes=gzipSync(readFileSync(join(cache,from))), size=20*1024*1024;
  for(let i=0;i*size<bytes.length;i++)writeFileSync(join(target,name+i+'.bin'),bytes.subarray(i*size,(i+1)*size));
}
split('package/dist/rust-wasm/piper_plus_wasm_bg.wasm','dict');
split('model.onnx','model');
cpSync('scripts/browser-tts',target,{recursive:true});

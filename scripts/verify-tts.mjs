import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {LocalTts} from '../apps/server/dist/local-tts.js';
import {IrodoriTtsProvider,TEACHER_VOICE,CachedSpeechProvider} from '../packages/providers/dist/index.js';

const local=new LocalTts();
const provider=new IrodoriTtsProvider(local.generate);
const directory='.data/voice-preview/pdd4';
await mkdir(directory,{recursive:true});
const cases=[
  ['greeting','こんにちは。今日は平方完成を一緒に見ていきましょう。'],
  ['math','エックスひく二の二乗、ひく一。この式から、グラフの頂点は、二、コンマ、マイナス一と分かります。'],
  ['biology','ディーエヌエーポリメラーゼは、ファイブプライムからスリープライムの向きへ新しい鎖を伸ばします。'],
  ['vae','ブイエーイーでは、平均をミュー、標準偏差をシグマと書きます。'],
  ['answer','いい質問ですね。では、二をひくのに、なぜ右に動くのでしょうか。'],
  ['resume','ここまで、大丈夫かな？　では、元の式に戻りましょう。'],
  ['long','まず二次関数を頂点形式へ直し、頂点と対称軸を読み取ります。次にディーエヌエー複製では、ヘリカーゼ、プライマーゼ、ディーエヌエーポリメラーゼ、ディーエヌエーリガーゼの順を確認します。最後にブイエーイーの再パラメータ化では、標準正規分布から引いたイプシロンへ確率性を分離し、ミューとシグマへ勾配を流せる理由を説明します。これら三つの例を通して、記号と概念の対応を一つずつ言葉にしてください。']
];
const request=text=>({text,voiceId:TEACHER_VOICE,language:'ja-JP',dictionaryVersion:'preview.v1'});
const signal=AbortSignal.timeout(300000);
const measurements=[];
try{
  for(let round=0;round<(process.argv.includes('--measure')?3:1);round++){
    for(const [name,text] of cases){
      const {audio,durationMs,synthesisMs}=await provider.synthesize(request(text),{signal});
      assert.ok(durationMs>500 && audio.some((byte,i)=>i>44 && byte!==0));
      await writeFile(directory+'/'+name+'.wav',audio);
      const sample={round,name,text,durationMs,synthesisMs:Math.round(synthesisMs),rtf:+(synthesisMs/durationMs).toFixed(3)};
      console.log(name,sample.durationMs,sample.synthesisMs,sample.rtf);
      measurements.push(sample);
    }
  }
  const queue=cases.slice(0,6).map(([,text])=>provider.synthesize(request(text),{signal}));
  assert.equal((await Promise.all(queue)).length,6);
  const cached=new CachedSpeechProvider(provider,directory+'/cache');
  const first=await cached.synthesize(request(cases[0][1]),{signal});
  local.close();
  const replay=await cached.synthesize(request(cases[0][1]),{signal});
  assert.deepEqual(first.audio,replay.audio);
  await writeFile(directory+'/measurements.json',JSON.stringify({model:provider.model,voice:TEACHER_VOICE,measurements},null,2));
  console.log('PASS: 6 queued utterances, cached playback after shutdown.',directory);
}finally{local.close();}

# Irodori PDD4 browser runtime

This directory holds the teacher's encoded reference and a threaded SIMD
WebAssembly build. See [the notices](../../../scripts/browser-tts/NOTICE.txt).
The GGUF model itself is fetched and checked at build time. Never commit it.

Rebuild in a temporary checkout with Emscripten 7.0.5 on PATH and Bash 5.
Start in this repository's root.

```sh
assets="$PWD/assets/voice/irodori-web"
work=$(mktemp -d)
git clone https://github.com/GitHub30/irodori-opus55.git "$work/port"
cd "$work/port"
git checkout --detach c4e158469948e71b38f3c87b8b786f687c30d486
git apply --unidiff-zero "$assets/pdd4.patch"
bash native/wasm/build.sh
cp web/wasm/irodori-mt.js "$assets/irodori-mt.js.txt"
cp web/wasm/irodori-mt.wasm "$assets/irodori-mt.wasm"
```

The patch adds the four cosine sampling steps, selects each step's 32 output
channels per frame and disables classifier-free guidance for PDD. It retains
the full 48 kHz codec. Only the threaded build is deployed.

The committed teacher.voice.gguf was produced on Apple Silicon by
`pnpm configure:tts` from the adjacent teacher-mf-anime/reference.wav.
The browser reads the verified 536 × 32 latent at offset 640. If replacing
the reference, recheck its hash, layout and duration, update both validators,
and change the cache/profile and protocol versions. Check the result by ear.

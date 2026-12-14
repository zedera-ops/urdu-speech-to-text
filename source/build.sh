#!/bin/bash
set -e
cd "$(dirname "$0")"
VER=1.3.1
rm -rf dist && mkdir -p dist
NM=node_modules
for T in extension web; do
  D=dist/urdu-stt-$T
  mkdir -p $D/lib $D/fonts $D/icons
  cp src/app/{index.html,styles.css,app.js,worker.js,recorder-worklet.js} $D/
  cp $NM/@huggingface/transformers/dist/transformers.js $D/lib/
  # Rename one unused class name that GitHub's secret scanner mistakes for an API key (approved by SAJ)
  sed -i 's/Mistral3ForConditionalGeneration/Mistral3_ForConditionalGeneration/g' $D/lib/transformers.js
  cp $NM/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.{mjs,wasm} $D/lib/
  cp $NM/@fontsource/noto-nastaliq-urdu/files/noto-nastaliq-urdu-arabic-400-normal.woff2 $D/fonts/
  cp $NM/@huggingface/transformers/LICENSE $D/lib/LICENSE-transformers.txt 2>/dev/null || true
  cp $NM/onnxruntime-web/LICENSE $D/lib/LICENSE-onnxruntime.txt 2>/dev/null || true
done
E=dist/urdu-stt-extension
cp src/extension/{manifest.json,background.js} $E/
cp src/icons/icon-{16,48,128}.png $E/icons/
W=dist/urdu-stt-web
cp src/pwa/{manifest.webmanifest,register-sw.js} $W/
cp src/icons/icon-{48,192,512}.png $W/icons/
python3 - "$W" "$VER" <<'PY'
import sys,os,json,hashlib
W,VER=sys.argv[1],sys.argv[2]
p=os.path.join(W,'index.html'); s=open(p).read()
s=s.replace('<!--PWA-HEAD-->','<link rel="manifest" href="manifest.webmanifest">\n<link rel="apple-touch-icon" href="icons/icon-192.png">\n<meta name="mobile-web-app-capable" content="yes">\n<meta name="apple-mobile-web-app-capable" content="yes">\n<script src="register-sw.js"></script>')
open(p,'w').write(s)
files=['./']+sorted('./'+os.path.relpath(os.path.join(r,f),W) for r,_,fs in os.walk(W) for f in fs if not f.startswith('LICENSE'))
h=hashlib.sha1(b''.join(open(os.path.join(W,f),'rb').read() for f in files[1:])).hexdigest()[:8]
sw=open('src/pwa/sw.js').read().replace('__VERSION__',VER+'-'+h).replace('__ASSETS__',json.dumps(files+['./sw.js'][:0],indent=1))
open(os.path.join(W,'sw.js'),'w').write(sw)
PY
sed -i 's#<!--PWA-HEAD-->##' $E/index.html
cp INSTALL.md dist/ 2>/dev/null || true
(cd dist && rm -f *.zip && zip -qr urdu-stt-extension.zip urdu-stt-extension && zip -qr urdu-stt-web.zip urdu-stt-web)
ls -la dist

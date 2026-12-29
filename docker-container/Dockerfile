FROM node:22-trixie-slim@sha256:b26b04c123d9ff8ab646ceb18b9d75a1173acf64b9a401094b906d27b29338d4 AS tools
ENV NODE_ENV=production HOME=/data
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates ffmpeg python3 python3-venv tini \
 && python3 -m venv /opt/tools && /opt/tools/bin/pip install --no-cache-dir 'yt-dlp[default]' \
 && rm -rf /var/lib/apt/lists/* && mkdir -p /data /app /tools \
 && ln -s /usr/bin/ffmpeg /tools/ffmpeg.exe && ln -s /usr/bin/ffprobe /tools/ffprobe.exe && chown node:node /data
FROM tools AS app
WORKDIR /app
RUN dd if=/dev/zero bs=16000 count=12 2>/dev/null | ffmpeg -v error -nostdin -f s16le -ar 8000 -ac 1 -i pipe:0 -f wav /app/silent-check.wav
COPY docker-container/apple-check.html docker-container/apple-check.css ./
COPY discovery-demo/windows/radio.cjs discovery-demo/windows/zip-archive.cjs discovery-demo/windows/bridge.cjs discovery-demo/windows/downloads.cjs discovery-demo/windows/yt-cookies.cjs discovery-demo/windows/hosts.cjs discovery-demo/windows/metered.cjs discovery-demo/windows/streams.cjs discovery-demo/windows/jplay-fallback.cjs discovery-demo/windows/hls.cjs discovery-demo/windows/sc-hls.cjs ./
COPY docker-container/guard/sitecustomize.py ./guard/sitecustomize.py
COPY docker-container/resolve-public.py ./
COPY docker-container/*.cjs docker-container/*.js ./
COPY docker-container/.geo/city.mmdb ./.geo/city.mmdb
COPY docker-container/.geo/node_modules/mmdb-lib ./.geo/node_modules/mmdb-lib
RUN test -s ./music-data.dist.cjs && test -s ./engine.dist.cjs || (echo 'Run node docker-container/build-engine.cjs before building the image.' >&2 && exit 1)
COPY discovery-demo/.data/models/model_epoch_36.onnx* ./web/models/
COPY discovery-demo/.data/models/whisper-tiny.en/ ./web/models/whisper-tiny.en/
COPY discovery-demo/web/dist ./web
USER node
EXPOSE 4546
HEALTHCHECK --interval=30s --timeout=5s --start-period=8s CMD ["node","-e","fetch('http://127.0.0.1:4546/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/usr/bin/tini","--"]
CMD ["node","server.cjs"]

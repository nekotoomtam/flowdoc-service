ARG SERVICE_IMAGE=flowdoc-service:local
FROM ${SERVICE_IMAGE} AS renderer-files
ARG CORE_SHA256
LABEL org.flowdoc.preview.core-sha256=${CORE_SHA256}
USER root
# The Editor runtime uses /candidate for the Service that supplies its Core.
RUN test -e /candidate || ln -s /app /candidate
COPY renderer /app/preview/

FROM renderer-files AS workspace
RUN node -e "const f=require('node:fs'); const load=p=>JSON.parse(f.readFileSync(p)); if(load('/app/vendor/manifest.json').sha256!==load('/app/preview/vendor.json').sha256) process.exit(1)"
COPY workspace-web /app/workspace/web/
COPY editor-dist /app/workspace/editor/
# Workspace reads allocate large, short-lived PostgreSQL and JSON buffers.
# Let glibc release 64 KiB read buffers and limit per-thread arena retention.
ENV MALLOC_MMAP_THRESHOLD_=65536 \
    MALLOC_ARENA_MAX=2 \
    FLOWDOC_HTTP_SURFACE=workspace \
    FLOWDOC_COMPANY_PREVIEW_WORKER=/app/preview/preview-worker.mjs \
    FLOWDOC_WORKSPACE_WEB_ROOT=/app/workspace/web \
    FLOWDOC_WORKSPACE_EDITOR_DIST=/app/workspace/editor
USER 10001:10001
# Moderate V8 growth in the API only. Leave the renderer's own flags intact.
ENTRYPOINT ["node","--max-semi-space-size=8","--heap-growing-percent=30","/app/dist/server.js"]
CMD []

FROM renderer-files AS worker
COPY core.tgz vendor.json /preview-build/
COPY vendor.json /app/vendor/manifest.json
RUN node -e "const f=require('node:fs'), c=require('node:crypto'), p='/preview-build/'; if(c.createHash('sha256').update(f.readFileSync(p+'core.tgz')).digest('hex')!==JSON.parse(f.readFileSync(p+'vendor.json')).sha256)process.exit(1)" && mkdir /preview-build/core && tar -xzf /preview-build/core.tgz -C /preview-build/core --strip-components=1 && mv /app/node_modules/@flowdoc/core /preview-build/original-core && mv /preview-build/core /app/node_modules/@flowdoc/core
USER 10001:10001
ENTRYPOINT ["node","/app/preview/preview-worker.mjs"]
CMD []

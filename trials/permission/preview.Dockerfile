ARG SERVICE_IMAGE=flowdoc-service:local
FROM ${SERVICE_IMAGE}
ARG CORE_SHA256
LABEL org.flowdoc.preview.core-sha256=${CORE_SHA256}
USER root
# The Editor runtime uses /candidate for the Service that supplies its Core.
RUN test -e /candidate || ln -s /app /candidate
COPY core.tgz vendor.json /preview-build/
COPY vendor.json /app/vendor/manifest.json
RUN node -e "const f=require('node:fs'), c=require('node:crypto'), p='/preview-build/'; if(c.createHash('sha256').update(f.readFileSync(p+'core.tgz')).digest('hex')!==JSON.parse(f.readFileSync(p+'vendor.json')).sha256)process.exit(1)" && mkdir /preview-build/core && tar -xzf /preview-build/core.tgz -C /preview-build/core --strip-components=1 && mv /app/node_modules/@flowdoc/core /preview-build/original-core && mv /preview-build/core /app/node_modules/@flowdoc/core
COPY renderer /app/preview/
USER 10001:10001
ENTRYPOINT ["node","/app/preview/preview-worker.mjs"]
CMD []

# syntax=docker/dockerfile:1
# Packages the Settle server and an upstream Settle release ZIP (the built site)
# into one image that serves the site and /api on one port. Build context: the
# directory container/server/make-context.sh assembles (container/README.md).
# The ZIP is unpacked on the build platform, so an ARM64 image needs no
# emulation.
FROM --platform=$BUILDPLATFORM alpine:3.22 AS site
COPY settle.zip /tmp/settle.zip
RUN mkdir /site && unzip -q /tmp/settle.zip -d /site \
 && test -f /site/index.html \
 && test -f /site/THIRD_PARTY_NOTICES.md \
 && test -d /site/vendor/licenses \
 && test -f /site/vendor/paddle/det.onnx \
 && test -f /site/vendor/paddle/rec.onnx \
 && test -f /site/vendor/ort/ort-wasm-simd-threaded.wasm \
 && chmod -R a+rX /site

# The Node major of app/.nvmrc. Node runs the TypeScript sources directly; the
# one runtime dependency, pg, is installed from the lock file.
FROM node:24-alpine3.22
ARG SETTLE_VERSION=unknown
ARG SOURCE_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/RodrigoFAbreu/project-Settle" \
      org.opencontainers.image.title="Settle server" \
      org.opencontainers.image.version="${SETTLE_VERSION}" \
      org.opencontainers.image.revision="${SOURCE_REVISION}"
WORKDIR /app
# Same layout as the repository, so the server's relative imports of
# ../../shared/src/ resolve unchanged. shared/ has no package file of its own,
# so /app/package.json makes Node read its .ts files as modules.
RUN printf '{"type":"module"}\n' > /app/package.json
COPY server/package.json server/package-lock.json /app/server/
RUN cd /app/server && npm ci --omit=dev --ignore-scripts
COPY server/src /app/server/src
COPY shared/src /app/shared/src
COPY --from=site /site /app/site
# Fail the build, not the first request that needs shared/. Node 24 can detect
# module syntax without the package file, so the import alone would not catch
# a missing /app/package.json: assert it explicitly too.
RUN test -f /app/package.json \
 && cd /app/server \
 && node --input-type=module -e "await import('../shared/src/money.ts')" \
 && node --input-type=module -e "await import('pg')" \
 && node --input-type=module -e "await import('./src/db/pool.ts')" \
 && chmod -R a+rX /app
ENV PORT=8080 \
    SITE_DIR=/app/site \
    SETTLE_VERSION=${SETTLE_VERSION}
USER 1000:1000
EXPOSE 8080
WORKDIR /app/server
CMD ["node", "src/main.ts"]

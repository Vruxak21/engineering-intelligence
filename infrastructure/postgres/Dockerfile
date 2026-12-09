# syntax=docker/dockerfile:1
FROM golang:1.27.5-alpine3.25@sha256:373193bcdbf03ded14f4fce730caddd5fd877bebf719d7829c50a75589e45c8d AS gosu-builder

ARG GOSU_COMMIT=29b939aa5bd4dc588af765b8248f6e39150d2565

RUN apk add --no-cache git \
    && git clone --filter=blob:none https://github.com/tianon/gosu.git /src/gosu \
    && cd /src/gosu \
    && git checkout --detach "${GOSU_COMMIT}" \
    && CGO_ENABLED=0 go build -trimpath -ldflags '-s -w' -o /out/gosu .

FROM postgres:17-alpine@sha256:cc4e2396139bef278ab10859a6c70354cdf388d845381a01ca0aadce12f104c0 AS pgvector-builder

ARG PGVECTOR_COMMIT=5ffa949c3f286ec8fe3b37ec4c17dd24d2522afc

RUN apk add --no-cache git build-base \
    && git clone --filter=blob:none https://github.com/pgvector/pgvector.git /src/pgvector \
    && cd /src/pgvector \
    && git checkout --detach "${PGVECTOR_COMMIT}" \
    && make clean \
    && make with_llvm=no PG_CPPFLAGS="-DFLT16_MAX=__FLT16_MAX__" \
    && make install with_llvm=no DESTDIR=/ext

FROM postgres:17-alpine@sha256:cc4e2396139bef278ab10859a6c70354cdf388d845381a01ca0aadce12f104c0

RUN apk upgrade --no-cache

COPY --from=gosu-builder --chmod=0755 /out/gosu /usr/local/bin/gosu
COPY --from=pgvector-builder /ext/usr/local/lib/postgresql/ /usr/local/lib/postgresql/
COPY --from=pgvector-builder /ext/usr/local/share/postgresql/extension/ /usr/local/share/postgresql/extension/

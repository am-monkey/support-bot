# redis:8-alpine plus the Alpine security fixes the upstream image lags behind
# on (openssl). Major pinned to 8 so the data in ./redis/data stays readable.
FROM redis:8-alpine
RUN apk upgrade --no-cache

# syntax=docker/dockerfile:1
FROM node:24-alpine
WORKDIR /app
RUN --mount=type=secret,id=upkeep_ca,required=false \
  { cat /etc/ssl/certs/ca-certificates.crt 2>/dev/null || true; } > /usr/local/share/node-ca.pem \
  && if [ -s /run/secrets/upkeep_ca ]; then cat /run/secrets/upkeep_ca >> /usr/local/share/node-ca.pem; fi
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/node-ca.pem
COPY package.json package-lock.json ./
COPY vendor ./vendor
RUN npm ci --no-audit --no-fund
COPY . .
RUN npx tsc -p tsconfig.json
ENV NODE_ENV=production
USER node

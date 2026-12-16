# syntax=docker/dockerfile:1
FROM node:24-alpine
WORKDIR /app
RUN --mount=type=secret,id=extra_ca,required=false \
  { cat /etc/ssl/certs/ca-certificates.crt 2>/dev/null || true; } > /usr/local/share/node-ca.pem \
  && if [ -s /run/secrets/extra_ca ]; then cat /run/secrets/extra_ca >> /usr/local/share/node-ca.pem; fi
ENV NODE_EXTRA_CA_CERTS=/usr/local/share/node-ca.pem
COPY package.json ./
COPY vendor ./vendor
RUN npm install --no-audit --no-fund
COPY . .
RUN npx tsc -p tsconfig.json
ENV NODE_ENV=production
USER node

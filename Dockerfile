FROM node:22-alpine
WORKDIR /app
ENV TZ=America/Sao_Paulo NODE_ENV=production
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force
COPY src ./src
COPY scripts ./scripts
COPY config.yaml ./config.yaml
VOLUME ["/app/data"]
CMD ["node", "src/index.js"]

FROM node:24-bookworm-slim AS frontend
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html tsconfig.json vite.config.ts ./
COPY src ./src
COPY public ./public
# vite.config.ts 从这里读取 Android 外壳版本，注入移动页用于安装包更新提示。
COPY mobile/android/app/build.gradle ./mobile/android/app/build.gradle
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3002 LAGENT_DATA_DIR=/app/data
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright
# 国内部署：Debian 源与 Playwright 浏览器改用国内镜像，避免构建时长时间超时。
RUN sed -i 's|deb.debian.org|mirrors.cloud.tencent.com|g' /etc/apt/sources.list.d/debian.sources 2>/dev/null || true
ENV PLAYWRIGHT_DOWNLOAD_HOST=https://cdn.npmmirror.com/binaries/playwright
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
# DeepSeek Harness 的 ACP 适配器，供云端指挥台直接驱动。
# dsh-acp 用官方源：npmmirror 同步新发布的 @aws-sdk 子包有延迟，曾让镜像重建直接失败。
RUN npm i -g dsh-acp --registry=https://registry.npmjs.org && npm cache clean --force
RUN apt-get -o Acquire::ForceIPv4=true update && apt-get -o Acquire::ForceIPv4=true install -y --no-install-recommends python3 fonts-noto-cjk git \
    && npx playwright install --with-deps chromium \
    && chmod -R a+rX /opt/playwright \
    && rm -rf /var/lib/apt/lists/*
COPY --chown=node:node server ./server
COPY --from=frontend --chown=node:node /app/dist ./dist
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 3002
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 CMD node -e "const r=require('node:http').get('http://127.0.0.1:3002/api/health',{headers:{host:new URL(process.env.PUBLIC_URL).host}},s=>{s.resume();if(s.statusCode!==200)process.exit(1)});r.on('error',()=>process.exit(1));r.setTimeout(4000,()=>r.destroy())"
CMD ["node", "server/cloud-index.js"]

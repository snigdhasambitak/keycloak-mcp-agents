FROM node:26-alpine
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
RUN npm ci --omit=dev
COPY server ./server
USER node
EXPOSE 3000
CMD ["node", "server/server.ts"]

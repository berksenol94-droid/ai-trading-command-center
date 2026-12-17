FROM node:22-alpine AS build
WORKDIR /app
COPY package.json ./
RUN npm install
COPY . .
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force
COPY --from=build /app/server ./server
COPY --from=build /app/worker ./worker
COPY --from=build /app/dist ./dist
EXPOSE 3000
CMD ["node", "server/index.js"]

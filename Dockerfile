FROM node:20-alpine

WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY app.js gtfsData.js gtfsUpdater.js downloadManager.js fileManager.js configLoader.js ./
COPY config ./config
COPY . .

EXPOSE 3000
CMD ["node", "app.js"]

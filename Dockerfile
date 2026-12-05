FROM node:20-alpine

WORKDIR /app
COPY package*.json ./
RUN apk add --no-cache --virtual .build-deps python3 make g++ \
    && npm ci --omit=dev \
    && apk del .build-deps
COPY app.js gtfsData.js gtfsUpdater.js downloadManager.js fileManager.js configLoader.js ./
COPY config ./config
COPY . .

EXPOSE 3000
CMD ["node", "app.js"]

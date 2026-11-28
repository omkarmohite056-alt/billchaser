FROM node:22-slim
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
RUN mkdir -p /data
ENV DB_PATH=/data/data.db
EXPOSE 3000
CMD ["node","server.js"]

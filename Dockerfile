FROM node:24.4.1-alpine
RUN apk add --no-cache m4
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY model ./model
COPY public ./public
COPY src ./src
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "src/server.mjs", "serve"]

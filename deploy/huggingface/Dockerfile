# Hugging Face Spaces build: pulls the app straight from the public GitHub repo.
FROM node:22-slim
WORKDIR /app
ADD https://codeload.github.com/amarabdulrehman/ajaia-docs/tar.gz/refs/heads/main /tmp/src.tgz
RUN tar -xzf /tmp/src.tgz --strip-components=1 -C /app && rm /tmp/src.tgz && chown -R node:node /app
ENV NODE_ENV=production PORT=7860 DB_PATH=/tmp/data.sqlite
USER node
EXPOSE 7860
CMD ["node", "server.js"]

FROM node:24.24.0-slim
ENV NODE_ENV=production
WORKDIR /app
COPY server.mjs snapshot.mjs ./
# /data is where the SQLite file lives. The node user (uid 1000) owns it.
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]

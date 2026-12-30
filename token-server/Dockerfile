FROM node:24-alpine AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV TOKEN_SERVER_HOST=0.0.0.0
ENV TOKEN_SERVER_PORT=3001

COPY --chown=node:node package.json server.mjs ./

USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.TOKEN_SERVER_PORT || 3001) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.mjs"]

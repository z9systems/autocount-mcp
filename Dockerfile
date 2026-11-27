# Runs the AutoCount Cloud Accounting MCP server over stdio.
# docker run -i --rm -e AUTOCOUNT_ACCOUNT_BOOK_ID=... -e AUTOCOUNT_KEY_ID=... -e AUTOCOUNT_API_KEY=... autocount-mcp
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY src ./src
ENTRYPOINT ["node", "src/index.js"]

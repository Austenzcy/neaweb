import http from 'node:http';
import { createApp } from './app.mjs';

process.umask(0o077);
const app = createApp();
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
const expectedHost = new URL(app.origin).host;
const trustProxy = process.env.TRUST_PROXY === 'true';
const server = http.createServer(async (req, res) => {
  try {
    if (req.headers.host !== expectedHost || !req.url.startsWith('/') || req.url.startsWith('//')) {
      res.writeHead(400); res.end('Invalid host'); return;
    }
    const chunks = []; let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8 * 1024 * 1024) { res.writeHead(413); res.end('Request too large'); req.destroy(); return; }
      chunks.push(chunk);
    }
    const request = new Request(new URL(req.url, app.origin), { method: req.method, headers: req.headers,
      ...(chunks.length && !['GET','HEAD'].includes(req.method) ? { body: Buffer.concat(chunks) } : {}) });
    const response = await app.handle(request, { ip: trustProxy ? String(req.headers['x-real-ip'] || req.socket.remoteAddress) : req.socket.remoteAddress });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error('HTTP request failed:', error.name);
    if (!res.headersSent) res.writeHead(500);
    res.end('Internal server error');
  }
});
server.requestTimeout = 30000;
server.headersTimeout = 10000;
server.maxHeadersCount = 60;
server.on('error', error => {
  console.error(`Unable to start website: ${error.code || error.message}`);
  app.close(); process.exitCode = 1;
});
server.listen(port, host, () => console.log(`NEA website ready: ${app.origin} (listening on ${host}:${port})`));
for (const signal of ['SIGTERM','SIGINT']) process.on(signal, () => server.close(() => { app.close(); process.exit(0); }));

/* global console, fetch, process */
// Local-only email capture for testing academy emails without a real provider.
// Accepts the Resend-compatible POST the Edge Functions send (EMAIL_PROVIDER_URL),
// stores each message as JSON, and (optionally) forwards it to a local Mailpit
// inbox so it can be read in a browser. It never sends real email.
//
//   node scripts/local-email-capture.mjs --port 8787 --out ../academy-ops-local/captured-emails \
//     [--mailpit http://127.0.0.1:54324]
//
// Point the functions at it with EMAIL_PROVIDER_URL=http://host.docker.internal:8787/emails
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const args = new Map(process.argv.slice(2).reduce((pairs, value, index, list) => (value.startsWith('--') ? [...pairs, [value.slice(2), list[index + 1]]] : pairs), []));
const port = Number(args.get('port') || 8787);
const outDir = path.resolve(args.get('out') || 'captured-emails');
const mailpit = args.get('mailpit') || '';
const failNext = { count: Number(args.get('fail-first') || 0) };
fs.mkdirSync(outDir, { recursive: true });
const seenKeys = new Map();

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200).end('ok');
    return;
  }
  if (req.method !== 'POST') {
    res.writeHead(405).end();
    return;
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', async () => {
    try {
      const message = JSON.parse(body || '{}');
      const key = req.headers['idempotency-key'] || '';
      if (failNext.count > 0) {
        failNext.count -= 1;
        res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: 'Simulated provider outage' }));
        return;
      }
      // Like Resend: the same idempotency key returns the first message id.
      if (key && seenKeys.has(key)) {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: seenKeys.get(key), duplicate: true }));
        return;
      }
      const id = `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      if (key) seenKeys.set(key, id);
      fs.writeFileSync(path.join(outDir, `${id}.json`), JSON.stringify({ id, idempotencyKey: key, receivedAt: new Date().toISOString(), ...message }, null, 2));
      if (mailpit) {
        await fetch(`${mailpit}/api/v1/send`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            From: { Email: String(message.from || 'academy@localhost').replace(/^.*<|>$/g, '') },
            To: (message.to || []).map((email) => ({ Email: email })),
            Subject: message.subject,
            Text: message.text,
            HTML: message.html,
          }),
        }).catch((error) => console.error('Mailpit forward failed:', error.message));
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
    } catch (error) {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: error.message }));
    }
  });
});

server.listen(port, '0.0.0.0', () => console.log(`Local email capture listening on ${port}, writing to ${outDir}`));

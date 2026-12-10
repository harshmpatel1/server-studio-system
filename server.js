import express from 'express';
import { buildSchema, graphql, GraphQLError } from 'graphql';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, 'data'));
const statePath = path.join(dataDir, 'state.json');
const host = process.env.BIND_HOST || '127.0.0.1';
const token = process.env.ADMIN_TOKEN;
if (!['127.0.0.1', '::1'].includes(host) && !token) {
  throw new Error('Set ADMIN_TOKEN before binding to a network interface.');
}

const schema = buildSchema(readFileSync(path.join(root, 'schema.graphql'), 'utf8'));
const now = () => new Date().toISOString();

function save(state) {
  const tempPath = path.join(dataDir, '.state-' + randomUUID());
  writeFileSync(tempPath, JSON.stringify(state, null, 2), { mode: 0o600 });
  renameSync(tempPath, statePath);
}

mkdirSync(dataDir, { recursive: true });
let state;
try {
  state = JSON.parse(readFileSync(statePath, 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  const servers = process.env.SEED_DEMO === '1' ? [
    ['api-primary', 'api-primary.example.test', 'PRODUCTION', 'ONLINE'],
    ['db-replica', 'db-replica.example.test', 'PRODUCTION', 'ONLINE'],
    ['build-worker', 'build-worker.example.test', 'DEVELOPMENT', 'DEGRADED'],
    ['web-preview', 'web-preview.example.test', 'STAGING', 'OFFLINE']
  ].map(([name, address, environment, status]) => ({
    id: randomUUID(), name, address, environment, status, updatedAt: now()
  })) : [];
  state = { servers, activity: [] };
  save(state);
}

function commit(servers, action, serverName) {
  const event = { id: randomUUID(), action, serverName, at: now() };
  const next = { servers, activity: [event, ...state.activity].slice(0, 100) };
  save(next);
  state = next;
}

function getServer(id) {
  const server = state.servers.find(item => item.id === id);
  if (!server) throw new GraphQLError('Server record not found.');
  return server;
}

function normalize(input, id) {
  const name = input.name.trim();
  const address = input.address.trim();
  if (!name || name.length > 60 || !address || address.length > 255 || /\s/.test(address)) {
    throw new GraphQLError('Enter a name up to 60 characters and an address up to 255 characters without spaces.');
  }
  if (state.servers.some(item => item.id !== id && item.name.toLowerCase() === name.toLowerCase())) {
    throw new GraphQLError('A server with that name already exists.');
  }
  return { ...input, name, address, updatedAt: now() };
}

function cpuTotals() {
  return os.cpus().reduce(({ idle, total }, { times }) => ({
    idle: idle + times.idle,
    total: total + Object.values(times).reduce((sum, time) => sum + time, 0)
  }), { idle: 0, total: 0 });
}

let previous = cpuTotals();
let cpu = 0;
setInterval(() => {
  const current = cpuTotals();
  const elapsed = current.total - previous.total;
  if (elapsed > 0) {
    cpu = Math.max(0, Math.min(100, Math.round(100 * (1 - (current.idle - previous.idle) / elapsed))));
  }
  previous = current;
}, 1000).unref();

const rootValue = {
  servers: () => state.servers,
  activity: () => state.activity,
  hostMetrics: () => ({
    hostname: os.hostname(), cpu,
    memory: Math.round(100 * (1 - os.freemem() / os.totalmem())),
    uptimeSeconds: os.uptime()
  }),
  addServer({ input }) {
    const server = { id: randomUUID(), ...normalize(input) };
    commit([...state.servers, server], 'Added', server.name);
    return server;
  },
  updateServer({ id, input }) {
    getServer(id);
    const server = { id, ...normalize(input, id) };
    commit(state.servers.map(item => item.id === id ? server : item), 'Updated', server.name);
    return server;
  },
  removeServer({ id }) {
    const server = getServer(id);
    commit(state.servers.filter(item => item.id !== id), 'Removed', server.name);
    return id;
  }
};

const app = express();
app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff'
  });
  next();
});
app.post('/graphql', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!token && !['localhost', '127.0.0.1', '[::1]'].includes(req.hostname)) {
    return res.status(403).json({ errors: [{ message: 'Use the loopback dashboard address.' }] });
  }
  if (!req.is('application/json')) return res.status(415).json({ errors: [{ message: 'Use application/json.' }] });
  if (token) {
    const supplied = Buffer.from(req.get('authorization') || '');
    const expected = Buffer.from('Bearer ' + token);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      return res.status(401).json({ errors: [{ message: 'Enter a valid admin token.' }] });
    }
  }
  next();
}, express.json({ limit: '12kb' }), async (req, res) => {
  const { query, variables, operationName } = req.body || {};
  if (typeof query !== 'string' || !query.trim() || query.length > 4000) {
    return res.status(400).json({ errors: [{ message: 'Provide a GraphQL query up to 4,000 characters.' }] });
  }
  const result = await graphql({ schema, source: query, rootValue, variableValues: variables, operationName });
  if (result.errors) {
    result.errors = result.errors.map(error => {
      if (!error.originalError || error.originalError instanceof GraphQLError) return error;
      console.error(error.originalError);
      return { message: 'The operation could not be completed.', path: error.path };
    });
  }
  res.json(result);
});
app.use(express.static(path.join(root, 'public')));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = [400, 413].includes(error.status) ? error.status : 500;
  res.status(status).json({ errors: [{ message: status === 413 ? 'Request is too large.' : 'Unable to process request.' }] });
});

const listener = app.listen(Number(process.env.PORT || 3000), host, () => {
  const displayHost = host.includes(':') ? '[' + host + ']' : host;
  console.log('Server Console running at http://' + displayHost + ':' + listener.address().port);
});

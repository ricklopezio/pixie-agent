import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse } from 'dotenv';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { ListToolsRequestSchema, CallToolRequestSchema } from '@modelcontextprotocol/sdk/types.js';
// Keep the installation token in the existing protected .env, out of Codex configuration and argv.
const env = parse(readFileSync(resolve(import.meta.dirname, '../.env')));
const token = env.GATEWAY_CLIENT_TOKEN;
if (!token) throw new Error('Pixie client credential is missing');
const url = new URL(process.argv[2] ?? 'http://127.0.0.1:4180/mcp');
if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname))) throw new Error('Use HTTPS or a loopback endpoint');
const client = new Client({ name: 'codex-pixie-bridge', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization: `Bearer ${token}`, 'ngrok-skip-browser-warning': 'true' } } }));
const server = new Server({ name: 'pixie-personal-local', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async request => client.listTools(request.params));
server.setRequestHandler(CallToolRequestSchema, async request => client.callTool(request.params));
await server.connect(new StdioServerTransport());
let closing = false;
async function close() { if (closing) return; closing = true; await client.close(); await server.close(); }
process.stdin.on('end', () => { void close(); });
process.on('SIGINT', () => { void close(); });
process.on('SIGTERM', () => { void close(); });

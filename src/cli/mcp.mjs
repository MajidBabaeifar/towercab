// @ts-check
// `tcb mcp`: the MCP tools beside each agent (AGT-7). One runs as long as its agent does, so it loads
// only what it needs (AGT-15).

import { askServer, runCommand } from './ask-server.mjs';

/** @param {object} msg */
const send = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

await runCommand(async () => {
  let buf = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    buf += chunk;
    let i = buf.indexOf('\n');
    while (i >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      i = buf.indexOf('\n');
      if (!line) continue;
      const { id, method, params } = /** @type {{ id?: unknown, method: string, params?: Record<string, unknown> }} */ (JSON.parse(line));
      if (id === undefined) continue;
      if (method === 'initialize') send({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'tcb', version: '0.1.0' } } });
      else if (method === 'tools/list') {
        const tools = /** @type {{ name: string, description: string, properties: object, required?: string[] }[]} */ (await askServer('GET', '/api/agent/tools'));
        send({ id, result: { tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: { type: 'object', properties: t.properties, required: t.required ?? [] } })) } });
      } else if (method === 'tools/call') {
        const res = await askServer('POST', `/api/agent/${String(params?.name)}`, params?.arguments ?? {});
        const isError = typeof res === 'object' && res !== null && 'error' in res;
        send({ id, result: { content: [{ type: 'text', text: JSON.stringify(res, null, 2) }], isError } });
      } else if (method === 'ping') send({ id, result: {} });
      else send({ id, error: { code: -32601, message: `unknown method ${method}` } });
    }
  }
});

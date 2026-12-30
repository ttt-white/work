// Explicitly loaded for one conversation; no user configuration is changed.
export default function register(pi) {
  const definitions = JSON.parse(process.env.WORK_PLUGIN_MCP_TOOLS || '[]');
  for (const tool of definitions)
    pi.registerTool({
      name: tool.name,
      label: '插件 · ' + tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
      async execute(id, params, signal) {
        const response = await fetch(process.env.WORK_PLUGIN_MCP_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.WORK_PLUGIN_MCP_TOKEN },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: id || 1,
            method: 'tools/call',
            params: { name: tool.name, arguments: params },
          }),
          signal,
        });
        if (!response.ok) throw Error('插件 MCP 已关闭或本轮对话已结束');
        const reply = await response.json();
        if (reply.error) throw Error(reply.error.message);
        return { ...reply.result, details: {} };
      },
    });
}

// Loaded explicitly for a single Work turn. The executable and identity are
// supplied by the desktop process. No shell is involved in command dispatch.
import { execFile } from 'node:child_process';

export default function register(pi) {
  pi.registerTool({
    name: 'work_orchestration',
    label: '编排命令',
    description: '执行本轮 work orchestration 命令。args 从子命令开始，例如 ["task-list", "--ready", "--brief"]。',
    parameters: {
      type: 'object',
      properties: { args: { type: 'array', items: { type: 'string' }, minItems: 1 } },
      required: ['args'],
      additionalProperties: false,
    },
    async execute(_id, params, signal) {
      const text = await new Promise((resolve, reject) => {
        const child = execFile(
          process.env.WORK_CLI_COMMAND,
          ['orchestration', '--tool'],
          { signal, timeout: 65000 },
          (err, out, failure) => {
            if (err) reject(new Error(failure.trim() || '无法执行编排命令'));
            else resolve(out.trim());
          },
        );
        child.stdin.on('error', reject);
        child.stdin.end(JSON.stringify(params));
      });
      return { content: [{ type: 'text', text }], details: {} };
    },
  });
}

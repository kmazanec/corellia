/** A model provider that answers from a script, for suites that run real jobs through the live engine. */

export interface ModelCall {
  key: string;
  body: string;
}

/** Says when the work is done, builds one file, runs `command` in its shell on the way, pushes, and opens a PR. Every request is added to `calls`. */
export function scriptedModel(calls: ModelCall[], command: string): typeof fetch {
  return (async (_url: unknown, init: RequestInit) => {
    const body = String(init.body);
    calls.push({ key: (init.headers as Record<string, string>)['Authorization'] ?? '', body });
    return new Response(JSON.stringify(completion(body, command)));
  }) as typeof fetch;
}

/** The provider's whole answer to one request body. */
export function completion(body: string, command: string): Record<string, unknown> {
  return { choices: [{ message: reply(body, command), finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } };
}

function reply(body: string, command: string): Record<string, unknown> {
  const request = JSON.parse(body) as {
    messages: Array<{ role: string }>;
    tools?: Array<{ function: { name: string } }>;
    response_format?: { json_schema?: { name: string } };
  };
  const schema = request.response_format?.json_schema?.name;
  const tools = (request.tools ?? []).map((t) => t.function.name);
  const turn = request.messages.filter((m) => m.role === 'tool').length;
  if (tools.includes('push_branch')) {
    return [call('push_branch'), call('open_pr', { title: 'Add a feature', body: 'It adds a feature.' })][turn] ?? { content: 'Opened the PR.' };
  }
  if (tools.includes('run_command')) {
    return (
      [call('run_command', { command }), call('write_file', { path: 'src/feature.ts', content: 'export const x = 1;\n' })][turn] ?? {
        content: '```src/feature.ts\nexport const x = 1;\n```',
      }
    );
  }
  if (schema === 'decision') return { content: JSON.stringify({ kind: 'split', children: CHILDREN }) };
  if (schema === 'verdict') return { content: JSON.stringify({ pass: true, findings: [] }) };
  return { content: JSON.stringify({ criteria: [{ id: 'feature', claim: 'the feature exists', check: { file: 'src/feature.ts' } }] }) };
}

const CHILDREN = [
  { localId: 'criteria', type: 'author-acceptance-criteria', title: 'Say when it is done', spec: {}, dependsOn: [], scope: ['src/'], budgetShare: 0.2 },
  { localId: 'build', type: 'implement', title: 'Add the retry limit', spec: {}, dependsOn: ['criteria'], scope: ['src/'], budgetShare: 0.4 },
  { localId: 'ship', type: 'open-pr', title: 'Open the PR', spec: {}, dependsOn: ['build'], scope: ['src/'], budgetShare: 0.4 },
];

function call(name: string, args: Record<string, unknown> = {}): Record<string, unknown> {
  return { content: null, tool_calls: [{ id: `c-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] };
}

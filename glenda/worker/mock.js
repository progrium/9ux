// A stand-in for Workers AI, for local development without a Cloudflare
// account (`npm run dev:mock`, which sets MOCK_AI=1). It answers in the same
// OpenAI chat-completions SSE shape. A message containing "mock-tool" or
// "mock-desktop" gets a tool call and one containing "mock-slow" a long
// reply, so the whole agent loop, and stopping it, can be exercised offline. Never enabled in production unless you set MOCK_AI.

const enc = new TextEncoder();

function chunk(delta, finish = null) {
  const c = {
    id: 'chatcmpl-mock',
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model: 'mock',
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  return enc.encode(`data: ${JSON.stringify(c)}\n\n`);
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => p?.text ?? '').join('');
  return '';
}

export function mockStream(body) {
  const messages = body.messages ?? [];
  const last = messages[messages.length - 1] ?? {};
  const lastText = textOf(last.content);
  const tool = (body.tools ?? []).map((t) => t.function?.name).find((n) => n === 'rc' || n === 'bash');
  const parts = [];
  if (last.role === 'tool') {
    parts.push(chunk({ role: 'assistant', content: '' }));
    for (const w of `The command printed: ${lastText.trim().slice(0, 900)}`.split(/(?<= )/)) parts.push(chunk({ content: w }));
    parts.push(chunk({}, 'stop'));
  } else if (tool && /mock-tool|mock-desktop|mock-run: /.test(lastText)) {
    // mock-tool: an rc command in the working directory. mock-desktop:
    // drive 9/UX through its files (open the Applications volume, start
    // the To Do app in a window) and report the window list.
    // mock-run: COMMAND runs whatever follows it.
    const run = /mock-run: (.*)/.exec(lastText)?.[1];
    const command = run ? run : /mock-desktop/.test(lastText)
      ? "d=/mnt/ux/apps/desktop-1/win/main/icons; echo open `{sed -n 's/ label=Applications .*//p' $d/items} >$d/ctl; window -m -r 420 80 780 500 uxkit -d rc /usr/glenda/todo/todo.rc; sleep 2; cat /dev/ux/windows"
      : 'echo hello from rc >hello.txt && cat hello.txt';
    // mock-timeout N, before mock-run: with the tool's timeout, in seconds.
    const timeout = Number(/mock-timeout (\d+)/.exec(lastText)?.[1]) || undefined;
    const args = JSON.stringify({ command, timeout });
    parts.push(chunk({ role: 'assistant', content: null, tool_calls: [{ index: 0, id: 'call_mock_1', type: 'function', function: { name: tool, arguments: '' } }] }));
    for (let i = 0; i < args.length; i += 12) parts.push(chunk({ tool_calls: [{ index: 0, function: { arguments: args.slice(i, i + 12) } }] }));
    parts.push(chunk({}, 'tool_calls'));
  } else if (/mock-slow/.test(lastText)) {
    // A reply long enough to interrupt.
    parts.push(chunk({ role: 'assistant', content: '' }));
    for (let i = 1; i <= 300; i++) parts.push(chunk({ content: `word ${i} ` }));
    parts.push(chunk({}, 'stop'));
  } else {
    parts.push(chunk({ role: 'assistant', content: '' }));
    for (const w of `mock reply to: ${lastText.trim().slice(0, 200)}`.split(/(?<= )/)) parts.push(chunk({ content: w }));
    parts.push(chunk({}, 'stop'));
  }
  // The usage-only chunk a client gets with stream_options.include_usage.
  parts.push(enc.encode(
    `data: ${JSON.stringify({ id: 'chatcmpl-mock', object: 'chat.completion.chunk', created: 0, model: 'mock', choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } })}\n\n`,
  ));
  parts.push(enc.encode('data: [DONE]\n\n'));
  // mock-wait: think for eight seconds first, as a real model might.
  let wait = /mock-wait/.test(lastText) && last.role !== 'tool' ? 8000 : 0;
  let i = 0;
  return new ReadableStream({
    async pull(controller) {
      if (i >= parts.length) return controller.close();
      await new Promise((r) => setTimeout(r, 15 + wait));
      wait = 0;
      controller.enqueue(parts[i++]);
    },
  });
}

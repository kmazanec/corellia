/** Read SSE messages from a streaming response until `count` arrive. */
export async function readSse(res: Response, count: number): Promise<{ event: string; id?: string; data: string }[]> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const messages: { event: string; id?: string; data: string }[] = [];
  let buf = '';
  while (messages.length < count) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + 2);
      const msg: { event: string; id?: string; data: string } = { event: 'message', data: '' };
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) msg.event = line.slice(7);
        else if (line.startsWith('id: ')) msg.id = line.slice(4);
        else if (line.startsWith('data: ')) msg.data += line.slice(6);
      }
      if (block.startsWith(':')) continue;
      messages.push(msg);
    }
  }
  await reader.cancel();
  return messages;
}

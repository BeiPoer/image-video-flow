// Decode complete lines across network chunks, including split UTF-8 characters.
export async function* responseLines(body, byteLimit) {
  const decoder = new TextDecoder();
  let buffer = '', size = 0;
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > byteLimit) throw new Error('响应内容过长');
    buffer += decoder.decode(chunk, { stream: true });
    let start = 0;
    for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n', start)) {
      yield buffer.slice(start, end).replace(/\r$/, '');
      start = end + 1;
    }
    buffer = buffer.slice(start);
  }
  buffer += decoder.decode();
  if (buffer) yield buffer.replace(/\r$/, '');
}

// A tiny stand-in for a service that speaks OpenAI's chat format, open to calls from any web page.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

interface Reply {
  text?: string;
  status?: number;
  /** null leaves the token counts out, as some servers do. */
  usage?: null;
  refuseEffort?: boolean;
}

export async function fakeChat(reply: (prompt: string) => Reply) {
  const requests: Record<string, any>[] = [];
  const server = createServer(async (req, res) => {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "authorization, content-type");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    if (req.url === "/v1/models") return res.end(JSON.stringify({ data: [{ id: "small" }, { id: "models/large" }] }));
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push({ ...request, authorization: req.headers.authorization });
    const { text = "", status = 200, usage, refuseEffort } = reply(request.messages.at(-1).content);
    if (status !== 200 || (refuseEffort && request.reasoning_effort)) return res.writeHead(status === 200 ? 400 : status).end("{}");
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (data: object) => res.write(`data: ${JSON.stringify(data)}\n\n`);
    for (let i = 0; i < text.length && !res.destroyed; i += 23) send({ choices: [{ delta: { content: text.slice(i, i + 23) }, finish_reason: null }] });
    send({ choices: [{ delta: {}, finish_reason: "stop" }] });
    if (usage !== null) send({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 500, total_tokens: 1700, prompt_tokens_details: { cached_tokens: 400 } } });
    res.end("data: [DONE]\n\n");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests, close: () => void server.close() };
}

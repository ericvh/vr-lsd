// A tiny stand-in for the Claude API that streams a fixed reply in small pieces.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";

export async function fakeClaude(reply: (prompt: string) => { text: string; stop?: string; status?: number; usage?: object }, thinkingMs = 0, lineMs = 0) {
  const requests: Record<string, any>[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const request = JSON.parse(body);
    requests.push({ ...request, beta: req.headers["anthropic-beta"] });
    const { text, stop = "end_turn", status = 200, usage } = reply(request.messages[0].content);
    if (status !== 200) {
      res.writeHead(status, { "content-type": "application/json", "x-should-retry": "false" });
      return res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "no" } }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    await new Promise((ok) => setTimeout(ok, thinkingMs));
    const send = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", {
      message: { id: "msg_1", type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1000, cache_creation_input_tokens: 0, cache_read_input_tokens: 2000, output_tokens: 1 } },
    });
    send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
    for (let i = 0; i < text.length; i += 23) {
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: text.slice(i, i + 23) } });
      await new Promise((ok) => setTimeout(ok, 4 + (text.slice(i, i + 23).includes("\n") ? lineMs : 0)));
    }
    send("content_block_stop", { index: 0 });
    send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1500, ...usage } });
    send("message_stop", {});
    res.end();
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const client = new Anthropic({
    apiKey: "test",
    baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    maxRetries: 0,
  });
  return { client, requests, close: () => server.close() };
}

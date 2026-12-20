// A fake provider used as the fallback. It always works and costs nothing.
export async function callMock({ messages }) {
  const last = messages[messages.length - 1]?.content || "";
  const content = `[fallback response] I could not reach the main provider. You said: ${String(last).slice(0, 100)}`;
  return {
    content,
    tokensIn: Math.ceil(JSON.stringify(messages).length / 4),
    tokensOut: Math.ceil(content.length / 4),
    model: "mock-fallback",
  };
}
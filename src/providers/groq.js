const URL = "https://api.groq.com/openai/v1/chat/completions";

export async function callGroq({ model, messages, maxTokens }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000); // 15s timeout

  try {
    // Test switch: set FORCE_PROVIDER_FAIL=true in .env to simulate an outage
    if (process.env.FORCE_PROVIDER_FAIL === "true") {
      const err = new Error("Simulated provider outage");
      err.status = 503;
      throw err;
    }

    const res = await fetch(URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.PROVIDER_API_KEY}`,
      },
      body: JSON.stringify({ model, messages, max_tokens: maxTokens }),
      signal: controller.signal,
    });

    if (!res.ok) {
      const text = await res.text();
      const err = new Error(`Groq error ${res.status}: ${text}`);
      err.status = res.status;
      throw err;
    }

    const data = await res.json();
    return {
      content: data.choices[0].message.content,
      tokensIn: data.usage.prompt_tokens,
      tokensOut: data.usage.completion_tokens,
      model: data.model,
    };
  } finally {
    clearTimeout(timer);
  }
}
const STATE_KEY = "crypto-kansen-ai:paper-state:v2";

function redisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

async function command(parts) {
  const config = redisConfig();
  if (!config) throw new Error("persistent_store_missing");
  const response = await fetch(config.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(parts)
  });
  if (!response.ok) throw new Error(`persistent_store_http_${response.status}`);
  const body = await response.json();
  if (body.error) throw new Error("persistent_store_error");
  return body.result;
}

export function storeAvailable() {
  return Boolean(redisConfig());
}

export async function loadState(fallbackFactory) {
  const raw = await command(["GET", STATE_KEY]);
  if (!raw) return fallbackFactory();
  try { return JSON.parse(raw); } catch { throw new Error("persistent_state_invalid"); }
}

export async function saveState(state) {
  await command(["SET", STATE_KEY, JSON.stringify(state)]);
  return state;
}

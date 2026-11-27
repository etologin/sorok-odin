const ttl = 4 * 60 * 60;

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname !== "/ice") return new Response(null, {status:404});
    const origin = request.headers.get("Origin");
    if (origin !== env.GAME_ORIGIN) return new Response(null, {status:403});

    const headers = {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Cache-Control": "no-store",
      "Vary": "Origin"
    };
    if (request.method === "OPTIONS") return new Response(null, {status:204, headers});
    if (request.method !== "POST") return new Response(null, {status:405, headers:{...headers, Allow:"POST, OPTIONS"}});

    if (!env.TURN_KEY_ID || !env.TURN_KEY_TOKEN) return new Response(null, {status:503, headers});

    try {
      const {success} = await env.ISSUER_LIMIT.limit({key:request.headers.get("CF-Connecting-IP") || "unknown"});
      if (!success) return new Response(null, {status:429, headers});
      const upstream = await fetch(
        `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(env.TURN_KEY_ID)}/credentials/generate-ice-servers`,
        {
          method:"POST",
          headers:{"Authorization":`Bearer ${env.TURN_KEY_TOKEN}`, "Content-Type":"application/json"},
          body:JSON.stringify({ttl}),
          signal:AbortSignal.timeout(3000)
        }
      );
      if (!upstream.ok) return new Response(null, {status:503, headers});
      const {iceServers} = await upstream.json();
      if (!Array.isArray(iceServers)) return new Response(null, {status:503, headers});
      return Response.json({iceServers, expiresIn:ttl}, {headers});
    } catch {
      return new Response(null, {status:503, headers});
    }
  }
};

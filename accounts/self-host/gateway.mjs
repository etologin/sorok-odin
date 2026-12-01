import WebSocket from "ws";

export function connectGateway(url, key, origin) {
  if (!key) throw new Error("SOROK_GATEWAY_KEY is required.");
  const pending = new Map();
  let socket, alive, nextId = 0, delay = 1000;

  function connect() {
    const connection = socket = new WebSocket(url, {
      origin, headers:{Authorization:"Bearer " + key}, handshakeTimeout:8000, maxPayload:13_400_000
    });
    connection.on("open", () => {
      alive = true;
      delay = 1000;
      console.log("Connected to the game database gateway");
    });
    connection.on("pong", () => {alive = true;});
    connection.on("error", () => connection.terminate());
    connection.on("close", () => {
      for (const entry of pending.values()) entry.finish(null);
      setTimeout(connect, delay + Math.random() * 500).unref();
      delay = Math.min(60_000, delay * 2);
    });
    connection.on("message", raw => {
      let message;
      try {message = JSON.parse(raw);}
      catch {connection.terminate(); return;}
      pending.get(message.id)?.finish(message);
    });
  }

  connect();
  setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!alive) socket.terminate();
    else {alive = false; socket.ping();}
  }, 25_000).unref();

  return {
    get connected() {return socket.readyState === WebSocket.OPEN;},
    async request(path, method, headers, body) {
      if (!this.connected || pending.size >= 64) return null;
      return new Promise(resolve => {
        const id = ++nextId;
        const deadline = setTimeout(() => finish(null), body?.length > 8192 ? 25_000 : 7000);
        function finish(value) {
          clearTimeout(deadline);
          pending.delete(id);
          resolve(value);
        }
        pending.set(id, {finish});
        try {
          socket.send(JSON.stringify({id, path, method, authorization:headers.get("Authorization"),
            contentType:headers.get("Content-Type"), ip:headers.get("CF-Connecting-IP"), data:body?.toString("base64")}));
        } catch {finish(null);}
      });
    }
  };
}

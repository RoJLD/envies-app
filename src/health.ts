// The app's health answer, what the hub's health check and a first test read. Replace it as the app grows.
export interface Health {
  ok: boolean;
  app: string;
}

export function health(): Health {
  return { ok: true, app: "envies" };
}

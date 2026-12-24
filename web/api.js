// @ts-nocheck -- the page's plain JS: eslint and tests/web.test.ts check it; checkJs is for the kit's tools.
// Envies' API client (SPEC §3): the reads, with a copy of the last state kept in the browser so the app opens offline
// on what it last saw; the writes go through the kit's outbox (/kit/outbox.js, app.js), never straight from here.
// Tested by tests/web.test.ts.

export class ApiError extends Error {
  constructor(status, message, field) {
    super(message);
    this.status = status; // 0 when the network or the server did not answer
    this.field = field;
  }
}

const SNAPSHOT = 'envies:snapshot';

export function createApi({ fetch = globalThis.fetch.bind(globalThis), storage = globalThis.localStorage, base = '', timeoutMs = 5000 } = {}) {
  async function call(method, path, body) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(base + path, {
        method,
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
    } catch {
      throw new ApiError(0, 'hors ligne : le serveur ne répond pas');
    } finally {
      clearTimeout(timer);
    }
    if (res.status === 204) return null;
    let data = null;
    try {
      data = await res.json();
    } catch {
      /* a body that is not JSON */
    }
    if (!res.ok) throw new ApiError(res.status, (data && data.error) || `erreur ${res.status}`, data && data.field);
    return data;
  }

  const readSnapshot = () => {
    try {
      const s = JSON.parse(storage.getItem(SNAPSHOT));
      return s && Array.isArray(s.lists) && s.entries ? s : null;
    } catch {
      return null;
    }
  };

  return {
    get: (path) => call('GET', path),
    post: (path, body) => call('POST', path, body),
    /** The account's routes (/auth/…). */
    authPost: (path, body = {}) => call('POST', `/auth/${path}`, body),
    me: () => call('GET', '/auth/me'),

    /**
     * The lists and every list's entries. Online: fresh from the server. Offline (no answer, a 5xx): the snapshot,
     * marked `offline`. A 401 is thrown (sign in first).
     */
    async load() {
      try {
        const lists = await call('GET', '/api/lists');
        const entries = {};
        await Promise.all(lists.map(async (l) => { entries[l.id] = await call('GET', `/api/lists/${encodeURIComponent(l.id)}/entries`); }));
        return { lists, entries, offline: false };
      } catch (e) {
        if (e instanceof ApiError && (e.status === 0 || e.status >= 500)) {
          const s = readSnapshot();
          if (s) return { ...s, offline: true };
        }
        throw e;
      }
    },

    /** Keeps the state for the next offline opening. */
    saveSnapshot({ lists, entries }) {
      try {
        storage.setItem(SNAPSHOT, JSON.stringify({ lists, entries }));
      } catch {
        /* storage full or refused: the app still works online */
      }
    },
    readSnapshot,
    clearSnapshot() {
      try {
        storage.removeItem(SNAPSHOT);
      } catch {
        /* nothing kept */
      }
    },
  };
}

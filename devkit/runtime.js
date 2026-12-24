/* The hub kit's runtime adapter (kit 0.3.0, hub-apps ADR-014): a page's actions through whichever channels it
   has, several live at once, each action taken by the first channel that offers it.

   Channels, in order:
     desktop   the Claude desktop app, when the page runs there as an installed artifact (window.claude.use
               ('desktop')) with the full access granted: the app's verb script run through its spawn, and a free
               command line (exec), which no other channel offers;
     bridge    the local bridge (hub.ps1 serve): POST /api/<verb> on 127.0.0.1 with the token the opened URL gave
               (#k=...), kept in this tab only (sessionStorage) and taken off the address bar;
     snapshot  read-only: the last snapshot the page carries or loads (snapshot.js), dated; it answers only the
               reads it holds, never a change.
   A verb is a name and a JSON object of arguments; the answer is { ok, code, out, err, via, stale?, at? }, or
   { ok: false, unavailable: true, err: why } when no channel offers it. The verbs and their arguments are the app's
   (for the hub, lib\bridge.ps1); this file knows none of them.

   Use:
     const rt = HubRuntime.create({ channels: [
       HubRuntime.desktop({ root: () => 'C:\\apps\\my-app', script: 'tools\\verb.ps1' }),
       HubRuntime.bridge({}),
       HubRuntime.snapshot({ data: window.HUB_SNAPSHOT, reads: { list: d => d.list } })
     ] });
     await rt.ready;
     rt.can('list', {})            // a channel offers it now (or on a click: { gesture: true })
     rt.why('config', {...})       // why none does, for a greyed control
     await rt.call('list', {})     // { ok, out, via: 'bridge' | 'desktop' | 'snapshot', ... }
     rt.state()                    // [{ id, label, state: 'on' | 'ask' | 'off', why }]
     rt.on(() => redraw())         // a channel came up or went down

   The AI entry (kit 0.10.0, hub-apps ADR-027): rt.use('sample') resolves the Claude artifact runtime's own sample,
   whatever runs the page, or null when no channel offers it (hide the feature, or fall back to typing):
     const sample = await rt.use('sample');   // null: hide; sample.via says which channel answers
     const { text, truncated } = await sample('Summarize: ...', { modelTier: 'quick', onText, signal });
     const value = await sample.json('Reply with only {"name": string} for: ...', { images: [file], shape });
     await sample.limits()                    // { maxPromptBytes, modelTiers, images? }
     rt.can('use:sample'), rt.why('use:sample')  // for a greyed control: each channel's reason
   Its channels, the first that offers it:
     artifact  the page runs as a Claude artifact that declares sample: claude.use('sample') itself, the viewer's plan;
     server    the app's own server, POST /api/ai/sample (@hub/web-kit/ai): the Claude API with the host's key, or
               claude -p on the owner's PC, behind its per-user daily cap, its usage guard and its JSON shape check;
     bridge    a local bridge whose verbs list ai.sample (none yet: the hub's bridge does not);
   the desktop channel and the snapshot never answer it, and say why. Failures are the artifact's: one rejected
   { code, message, text? }. The kit adds opts.shape to sample.json (a JSON Schema subset, checked on every channel)
   and leaves out what a server cannot do: page tools (tools_unavailable). A key is never in the page: the server
   reads it from the host's secrets.
*/
(function () {
  'use strict';
  const txt = c => typeof c === 'string' ? c : new TextDecoder().decode(c);
  function b64enc(s) {
    const bytes = new TextEncoder().encode(s); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  const b64dec = b => new TextDecoder().decode(Uint8Array.from(atob(String(b).trim()), c => c.charCodeAt(0)));
  const lastLine = s => String(s || '').trim().split('\n').pop().trim();

  function spawnRun(d, exe, args, cwd) {
    return new Promise(res => {
      let out = '', err = '';
      try {
        const cp = d.childProcess.spawn(exe, args, { cwd });
        cp.stdout.on('data', c => { out += txt(c); }); cp.stderr.on('data', c => { err += txt(c); });
        cp.on('exit', code => res({ code, out, err }));
        cp.on('error', e => res({ code: -1, out, err: String(e && e.message || e) }));
      } catch (e) { res({ code: -1, out, err: String(e && e.message || e) }); }
    });
  }

  /* desktop: the installed artifact's spawn. The verb script prints one line, the base64 of its JSON envelope. */
  function desktop(o) {
    const ch = { id: 'desktop', label: o.label || 'App Claude', state: 'off', why: '', d: null };
    const root = () => typeof o.root === 'function' ? o.root() : o.root;
    ch.probe = async () => {
      let d = null;
      try { d = window.claude && window.claude.use ? await window.claude.use('desktop') : null; } catch (_) { d = null; }
      ch.d = d && d.childProcess ? d : null;
      if (!ch.d) { ch.state = 'off'; ch.why = 'la page ne tourne pas dans l\'app Claude installée'; return; }
      const st = await ch.d.permissions.state('full-access').catch(() => 'unavailable');
      ch.state = st === 'granted' ? 'on' : st === 'prompt' ? 'ask' : 'off';
      ch.why = ch.state === 'ask' ? 'accès complet à accorder (au premier clic)' : ch.state === 'off' ? 'accès complet refusé dans l\'app Claude' : '';
    };
    ch.grant = async () => {
      if (ch.state !== 'ask') return ch.state === 'on';
      const r = await ch.d.permissions.request(['full-access']).catch(() => null);
      ch.state = r && r['full-access'] === 'granted' ? 'on' : 'off';
      if (ch.state === 'off') ch.why = 'accès complet refusé dans l\'app Claude';
      return ch.state === 'on';
    };
    ch.offers = () => !!o.script;
    ch.call = async (verb, args) => {
      const r = await spawnRun(ch.d, 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', root() + '\\' + o.script,
        'verb', verb, '-Value', b64enc(JSON.stringify(args || {}))], root());
      try { return JSON.parse(b64dec(lastLine(r.out))); }
      catch (_) { return { ok: false, code: r.code, out: r.out, err: r.err || 'réponse illisible' }; }
    };
    ch.exec = (cmd, cwd) => spawnRun(ch.d, 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], cwd || root());
    ch.useWhy = () => 'n\'appelle pas Claude : sample passe par le canal Artefact de la même page';
    return ch;
  }

  /* the token of the local bridge: from the opened URL's #k=..., kept for this tab only */
  function takeToken() {
    let k = null;
    const m = location.hash.match(/^#k=([A-Za-z0-9_-]{20,128})(?:&(.*))?$/);
    if (m) {
      k = m[1];
      try { sessionStorage.setItem('hubkit:k', k); } catch (_) { }
      history.replaceState(null, '', location.pathname + location.search + (m[2] ? '#' + m[2] : ''));
    }
    if (!k) { try { k = sessionStorage.getItem('hubkit:k'); } catch (_) { } }
    return k;
  }

  /* bridge: hub.ps1 serve, same origin only (the bridge refuses any other) */
  function bridge(o) {
    const ch = { id: 'bridge', label: o.label || 'Pont local', state: 'off', why: '', verbs: null, info: null };
    const local = /^https?:$/.test(location.protocol) && location.hostname === '127.0.0.1';
    const base = o.base || (local ? location.origin : null);
    const token = o.token || (local ? takeToken() : null);
    async function post(verb, args, signal) {
      const r = await fetch(base + '/api/' + verb, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Hub-Token': token },
        body: JSON.stringify(args || {}), cache: 'no-store', credentials: 'omit', signal });
      let j = null; try { j = await r.json(); } catch (_) { }
      if (r.status === 401 || r.status === 403) { ch.state = 'off'; ch.why = 'jeton refusé : rouvre la page avec hub.ps1 open'; throw Object.assign(new Error(ch.why), { transport: true }); }
      if (!j) return { ok: false, code: -1, err: 'réponse ' + r.status };
      if (j.refused) return { ok: false, code: -1, refused: j.refused, err: 'refusé par le pont : ' + j.refused };
      return j;
    }
    ch.probe = async () => {
      if (!base) { ch.state = 'off'; ch.why = 'la page n\'est pas servie par hub.ps1 serve (ouvre-la avec hub.ps1 open)'; return; }
      if (!token) { ch.state = 'off'; ch.why = 'pas de jeton : ouvre la page avec hub.ps1 open'; return; }
      try {
        const j = await post('info', {});
        if (!j.ok) throw new Error(j.err || 'info');
        ch.info = JSON.parse(j.out); ch.verbs = new Set((ch.info.verbs || []).map(v => v.name));
        ch.state = 'on'; ch.why = '';
      } catch (e) { if (ch.state !== 'off' || !ch.why) { ch.state = 'off'; ch.why = 'pont injoignable : relance hub.ps1 open'; } }
    };
    ch.offers = verb => !!(ch.verbs && ch.verbs.has(verb));
    ch.call = async (verb, args) => {
      try { return await post(verb, args); }
      catch (e) {
        if (!e.transport) { ch.state = 'off'; ch.why = 'pont injoignable : relance hub.ps1 open'; }
        throw Object.assign(e, { transport: true });
      }
    };
    /* sample through the verb ai.sample, when the bridge lists it: its out is the server's answer, as JSON */
    ch.offersUse = name => name === 'sample' && ch.offers('ai.sample');
    ch.useWhy = name => name !== 'sample' ? 'le kit n\'offre que sample' : ch.verbs && !ch.offers('ai.sample') ? 'le pont n\'offre pas sample (pas de verbe ai.sample)' : '';
    ch.use = async name => !ch.offersUse(name) ? null : wireSample(async (body, signal) => {
      let j;
      try { j = await post('ai.sample', body, signal); }
      catch (e) { throw signal && signal.aborted ? sampleError('cancelled', 'the call was cancelled') : sampleError('upstream_error', 'the bridge did not answer: ' + (e && e.message || e)); }
      let v = null; try { v = JSON.parse(j.out); } catch (_) { }
      if (j.ok && v && typeof v.text === 'string') return v;
      throw v && v.code ? v : sampleError('upstream_error', j.err || 'the bridge\'s answer is unreadable');
    }, (ch.info && ch.info.ai) || { maxPromptBytes: MAX_PROMPT_BYTES, modelTiers: TIERS.slice() });
    return ch;
  }

  /* snapshot: the reads the last snapshot holds; a read answers its JSON text, marked stale with its date */
  function snapshot(o) {
    const ch = { id: 'snapshot', label: o.label || 'Instantané', state: o.data ? 'on' : 'off', why: o.data ? '' : 'aucun instantané', at: o.data && o.data.at };
    ch.probe = async () => { };
    ch.offers = (verb, args) => { if (!o.data || !o.reads || !o.reads[verb]) return false; try { return o.reads[verb](o.data, args || {}) != null; } catch (_) { return false; } };
    ch.call = async (verb, args) => {
      const v = o.reads[verb](o.data, args || {});
      return { ok: true, code: 0, out: typeof v === 'string' ? v : JSON.stringify(v), err: '', stale: true, at: ch.at };
    };
    ch.useWhy = () => 'un instantané ne demande rien à Claude';
    return ch;
  }

  /* ---- the AI entry: sample, the Claude artifact runtime's contract (0.2.105), over the kit's channels ---- */
  const TIERS = ['quick', 'default', 'complex'];
  const MAX_PROMPT_BYTES = 262144;
  function sampleError(code, message, text) { const e = { code, message }; if (text !== undefined) e.text = text; return e; }
  const isPlain = o => Object.prototype.toString.call(o) === '[object Object]';

  /* the reply read as one JSON value, as the artifact reads it: whole, else one fenced block, else first { or [ to last } or ] */
  function parseJsonReply(text) {
    const tries = [String(text).trim()];
    const fences = [...String(text).matchAll(/```[A-Za-z0-9_-]*\s*\n([\s\S]*?)```/g)];
    if (fences.length === 1) tries.push(fences[0][1].trim());
    const first = text.search(/[[{]/), last = Math.max(text.lastIndexOf('}'), text.lastIndexOf(']'));
    if (first >= 0 && last > first) tries.push(text.slice(first, last + 1));
    for (const t of tries) { try { return JSON.parse(t); } catch (_) { } }
    return undefined;
  }

  /* a JSON Schema subset (type, properties, required, items, minItems, maxItems, enum): null, or where it fails */
  function checkShape(value, shape, path) {
    path = path || '$';
    const typeOf = v => v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v;
    if (shape.enum && !shape.enum.some(e => JSON.stringify(e) === JSON.stringify(value))) return path + ': one of ' + JSON.stringify(shape.enum);
    if (shape.type && !(shape.type === 'integer' ? Number.isInteger(value) : shape.type === typeOf(value))) return path + ': ' + (/^[aeiou]/.test(shape.type) ? 'an ' : 'a ') + shape.type;
    if (Array.isArray(value)) {
      if (shape.minItems !== undefined && value.length < shape.minItems) return path + ': at least ' + shape.minItems + ' items';
      if (shape.maxItems !== undefined && value.length > shape.maxItems) return path + ': at most ' + shape.maxItems + ' items';
      if (shape.items) for (let i = 0; i < value.length; i++) { const e = checkShape(value[i], shape.items, path + '[' + i + ']'); if (e) return e; }
    } else if (value !== null && typeof value === 'object') {
      for (const k of shape.required || []) if (!(k in value)) return path + '.' + k + ': required';
      for (const k of Object.keys(shape.properties || {})) { if (!(k in value)) continue; const e = checkShape(value[k], shape.properties[k], path + '.' + k); if (e) return e; }
    }
    return null;
  }

  async function wireImage(blob) {
    const bytes = new Uint8Array(await blob.arrayBuffer()); let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return { mediaType: blob.type, data: btoa(bin) };
  }

  /* sample over a request and its answer (the app server, a bridge): the whole answer at once, a 5-minute cache, no
     page tools. send(body, signal) resolves { text, truncated, modelTierApplied, value? } or rejects { code, message } */
  function wireSample(send, limits) {
    const cache = new Map();
    async function call(verb, input, opts) {
      if (opts === undefined || opts === null) opts = {};
      if (!isPlain(opts)) throw sampleError('invalid_request', 'options: a plain object (the prompt goes first)');
      if (opts.onText !== undefined && typeof opts.onText !== 'function') throw sampleError('invalid_request', 'onText: a function');
      if (opts.signal !== undefined && Object.prototype.toString.call(opts.signal) !== '[object AbortSignal]') throw sampleError('invalid_request', 'signal: an AbortSignal (pass ctl.signal)');
      if (opts.modelTier !== undefined && TIERS.indexOf(opts.modelTier) < 0) throw sampleError('invalid_request', 'modelTier: quick, default or complex');
      const c = opts.cache;
      if (c !== undefined && c !== true && c !== false && !(isPlain(c) && (c.gcTime === undefined || (typeof c.gcTime === 'number' && c.gcTime > 0)))) throw sampleError('invalid_request', 'cache: true, false or {gcTime, refresh}');
      if (opts.tools && opts.tools.length) throw sampleError('tools_unavailable', 'the server channels never run page tools');
      if (opts.signal && opts.signal.aborted) throw sampleError('cancelled', 'the call was cancelled');
      const imgs = opts.images == null ? [] : (typeof Blob !== 'undefined' && opts.images instanceof Blob) ? [opts.images] : Array.from(opts.images);
      if (imgs.length && !limits.images) throw sampleError('images_unavailable', 'this channel does not take images');
      const body = { verb, input, images: await Promise.all(imgs.map(wireImage)) };
      for (const k of ['modelTier', 'model', 'effort']) if (opts[k] !== undefined) body[k] = opts[k];
      if (verb === 'json' && opts.shape) body.shape = opts.shape;
      const key = JSON.stringify(body), gc = Math.min(c && c.gcTime || 300000, 86400000), now = Date.now();
      let r = c !== false && !(c && c.refresh) ? cache.get(key) : null;
      r = r && r.until > now ? r.answer : null;
      if (!r) {
        r = await send(body, opts.signal);
        if (c !== false) cache.set(key, { answer: r, until: now + gc });
      }
      if (opts.signal && opts.signal.aborted) throw sampleError('cancelled', 'the call was cancelled', r.text);
      if (opts.onText) { try { opts.onText({ text: r.text, delta: r.text }); } catch (e) { console.error(e); } }
      if (verb === 'json') return r.value;
      const out = { text: r.text, truncated: !!r.truncated, modelTierApplied: r.modelTierApplied || opts.modelTier || 'default' };
      if (r.modelApplied) out.modelApplied = r.modelApplied;
      return out;
    }
    const sample = (input, opts) => Promise.resolve().then(() => call('sample', input, opts));
    sample.json = (input, opts) => Promise.resolve().then(() => call('json', input, opts));
    sample.shapes = true;
    sample.limits = async () => { const l = { maxPromptBytes: limits.maxPromptBytes || MAX_PROMPT_BYTES, modelTiers: (limits.modelTiers || TIERS).slice() }; if (limits.images) l.images = limits.images; return l; };
    return sample;
  }

  /* artifact: the page runs as a Claude artifact. Its sample is the platform's own; whether it resolves (declared,
     a viewer answering) is known only on use, which can take seconds, so the probe only sees window.claude. */
  function artifact(o) {
    const ch = { id: 'artifact', label: (o && o.label) || 'Artefact Claude', state: 'off', why: '' };
    ch.probe = async () => {
      const ok = !!(window.claude && typeof window.claude.use === 'function');
      ch.state = ok ? 'on' : 'off';
      ch.why = ok ? '' : 'la page ne tourne pas comme artefact Claude';
    };
    ch.offers = () => false;
    ch.offersUse = name => name === 'sample' && ch.state === 'on';
    ch.useWhy = name => name !== 'sample' ? 'le kit n\'offre que sample' : '';
    ch.use = async name => {
      if (!ch.offersUse(name)) return null;
      let s = null; try { s = await window.claude.use('sample'); } catch (_) { s = null; }
      if (!s) { ch.state = 'off'; ch.why = 'l\'artefact ne déclare pas sample, ou la vue ne le sert pas'; }
      return s;
    };
    return ch;
  }

  /* server: the app's own server, @hub/web-kit/ai's POST /api/ai/sample (GET says what it offers); same origin, the
     app's session cookie sent, no token or key in the page */
  function server(o) {
    o = o || {};
    const ch = { id: 'server', label: o.label || 'Serveur de l\'app', state: 'off', why: '', limits: null };
    const base = o.base || (/^https?:$/.test(location.protocol) ? location.origin : null);
    const url = base ? base + (o.path || '/api/ai/sample') : null;
    ch.probe = async () => {
      if (!url) { ch.state = 'off'; ch.why = 'la page n\'est pas servie par son serveur'; return; }
      let r = null, j = null;
      try { r = await fetch(url, { cache: 'no-store', credentials: 'same-origin' }); j = await r.json(); } catch (_) { }
      if (!r) { ch.state = 'off'; ch.why = 'serveur de l\'app injoignable'; return; }
      if (!r.ok || !j || typeof j.ok !== 'boolean') { ch.state = 'off'; ch.why = 'le serveur de l\'app n\'a pas d\'entrée IA (/api/ai/sample)'; return; }
      ch.limits = j;
      ch.state = j.ok ? 'on' : 'off';
      ch.why = j.ok ? '' : 'aucun moteur IA sur le serveur (ni clé API, ni Claude CLI)';
    };
    ch.offers = () => false;
    ch.offersUse = name => name === 'sample' && ch.state === 'on';
    ch.useWhy = name => name !== 'sample' ? 'le kit n\'offre que sample' : '';
    ch.use = async name => !ch.offersUse(name) ? null : wireSample(async (body, signal) => {
      let r, j = null;
      try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-store', credentials: 'same-origin', signal }); }
      catch (e) { throw signal && signal.aborted ? sampleError('cancelled', 'the call was cancelled') : sampleError('upstream_error', 'the app server did not answer'); }
      try { j = await r.json(); } catch (_) { }
      if (r.ok && j && typeof j.text === 'string') return j;
      throw j && j.code ? j : sampleError('upstream_error', 'the app server answered ' + r.status);
    }, ch.limits);
    return ch;
  }

  /* a channel's sample, with the kit's shape check on sample.json and the channel it came from */
  function withShape(s, via) {
    /* a wire channel sends the shape on, for its server to check too; the platform's own sample never sees it */
    const strip = opts => { if (s.shapes || !isPlain(opts) || !('shape' in opts)) return opts; const o = Object.assign({}, opts); delete o.shape; return o; };
    const f = (input, opts) => s(input, strip(opts));
    f.json = async (input, opts) => {
      const shape = isPlain(opts) ? opts.shape : undefined;
      const v = await s.json(input, strip(opts));
      const bad = shape ? checkShape(v, shape) : null;
      if (bad) throw sampleError('invalid_json', 'the JSON has not the shape asked: ' + bad, JSON.stringify(v));
      return v;
    };
    f.limits = () => typeof s.limits === 'function' ? s.limits() : Promise.resolve({ maxPromptBytes: MAX_PROMPT_BYTES });
    f.via = via;
    return f;
  }

  function create(opts) {
    const chans = opts.channels.filter(Boolean), subs = [];
    const fire = () => subs.forEach(f => { try { f(); } catch (_) { } });
    const usable = (c, verb, args, g) => (c.state === 'on' || (c.state === 'ask' && g)) && c.offers(verb, args);
    const useName = verb => typeof verb === 'string' && verb.indexOf('use:') === 0 ? verb.slice(4) : null;
    const offersUse = (c, name) => c.state === 'on' && typeof c.offersUse === 'function' && c.offersUse(name);
    const used = {};
    const rt = {
      channels: chans,
      ready: Promise.all(chans.map(c => c.probe().catch(() => { c.state = 'off'; }))).then(fire),
      on(f) { subs.push(f); },
      state() { return chans.map(c => ({ id: c.id, label: c.label, state: c.state, why: c.why, at: c.at })); },
      pick(verb, args, o2) { return chans.find(c => usable(c, verb, args, o2 && o2.gesture)) || null; },
      can(verb, args, o2) { const n = useName(verb); return n ? chans.some(c => offersUse(c, n)) : !!rt.pick(verb, args, o2); },
      live(verb, args, o2) { const c = rt.pick(verb, args, o2); return !!c && c.id !== 'snapshot'; },
      /* a capability, the artifact runtime's way: its namespace from the first channel that offers it, else null */
      async use(name) {
        await rt.ready;
        if (used[name]) return used[name];
        for (const c of chans) {
          if (!offersUse(c, name)) continue;
          let s = null; try { s = await c.use(name); } catch (_) { s = null; }
          if (s) { used[name] = withShape(s, c.id); return used[name]; }
          fire();
        }
        return null;
      },
      why(verb, args) {
        const n = useName(verb);
        if (n) {
          const r = chans.map(c => c.label + ' : ' + (offersUse(c, n) ? 'l\'offre' : (c.useWhy && c.useWhy(n)) || c.why || (c.state === 'on' ? 'ne l\'offre pas' : c.state))).join(' ; ');
          return (rt.can(verb) ? 'disponible (' : 'indisponible ici (') + r + ')';
        }
        const live = chans.filter(c => c.id !== 'snapshot');
        const r = live.map(c => c.label + ' : ' + (c.state === 'on' && !c.offers(verb, args) ? 'ne l\'offre pas' : c.why || c.state)).join(' ; ');
        return 'indisponible ici (' + r + ')';
      },
      async call(verb, args, o2) {
        for (const c of chans) {
          if (!usable(c, verb, args, o2 && o2.gesture)) continue;
          if (c.state === 'ask' && !(await c.grant())) { fire(); continue; }
          try { const r = await c.call(verb, args || {}); r.via = c.id; return r; }
          catch (e) { fire(); }
        }
        return { ok: false, code: -1, unavailable: true, err: rt.why(verb, args), out: '' };
      },
      canExec(o2) { const d = chans.find(c => c.id === 'desktop'); return !!d && (d.state === 'on' || (d.state === 'ask' && o2 && o2.gesture)); },
      async exec(cmd, cwd) {
        const d = chans.find(c => c.id === 'desktop');
        if (!d || (d.state === 'ask' && !(await d.grant()))) return { code: -1, out: '', err: 'une ligne de commande libre ne passe que par l\'app Claude installée' };
        return d.exec(cmd, cwd);
      }
    };
    return rt;
  }

  window.HubRuntime = { create, desktop, bridge, snapshot, artifact, server, takeToken, b64enc, b64dec, parseJsonReply, checkShape };
})();

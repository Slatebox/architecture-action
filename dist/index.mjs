var __defProp = Object.defineProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// src/actions.mjs
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
function createRunner(env = process.env, out = process.stdout) {
  const escape = (s) => `${s}`.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
  const line = (s) => out.write(`${s}
`);
  return {
    input(name, fallback = "") {
      const value = env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`];
      return value === void 0 || value.trim() === "" ? fallback : value.trim();
    },
    bool(name, fallback = false) {
      const value = this.input(name, "");
      if (!value) return fallback;
      if (/^(true|yes|on|1)$/i.test(value)) return true;
      if (/^(false|no|off|0)$/i.test(value)) return false;
      throw new Error(`Input ${name} must be true or false, not "${value}".`);
    },
    list(name) {
      return this.input(name, "").split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
    },
    secret(value) {
      if (value) line(`::add-mask::${escape(value)}`);
    },
    output(name, value) {
      const file = env.GITHUB_OUTPUT;
      const text2 = `${value ?? ""}`;
      if (!file) return line(`${name}=${text2}`);
      const delimiter = `ghadelimiter_${randomUUID()}`;
      appendFileSync(file, `${name}<<${delimiter}
${text2}
${delimiter}
`);
    },
    summary(markdown) {
      if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}
`);
    },
    info: (s) => line(s),
    warning: (s) => line(`::warning::${escape(s)}`),
    error: (s) => line(`::error::${escape(s)}`)
  };
}

// src/tar.mjs
import { createGunzip } from "node:zlib";
import { Readable } from "node:stream";
var BLOCK = 512;
var text = (buf, start, length) => {
  const slice = buf.subarray(start, start + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end < 0 ? slice.length : end).toString("utf8");
};
var octal = (buf, start, length) => {
  const raw = text(buf, start, length).trim();
  return raw ? parseInt(raw, 8) : 0;
};
var paxPath = (body) => {
  let at = 0;
  let path = null;
  while (at < body.length) {
    const space = body.indexOf(32, at);
    if (space < 0) break;
    const len = parseInt(body.subarray(at, space).toString("utf8"), 10);
    if (!len) break;
    const record = body.subarray(space + 1, at + len - 1).toString("utf8");
    const eq = record.indexOf("=");
    if (record.slice(0, eq) === "path") path = record.slice(eq + 1);
    at += len;
  }
  return path;
};
var Bytes = class {
  constructor() {
    this.chunks = [];
    this.length = 0;
  }
  push(chunk) {
    this.chunks.push(chunk);
    this.length += chunk.length;
  }
  take(n) {
    if (n > this.length) return null;
    const out = Buffer.allocUnsafe(n);
    let filled = 0;
    while (filled < n) {
      const head = this.chunks[0];
      const want = n - filled;
      if (head.length <= want) {
        head.copy(out, filled);
        filled += head.length;
        this.chunks.shift();
      } else {
        head.copy(out, filled, 0, want);
        this.chunks[0] = head.subarray(want);
        filled += want;
      }
    }
    this.length -= n;
    return out;
  }
  drop(n) {
    let left = Math.min(n, this.length);
    const dropped = left;
    while (left > 0) {
      const head = this.chunks[0];
      if (head.length <= left) {
        left -= head.length;
        this.chunks.shift();
      } else {
        this.chunks[0] = head.subarray(left);
        left = 0;
      }
    }
    this.length -= dropped;
    return dropped;
  }
};
async function readTarball(source, { want = () => true, maxFileBytes = 1024 * 1024, maxBytes = 512 * 1024 * 1024, stripTop = true } = {}) {
  const input = typeof source?.getReader === "function" ? Readable.fromWeb(source) : source;
  const gunzip = input.pipe(createGunzip());
  input.on("error", (error) => gunzip.destroy(error));
  const bytes = new Bytes();
  const files = [];
  const skipped = [];
  let seen = 0;
  let entry = null;
  let longName = null;
  let paxName = null;
  const strip = (path) => {
    const clean = path.replace(/^\.\//, "");
    if (!stripTop) return clean;
    const slash = clean.indexOf("/");
    return slash < 0 ? "" : clean.slice(slash + 1);
  };
  const step = () => {
    for (; ; ) {
      if (entry) {
        const padded2 = Math.ceil(entry.size / BLOCK) * BLOCK;
        if (entry.keep) {
          if (bytes.length < padded2) return;
          const body = bytes.take(padded2).subarray(0, entry.size);
          if (entry.kind === "longname") longName = text(body, 0, body.length);
          else if (entry.kind === "pax") paxName = paxPath(body);
          else files.push([entry.path, body.toString("utf8")]);
          entry = null;
        } else {
          entry.left -= bytes.drop(entry.left);
          if (entry.left > 0) return;
          entry = null;
        }
        continue;
      }
      if (bytes.length < BLOCK) return;
      const header = bytes.take(BLOCK);
      if (header.every((b) => b === 0)) continue;
      const size = octal(header, 124, 12);
      const type = String.fromCharCode(header[156] || 48);
      const padded = Math.ceil(size / BLOCK) * BLOCK;
      if (type === "L") {
        entry = { kind: "longname", size, keep: true };
        continue;
      }
      if (type === "x") {
        entry = { kind: "pax", size, keep: true };
        continue;
      }
      const name = text(header, 0, 100);
      const prefix = text(header, 257, 6).startsWith("ustar") ? text(header, 345, 155) : "";
      const raw = paxName || longName || (prefix ? `${prefix}/${name}` : name);
      paxName = null;
      longName = null;
      const path = strip(raw);
      const isFile = type === "0" || type === "\0" || type === "7";
      if (isFile && path && want(path)) {
        if (size > maxFileBytes) {
          skipped.push({ path, bytes: size });
          entry = { kind: "skip", left: padded, keep: false };
        } else entry = { kind: "file", path, size, keep: true };
      } else entry = { kind: "skip", left: padded, keep: false };
    }
  };
  for await (const chunk of gunzip) {
    seen += chunk.length;
    if (seen > maxBytes) {
      gunzip.destroy();
      throw Object.assign(new Error(`The repository is larger than ${Math.round(maxBytes / 1048576)} MB unpacked.`), { code: "too_large" });
    }
    bytes.push(chunk);
    step();
  }
  step();
  return { files, skipped };
}

// src/github.mjs
var GitHubError = class extends Error {
  constructor(status, message, path) {
    super(`GitHub answered ${status} for ${path}: ${message}`);
    this.status = status;
    this.code = status === 404 ? "not_found" : status === 403 ? "forbidden" : "github_error";
  }
};
var sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function createGitHub({ token, apiUrl = "https://api.github.com", fetchImpl = globalThis.fetch, userAgent = "slatebox-architecture-action", retries = 3, wait = sleep } = {}) {
  const base = apiUrl.replace(/\/$/, "");
  async function request(method, path, { body, accept = "application/vnd.github+json", raw = false, okMissing = false } = {}) {
    for (let attempt = 0; ; attempt += 1) {
      const res = await fetchImpl(path.startsWith("http") ? path : `${base}${path}`, {
        method,
        headers: {
          accept,
          "user-agent": userAgent,
          "x-github-api-version": "2022-11-28",
          ...token && { authorization: `Bearer ${token}` },
          ...body !== void 0 && { "content-type": "application/json" }
        },
        body: body === void 0 ? void 0 : JSON.stringify(body),
        redirect: "follow"
      });
      const limited = res.status === 429 || res.status === 403 && res.headers.get("x-ratelimit-remaining") === "0" || res.status === 403 && /secondary rate limit/i.test(await peek(res));
      if ((res.status >= 500 || limited) && attempt < retries) {
        const after = Number(res.headers.get("retry-after")) || 0;
        await wait(Math.min(6e4, after ? after * 1e3 : 1e3 * 2 ** attempt));
        continue;
      }
      if (okMissing && res.status === 404) return null;
      if (!res.ok) {
        let message = res.statusText;
        try {
          message = (await res.json()).message || message;
        } catch {
        }
        throw new GitHubError(res.status, message, path.replace(/\?.*$/, ""));
      }
      if (raw) return res;
      if (res.status === 204) return null;
      return res.json();
    }
  }
  async function peek(res) {
    if (res.status !== 403) return "";
    try {
      return await res.clone().text();
    } catch {
      return "";
    }
  }
  async function paginate(path, { max = 3e3 } = {}) {
    const out = [];
    for (let page = 1; out.length < max; page += 1) {
      const sep = path.includes("?") ? "&" : "?";
      const list = await request("GET", `${path}${sep}per_page=100&page=${page}`);
      out.push(...list);
      if (list.length < 100) break;
    }
    return out.slice(0, max);
  }
  const repoPath = (repo) => `/repos/${repo.split("/").map(encodeURIComponent).join("/")}`;
  const filePath = (path) => path.split("/").map(encodeURIComponent).join("/");
  return {
    request,
    pull: (repo, number) => request("GET", `${repoPath(repo)}/pulls/${number}`),
    /** The pull request's changed files, as scan.mjs reads them: [{ path, previous, status }]. */
    async pullFiles(repo, number) {
      const list = await paginate(`${repoPath(repo)}/pulls/${number}/files`);
      return list.map((f) => ({ path: f.filename, previous: f.previous_filename ?? null, status: f.status === "removed" ? "removed" : f.status }));
    },
    /** A file's text at a commit, or null (missing, or over 1 MB). */
    async contents(repo, path, ref, { maxBytes = 1024 * 1024 } = {}) {
      const res = await request("GET", `${repoPath(repo)}/contents/${filePath(path)}?ref=${encodeURIComponent(ref)}`, { accept: "application/vnd.github.raw+json", raw: true, okMissing: true });
      if (!res) return null;
      const length = Number(res.headers.get("content-length"));
      if (length > maxBytes) {
        await res.body?.cancel?.();
        return null;
      }
      const buf = Buffer.from(await res.arrayBuffer());
      return buf.length > maxBytes ? null : buf.toString("utf8");
    },
    /** The wanted files of a commit, from one tarball download. */
    async tarball(repo, ref, { want, maxBytes } = {}) {
      const res = await request("GET", `${repoPath(repo)}/tarball/${encodeURIComponent(ref)}`, { raw: true });
      return readTarball(res.body, { want, ...maxBytes && { maxBytes } });
    },
    compare: (repo, from, to) => request("GET", `${repoPath(repo)}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}`),
    comments: (repo, number) => paginate(`${repoPath(repo)}/issues/${number}/comments`, { max: 1e3 }),
    reviews: (repo, number) => paginate(`${repoPath(repo)}/pulls/${number}/reviews`, { max: 1e3 }),
    createComment: (repo, number, body) => request("POST", `${repoPath(repo)}/issues/${number}/comments`, { body: { body } }),
    updateComment: (repo, id, body) => request("PATCH", `${repoPath(repo)}/issues/comments/${id}`, { body: { body } }),
    setStatus: (repo, sha, status) => request("POST", `${repoPath(repo)}/statuses/${encodeURIComponent(sha)}`, { body: status }),
    async permission(repo, login) {
      const got = await request("GET", `${repoPath(repo)}/collaborators/${encodeURIComponent(login)}/permission`, { okMissing: true });
      return got?.permission ?? "none";
    }
  };
}

// src/slatebox.mjs
var SlateboxError = class extends Error {
  constructor(status, code2, message) {
    super(message);
    this.status = status;
    this.code = code2;
  }
};
function createSlatebox({ token, url = "https://app.slatebox.com", fetchImpl = globalThis.fetch, userAgent = "slatebox-architecture-action" } = {}) {
  const base = `${url}`.replace(/\/$/, "");
  async function call(body, key) {
    const res = await fetchImpl(`${base}/api/v1/slates/mermaid`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json", "user-agent": userAgent, ...key && { "idempotency-key": key } },
      body: JSON.stringify(body)
    });
    let json2 = null;
    try {
      json2 = await res.json();
    } catch {
    }
    const problem = json2?.error && typeof json2.error === "object" ? json2.error : json2;
    if (!res.ok) throw new SlateboxError(res.status, problem?.code ?? "error", problem?.message ?? `Slatebox answered ${res.status}.`);
    return json2;
  }
  return {
    /** → { shareId, url, created: boolean } */
    async draw({ mermaid, name, shareId = null, base: base2 = null, key = null }) {
      if (shareId) {
        try {
          const out2 = await call({ mermaid, shareId, sync: true, ...base2 && { base: base2 } }, key && `${key}:sync`);
          return { shareId: out2.shareId, url: out2.url, created: false };
        } catch (error) {
          if (error.status !== 404 && error.status !== 403) throw error;
        }
      }
      const out = await call({ mermaid, name }, key && `${key}:new`);
      return { shareId: out.shareId, url: out.url, created: true };
    }
  };
}

// src/main.mjs
import { readFileSync } from "node:fs";

// src/diff.mjs
import { createHash } from "node:crypto";

// src/core/architecture/glob.mjs
var cache = /* @__PURE__ */ new Map();
function toRegex(pattern) {
  let p = `${pattern}`.trim();
  const anchored = p.startsWith("/") || p.slice(0, -1).includes("/");
  p = p.replace(/^\//, "");
  if (p.endsWith("/")) p += "**";
  let out = "";
  for (let i = 0; i < p.length; i += 1) {
    const ch = p[i];
    if (ch === "*") {
      if (p[i + 1] === "*") {
        const slash = p[i + 2] === "/";
        out += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else out += "[^/]*";
    } else if (ch === "?") out += "[^/]";
    else if (ch === "{") {
      const end = p.indexOf("}", i);
      if (end < 0) out += "\\{";
      else {
        out += `(?:${p.slice(i + 1, end).split(",").map((s) => s.replace(/[.+^$()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")).join("|")})`;
        i = end;
      }
    } else out += ch.replace(/[.+^$()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`${anchored ? "^" : "(?:^|/)"}${out}(?:/.*)?$`);
}
function matchGlob(pattern, path) {
  if (!cache.has(pattern)) {
    if (cache.size > 2e3) cache.clear();
    cache.set(pattern, toRegex(pattern));
  }
  return cache.get(pattern).test(path);
}
var matchAny = (patterns, path) => (patterns || []).some((pattern) => matchGlob(pattern, path));

// src/core/architecture/yaml.mjs
var MAX_DEPTH = 40;
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== "\\") quote = null;
    } else if (ch === '"' || ch === "'") {
      if (i === 0 || /[\s:[{,-]/.test(line[i - 1])) quote = ch;
    } else if (ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}
function splitFlow(inner) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[" || ch === "{") depth += 1;
    else if (ch === "]" || ch === "}") depth -= 1;
    else if (ch === "," && depth === 0) {
      parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(inner.slice(start));
  return parts.map((p) => p.trim()).filter((p) => p !== "");
}
function scalar(raw) {
  let text2 = `${raw}`.trim();
  text2 = text2.replace(/^&[\w-]+\s*/, "").replace(/^!!?[\w/]+\s+/, "");
  if (text2 === "" || text2 === "~" || text2 === "null" || text2 === "Null" || text2 === "NULL") return null;
  if (text2.startsWith('"') && text2.endsWith('"') && text2.length >= 2)
    return text2.slice(1, -1).replace(/\\n/g, "\n").replace(/\\t/g, "	").replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  if (text2.startsWith("'") && text2.endsWith("'") && text2.length >= 2) return text2.slice(1, -1).replace(/''/g, "'");
  if (text2.startsWith("[") && text2.endsWith("]")) return splitFlow(text2.slice(1, -1)).map(scalar);
  if (text2.startsWith("{") && text2.endsWith("}")) {
    const out = {};
    for (const part of splitFlow(text2.slice(1, -1))) {
      const at = keyColon(part);
      if (at < 0) out[part] = null;
      else out[unquote(part.slice(0, at))] = scalar(part.slice(at + 1));
    }
    return out;
  }
  if (/^(true|True|TRUE|yes|on)$/.test(text2)) return true;
  if (/^(false|False|FALSE|no|off)$/.test(text2)) return false;
  if (/^[-+]?\d+$/.test(text2) && text2.length < 16) return Number(text2);
  if (/^[-+]?(\d+\.\d*|\.\d+)([eE][-+]?\d+)?$/.test(text2)) return Number(text2);
  return text2;
}
var unquote = (key) => {
  const k = key.trim();
  if (k.startsWith('"') && k.endsWith('"') || k.startsWith("'") && k.endsWith("'")) return k.slice(1, -1);
  return k;
};
function keyColon(text2) {
  let quote = null;
  let depth = 0;
  for (let i = 0; i < text2.length; i += 1) {
    const ch = text2[i];
    if (quote) {
      if (ch === quote) quote = null;
    } else if ((ch === '"' || ch === "'") && i === 0) quote = ch;
    else if (ch === "[" || ch === "{") depth += 1;
    else if (ch === "]" || ch === "}") depth -= 1;
    else if (ch === ":" && depth === 0 && (i === text2.length - 1 || text2[i + 1] === " " || text2[i + 1] === "	")) return i;
  }
  return -1;
}
function toLines(source) {
  return source.split("\n").map((raw) => {
    const line = stripComment(raw.replace(/\t/g, "  ")).replace(/\s+$/, "");
    return { indent: line.length - line.trimStart().length, text: line.trim(), raw };
  });
}
function parseLines(lines, warnings) {
  let at = 0;
  const skipBlank = () => {
    while (at < lines.length && lines[at].text === "") at += 1;
  };
  function blockScalar(indent, folded) {
    const out = [];
    let inner = null;
    while (at < lines.length) {
      const line = lines[at];
      const rawIndent = line.raw.length - line.raw.trimStart().length;
      if (line.raw.trim() !== "" && rawIndent <= indent) break;
      if (line.raw.trim() !== "" && inner === null) inner = rawIndent;
      out.push(line.raw.slice(inner ?? 0));
      at += 1;
    }
    while (out.length && out[out.length - 1].trim() === "") out.pop();
    return folded ? out.join(" ").replace(/\s+/g, " ").trim() : out.join("\n");
  }
  function value(indent, depth) {
    skipBlank();
    if (at >= lines.length || depth > MAX_DEPTH) return null;
    const first = lines[at];
    if (first.indent < indent) return null;
    if (first.text === "-" || first.text.startsWith("- ")) return sequence(first.indent, depth);
    return mapping(first.indent, depth);
  }
  function inlineAfter(rest, ownIndent, depth) {
    if (rest === "|" || rest === "|-" || rest === "|+") return blockScalar(ownIndent, false);
    if (rest === ">" || rest === ">-" || rest === ">+") return blockScalar(ownIndent, true);
    if (rest === "" || /^&[\w-]+$/.test(rest)) {
      skipBlank();
      if (at < lines.length && (lines[at].indent > ownIndent || lines[at].indent === ownIndent && lines[at].text.startsWith("-"))) return value(lines[at].indent, depth + 1);
      return null;
    }
    return scalar(rest);
  }
  function mapping(indent, depth) {
    const out = {};
    while (at < lines.length) {
      skipBlank();
      if (at >= lines.length) break;
      const line = lines[at];
      if (line.indent < indent) break;
      if (line.indent > indent) {
        warnings.push(line.text.slice(0, 40));
        at += 1;
        continue;
      }
      if (line.text.startsWith("- ") || line.text === "-") break;
      const colon = keyColon(line.text);
      at += 1;
      if (colon < 0) {
        warnings.push(line.text.slice(0, 40));
        continue;
      }
      const key = unquote(line.text.slice(0, colon));
      const rest = line.text.slice(colon + 1).trim();
      if (key === "<<") {
        const merged = inlineAfter(rest, indent, depth);
        if (merged && typeof merged === "object" && !Array.isArray(merged)) Object.assign(out, merged);
        continue;
      }
      out[key] = inlineAfter(rest, indent, depth);
    }
    return out;
  }
  function sequence(indent, depth) {
    const out = [];
    while (at < lines.length) {
      skipBlank();
      if (at >= lines.length) break;
      const line = lines[at];
      if (line.indent !== indent || !(line.text === "-" || line.text.startsWith("- "))) break;
      const rest = line.text === "-" ? "" : line.text.slice(2).trim();
      if (rest === "") {
        at += 1;
        out.push(value(indent + 1, depth + 1));
        continue;
      }
      if (keyColon(rest) > 0 && !rest.startsWith("[") && !rest.startsWith("{") && !rest.startsWith('"') && !rest.startsWith("'")) {
        const inner = line.indent + (line.text.length - rest.length);
        lines[at] = { indent: inner, text: rest, raw: " ".repeat(inner) + rest };
        out.push(mapping(inner, depth + 1));
        continue;
      }
      at += 1;
      out.push(scalar(rest));
    }
    return out;
  }
  return value(0, 0);
}
function parseYamlAll(source) {
  const warnings = [];
  const docs = [];
  let current = [];
  for (const line of toLines(`${source ?? ""}`.replace(/\r\n?/g, "\n"))) {
    if (/^(---|\.\.\.)(\s|$)/.test(line.raw)) {
      if (current.some((l) => l.text !== "")) docs.push(parseLines(current, warnings));
      current = [];
      const after = line.raw.replace(/^---\s*/, "").trim();
      if (after && !line.raw.startsWith("...")) current.push({ indent: 0, text: after, raw: after });
      continue;
    }
    current.push(line);
  }
  if (current.some((l) => l.text !== "")) docs.push(parseLines(current, warnings));
  return { docs, warnings };
}
var parseYaml = (source) => parseYamlAll(source).docs[0] ?? null;

// src/core/architecture/extract/codeowners.mjs
var match = (path) => /^(?:\.github\/|docs\/)?CODEOWNERS$/.test(path);
function parseCodeowners(text2) {
  const rules = [];
  for (const raw of `${text2 ?? ""}`.split("\n")) {
    const line = raw.replace(/(^|\s)#.*$/, "").trim();
    if (!line) continue;
    const [pattern, ...owners] = line.split(/\s+/);
    rules.push({ pattern, owners: owners.filter((o) => /^@|@/.test(o)).slice(0, 5) });
  }
  return rules;
}
function ownersOf(rules, path) {
  let owners = [];
  for (const rule of rules || []) if (matchGlob(rule.pattern, path)) owners = rule.owners;
  return owners;
}
function moduleOwner(rules, files) {
  const counts = /* @__PURE__ */ new Map();
  for (const file of files) {
    const owner = ownersOf(rules, file)[0];
    if (owner) counts.set(owner, (counts.get(owner) || 0) + 1);
  }
  let best = null;
  for (const [owner, n] of counts) if (!best || n > best[1] || n === best[1] && owner < best[0]) best = [owner, n];
  return best ? best[0] : null;
}

// src/core/architecture/extract/paths.mjs
function normalize(path) {
  const out = [];
  for (const part of `${path}`.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}
var dirname = (path) => path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
var joinPath = (...parts) => normalize(parts.filter((p) => p !== "" && p != null).join("/"));
function lineAt(text2, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < text2.length; i += 1) if (text2.charCodeAt(i) === 10) line += 1;
  return line;
}

// src/core/architecture/context.mjs
var contextPath = (path) => /(?:^|\/)(package\.json|pnpm-workspace\.ya?ml|tsconfig(?:\.[\w-]+)?\.json|jsconfig\.json|go\.mod|Cargo\.toml|pyproject\.toml|setup\.cfg)$/.test(path) || match(path);
function json(text2) {
  try {
    return JSON.parse(text2);
  } catch {
    try {
      return JSON.parse(text2.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'])\/\/[^\n]*/g, "$1").replace(/,(\s*[}\]])/g, "$1"));
    } catch {
      return null;
    }
  }
}
var tomlString = (text2, section, key) => {
  const at = text2.search(new RegExp(`^\\[${section.replace(/\./g, "\\.")}\\]\\s*$`, "m"));
  if (at < 0) return null;
  const rest = text2.slice(at).split("\n").slice(1);
  for (const line of rest) {
    if (/^\s*\[/.test(line)) break;
    const m = line.match(new RegExp(`^\\s*${key}\\s*=\\s*"([^"]*)"`));
    if (m) return m[1];
  }
  return null;
};
var tomlList = (text2, section, key) => {
  const at = text2.search(new RegExp(`^\\[${section.replace(/\./g, "\\.")}\\]\\s*$`, "m"));
  if (at < 0) return [];
  const m = text2.slice(at).match(new RegExp(`^\\s*${key}\\s*=\\s*\\[([\\s\\S]*?)\\]`, "m"));
  return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : [];
};
function readContext(files) {
  const context = { packages: [], tsPaths: {}, tsBase: "", goModules: [], crates: [], pythonRoots: [], codeowners: [], workspaceGlobs: [] };
  const get = (path) => files.get(path) ?? null;
  const root = json(get("package.json") || "") || {};
  const globs = Array.isArray(root.workspaces) ? root.workspaces : Array.isArray(root.workspaces?.packages) ? root.workspaces.packages : [];
  const pnpm = get("pnpm-workspace.yaml") ?? get("pnpm-workspace.yml");
  if (pnpm) for (const g of parseYaml(pnpm)?.packages || []) globs.push(`${g}`);
  context.workspaceGlobs = globs.filter((g) => !`${g}`.startsWith("!"));
  for (const [path, text2] of files) {
    if (!path.endsWith("package.json") || path === "package.json") continue;
    const dir = dirname(path);
    if (!context.workspaceGlobs.some((g) => matchGlob(`/${g.replace(/\/$/, "")}`, dir) && dir.split("/").length === `${g}`.replace(/\/$/, "").split("/").length)) continue;
    const pkg = json(text2);
    if (pkg?.name) context.packages.push({ name: `${pkg.name}`, dir });
  }
  context.packages.sort((a, b) => a.dir < b.dir ? -1 : 1);
  const ts = json(get("tsconfig.json") || get("jsconfig.json") || "") || {};
  if (ts.compilerOptions?.paths && typeof ts.compilerOptions.paths === "object") {
    context.tsPaths = Object.fromEntries(Object.entries(ts.compilerOptions.paths).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, v.map(String)]));
    context.tsBase = `${ts.compilerOptions.baseUrl ?? "."}`.replace(/^\.\/?/, "");
  }
  for (const [path, text2] of files) {
    if (path.endsWith("go.mod")) {
      const module = text2.match(/^\s*module\s+(\S+)/m)?.[1];
      if (module) context.goModules.push({ module, dir: dirname(path) });
    }
    if (path.endsWith("Cargo.toml")) {
      const name = tomlString(text2, "package", "name");
      if (name) context.crates.push({ name, dir: dirname(path) });
    }
    if (path.endsWith("pyproject.toml") || path.endsWith("setup.cfg")) {
      const dirOption = text2.match(/^\s*package_dir\s*=\s*\n?\s*=\s*(\S+)/m);
      const where = [...tomlList(text2, "tool.setuptools.packages.find", "where"), ...dirOption ? [dirOption[1]] : []];
      for (const w of where) context.pythonRoots.push(joinPath(dirname(path), w));
    }
    if (match(path) && !context.codeowners.length) context.codeowners = parseCodeowners(text2);
  }
  const cargo = get("Cargo.toml");
  const members = cargo ? tomlList(cargo, "workspace", "members") : [];
  if (members.length) context.crates = context.crates.filter((c) => members.some((m) => matchGlob(`/${m}`, c.dir)));
  context.goModules.sort((a, b) => b.module.length - a.module.length);
  return context;
}
function patchContext(context, changes) {
  const next = structuredClone(context);
  for (const { path, text: text2 } of changes) {
    if (["package.json", "pnpm-workspace.yaml", "pnpm-workspace.yml", "Cargo.toml"].includes(path) || /(?:^|\/)(pyproject\.toml|setup\.cfg)$/.test(path)) return null;
    const dir = dirname(path);
    if (path.endsWith("package.json")) {
      next.packages = next.packages.filter((p) => p.dir !== dir);
      const inWorkspace = next.workspaceGlobs.some((g) => matchGlob(`/${g.replace(/\/$/, "")}`, dir) && dir.split("/").length === `${g}`.replace(/\/$/, "").split("/").length);
      const pkg = text2 === null ? null : json(text2);
      if (inWorkspace && pkg?.name) next.packages.push({ name: `${pkg.name}`, dir });
      next.packages.sort((a, b) => a.dir < b.dir ? -1 : 1);
    } else if (/(?:^|\/)(tsconfig(?:\.[\w-]+)?|jsconfig)\.json$/.test(path)) {
      if (dir !== "") continue;
      return null;
    } else if (path.endsWith("go.mod")) {
      next.goModules = next.goModules.filter((m) => m.dir !== dir);
      const module = text2?.match(/^\s*module\s+(\S+)/m)?.[1];
      if (module) next.goModules.push({ module, dir });
      next.goModules.sort((a, b) => b.module.length - a.module.length);
    } else if (path.endsWith("Cargo.toml")) {
      next.crates = next.crates.filter((c) => c.dir !== dir);
      const name = text2 ? tomlString(text2, "package", "name") : null;
      if (name) next.crates.push({ name, dir });
    } else if (match(path)) {
      next.codeowners = text2 === null ? [] : parseCodeowners(text2);
    }
  }
  return next;
}

// src/core/architecture/extract/cycles.mjs
function findCycles(nodes, edges) {
  const out = new Map(nodes.map((n) => [n, []]));
  for (const e of edges) if (out.has(e.from) && out.has(e.to) && e.from !== e.to) out.get(e.from).push(e.to);
  let index = 0;
  const indexOf = /* @__PURE__ */ new Map();
  const low = /* @__PURE__ */ new Map();
  const onStack = /* @__PURE__ */ new Set();
  const stack = [];
  const components = [];
  for (const start of nodes) {
    if (indexOf.has(start)) continue;
    const work = [[start, 0]];
    indexOf.set(start, index);
    low.set(start, index);
    index += 1;
    stack.push(start);
    onStack.add(start);
    while (work.length) {
      const frame = work[work.length - 1];
      const [v, i] = frame;
      const next = out.get(v);
      if (i < next.length) {
        frame[1] += 1;
        const w = next[i];
        if (!indexOf.has(w)) {
          indexOf.set(w, index);
          low.set(w, index);
          index += 1;
          stack.push(w);
          onStack.add(w);
          work.push([w, 0]);
        } else if (onStack.has(w)) low.set(v, Math.min(low.get(v), indexOf.get(w)));
        continue;
      }
      work.pop();
      if (work.length) {
        const parent = work[work.length - 1][0];
        low.set(parent, Math.min(low.get(parent), low.get(v)));
      }
      if (low.get(v) === indexOf.get(v)) {
        const component = [];
        let w;
        do {
          w = stack.pop();
          onStack.delete(w);
          component.push(w);
        } while (w !== v);
        if (component.length > 1) components.push(component.sort());
      }
    }
  }
  return components.sort((a, b) => a[0] < b[0] ? -1 : 1);
}
function hotspots(nodes, edges, top = 3) {
  const fanIn = new Map(nodes.map((n) => [n, 0]));
  const fanOut = new Map(nodes.map((n) => [n, 0]));
  for (const e of edges) {
    if (fanIn.has(e.to)) fanIn.set(e.to, fanIn.get(e.to) + 1);
    if (fanOut.has(e.from)) fanOut.set(e.from, fanOut.get(e.from) + 1);
  }
  const rank = (m) => [...m].filter(([, n]) => n >= 3).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, top).map(([key, count]) => ({ key, count }));
  return { fanIn: rank(fanIn), fanOut: rank(fanOut) };
}

// src/core/architecture/extract/js.mjs
var js_exports = {};
__export(js_exports, {
  extract: () => extract,
  match: () => match2,
  resolve: () => resolve
});
var match2 = (path) => /\.(?:[cm]?[jt]sx?)$/.test(path) && !/\.d\.[cm]?ts$/.test(path);
var stripComments = (text2) => text2.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:\\'"`])\/\/[^\n]*/g, "$1");
function extract(path, text2) {
  const source = stripComments(text2);
  const found = /* @__PURE__ */ new Set();
  const patterns = [
    /(?:^|[^\w$.])(?:import|export)\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?['"]([^'"\n]+)['"]/g,
    /(?:^|[^\w$.])require\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g,
    /(?:^|[^\w$.])import\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g
  ];
  for (const re of patterns) for (const m of source.matchAll(re)) found.add(m[1]);
  return { lang: "js", imports: [...found].sort() };
}
var BUILTINS = /* @__PURE__ */ new Set(["assert", "buffer", "child_process", "cluster", "crypto", "dns", "events", "fs", "http", "http2", "https", "net", "os", "path", "perf_hooks", "process", "querystring", "readline", "stream", "string_decoder", "timers", "tls", "url", "util", "v8", "vm", "worker_threads", "zlib"]);
var EXTENSIONS = ["", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts", "/index.ts", "/index.tsx", "/index.js", "/index.jsx", "/index.mjs"];
function resolveFile(base, exists) {
  for (const ext of EXTENSIONS) {
    const candidate = normalize(base + ext);
    if (exists(candidate)) return candidate;
  }
  return null;
}
function resolve(spec, from, { exists, context }) {
  if (spec.startsWith("node:") || BUILTINS.has(spec.split("/")[0])) return null;
  if (spec.startsWith(".") || spec.startsWith("/")) {
    const path = resolveFile(spec.startsWith("/") ? spec.slice(1) : joinPath(dirname(from), spec), exists);
    return path ? { path } : { dir: normalize(joinPath(dirname(from), spec)) };
  }
  for (const [alias, targets] of Object.entries(context?.tsPaths || {})) {
    const star = alias.endsWith("*");
    const head = star ? alias.slice(0, -1) : alias;
    if (star ? spec.startsWith(head) : spec === alias) {
      for (const target of targets) {
        const filled = star ? target.replace("*", spec.slice(head.length)) : target;
        const path = resolveFile(normalize(joinPath(context.tsBase || "", filled)), exists);
        if (path) return { path };
      }
    }
  }
  const parts = spec.split("/");
  const name = spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const pkg = (context?.packages || []).find((p) => p.name === name);
  if (pkg) {
    const rest = spec.slice(name.length).replace(/^\//, "");
    const path = rest ? resolveFile(joinPath(pkg.dir, rest), exists) || resolveFile(joinPath(pkg.dir, `src/${rest}`), exists) : null;
    return path ? { path } : { dir: pkg.dir };
  }
  return { pkg: name };
}

// src/core/architecture/extract/python.mjs
var python_exports = {};
__export(python_exports, {
  extract: () => extract2,
  match: () => match3,
  resolve: () => resolve2
});
var match3 = (path) => path.endsWith(".py");
function extract2(path, text2) {
  const imports = /* @__PURE__ */ new Set();
  const source = text2.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''/g, "");
  for (const m of source.matchAll(/^[ \t]*import[ \t]+([\w.]+(?:[ \t]*,[ \t]*[\w.]+)*)/gm))
    for (const name of m[1].split(",")) imports.add(name.trim().split(/\s+as\s+/)[0]);
  for (const m of source.matchAll(/^[ \t]*from[ \t]+(\.*[\w.]*)[ \t]+import[ \t]+\(?([\w*, \t]+)/gm)) {
    const names = m[2].split(",").map((n) => n.trim().split(/\s+as\s+/)[0]).filter((n) => n && n !== "*");
    imports.add(m[1]);
    for (const name of names) imports.add(`${m[1]}${m[1].endsWith(".") ? "" : "."}${name}`);
  }
  return { lang: "python", imports: [...imports].filter(Boolean).sort() };
}
var STDLIB = /* @__PURE__ */ new Set(["os", "sys", "re", "json", "typing", "datetime", "time", "logging", "collections", "itertools", "functools", "pathlib", "subprocess", "asyncio", "dataclasses", "enum", "abc", "math", "random", "uuid", "unittest", "io", "contextlib", "copy", "hashlib", "base64", "urllib", "http", "threading", "tempfile", "shutil", "argparse", "inspect", "traceback", "decimal", "string", "textwrap", "warnings", "weakref", "socket", "csv", "pickle", "glob", "operator", "types", "__future__"]);
function resolve2(spec, from, { exists, context }) {
  let dotted = spec;
  let roots = ["", "src", ...context?.pythonRoots || []];
  if (spec.startsWith(".")) {
    const ups = spec.match(/^\.+/)[0].length;
    let base = dirname(from);
    for (let k = 1; k < ups; k += 1) base = dirname(base);
    dotted = spec.slice(ups);
    roots = [base];
  } else if (STDLIB.has(spec.split(".")[0])) return null;
  const rel = dotted.replace(/\./g, "/");
  for (const root of roots) {
    for (const candidate of rel ? [`${rel}.py`, `${rel}/__init__.py`] : ["__init__.py"]) {
      const path = joinPath(root, candidate);
      if (exists(path)) return { path };
    }
  }
  if (spec.startsWith(".")) return null;
  return { pkg: spec.split(".")[0] };
}

// src/core/architecture/extract/go.mjs
var go_exports = {};
__export(go_exports, {
  extract: () => extract3,
  match: () => match4,
  resolve: () => resolve3
});
var match4 = (path) => path.endsWith(".go") && !path.endsWith("_test.go") && !path.endsWith(".pb.go");
function extract3(path, text2) {
  const imports = /* @__PURE__ */ new Set();
  const source = text2.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  for (const m of source.matchAll(/^\s*import\s+(?:[\w.]+\s+)?"([^"]+)"/gm)) imports.add(m[1]);
  for (const block of source.matchAll(/^\s*import\s*\(([\s\S]*?)\)/gm))
    for (const m of block[1].matchAll(/(?:^|\n)\s*(?:[\w.]+\s+)?"([^"]+)"/g)) imports.add(m[1]);
  return { lang: "go", imports: [...imports].sort() };
}
function resolve3(spec, from, { context }) {
  if (!spec.split("/")[0].includes(".")) return null;
  for (const mod of context?.goModules || []) {
    if (spec === mod.module || spec.startsWith(`${mod.module}/`)) {
      const rel = spec.slice(mod.module.length).replace(/^\//, "");
      const dir = [mod.dir, rel].filter(Boolean).join("/");
      return { dir };
    }
  }
  return { pkg: spec.split("/").slice(0, 3).join("/") };
}

// src/core/architecture/extract/java.mjs
var java_exports = {};
__export(java_exports, {
  extract: () => extract4,
  match: () => match5,
  resolve: () => resolve4
});
var match5 = (path) => /\.(java|kt)$/.test(path);
function extract4(path, text2) {
  const source = text2.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const pkg = source.match(/^\s*package\s+([\w.]+)/m)?.[1] ?? null;
  const imports = /* @__PURE__ */ new Set();
  for (const m of source.matchAll(/^\s*import\s+(?:static\s+)?([\w.]+)(\.\*)?\s*;?/gm)) {
    const parts = m[1].split(".");
    while (parts.length > 1 && /^[A-Z_]/.test(parts[parts.length - 1])) parts.pop();
    imports.add(parts.join("."));
  }
  return { lang: "java", package: pkg, imports: [...imports].sort() };
}
function resolve4(spec, from, { packages }) {
  if (/^(java|javax|kotlin|kotlinx)\./.test(spec) || ["java", "javax", "kotlin"].includes(spec)) return null;
  const files = packages.get(spec);
  if (files?.length) return { path: files[0], files };
  return { pkg: spec.split(".").slice(0, 2).join(".") };
}

// src/core/architecture/extract/rust.mjs
var rust_exports = {};
__export(rust_exports, {
  extract: () => extract5,
  match: () => match6,
  resolve: () => resolve5
});
var match6 = (path) => path.endsWith(".rs");
function extract5(path, text2) {
  const source = text2.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const imports = /* @__PURE__ */ new Set();
  for (const m of source.matchAll(/^\s*(?:pub(?:\([\w ]+\))?\s+)?use\s+([\w:]+)/gm)) imports.add(m[1]);
  for (const m of source.matchAll(/^\s*(?:pub(?:\([\w ]+\))?\s+)?mod\s+(\w+)\s*;/gm)) imports.add(`mod:${m[1]}`);
  return { lang: "rust", imports: [...imports].sort() };
}
var STD = /* @__PURE__ */ new Set(["std", "core", "alloc", "self", "super"]);
function resolve5(spec, from, { exists, context }) {
  const crate = (context?.crates || []).find((c) => from === c.dir || from.startsWith(`${c.dir}/`) || c.dir === "");
  if (spec.startsWith("mod:")) {
    const name = spec.slice(4);
    const here = dirname(from);
    const own = /(?:^|\/)(?:mod|lib|main)\.rs$/.test(from) ? here : joinPath(here, from.split("/").pop().replace(/\.rs$/, ""));
    for (const path of [joinPath(own, `${name}.rs`), joinPath(own, name, "mod.rs")]) if (exists(path)) return { path };
    return null;
  }
  const parts = spec.split("::");
  if (parts[0] === "crate" && crate) {
    const src = joinPath(crate.dir, "src");
    for (let k = parts.length; k > 1; k -= 1) {
      const rel = parts.slice(1, k).join("/");
      for (const path of [joinPath(src, `${rel}.rs`), joinPath(src, rel, "mod.rs")]) if (exists(path)) return { path };
    }
    return null;
  }
  if (STD.has(parts[0])) return null;
  const member = (context?.crates || []).find((c) => c.name.replace(/-/g, "_") === parts[0]);
  if (member) return { dir: member.dir };
  return { pkg: parts[0] };
}

// src/core/architecture/extract/ruby.mjs
var ruby_exports = {};
__export(ruby_exports, {
  extract: () => extract6,
  match: () => match7,
  resolve: () => resolve6
});
var match7 = (path) => path.endsWith(".rb") && !/(?:^|\/)config\/routes\.rb$/.test(path);
function extract6(path, text2) {
  const imports = /* @__PURE__ */ new Set();
  for (const m of text2.matchAll(/^\s*require_relative\s+['"]([^'"]+)['"]/gm)) imports.add(`./${m[1]}`);
  for (const m of text2.matchAll(/^\s*require\s+['"]([^'"]+)['"]/gm)) imports.add(m[1]);
  return { lang: "ruby", imports: [...imports].sort() };
}
function resolve6(spec, from, { exists }) {
  if (spec.startsWith("./")) {
    const base = joinPath(dirname(from), spec.slice(2));
    const path = base.endsWith(".rb") ? base : `${base}.rb`;
    return exists(path) ? { path } : null;
  }
  for (const path of [joinPath("lib", `${spec}.rb`), joinPath("app", `${spec}.rb`)]) if (exists(path)) return { path };
  return { pkg: spec.split("/")[0] };
}

// src/core/architecture/extract/compose.mjs
var compose_exports = {};
__export(compose_exports, {
  extract: () => extract7,
  match: () => match8
});

// src/core/architecture/extract/kinds.mjs
var STORES = /\b(postgres(?:ql)?|postgis|mysql|mariadb|mongo(?:db)?|redis|valkey|memcached|elasticsearch|opensearch|cassandra|scylla|clickhouse|minio|dynamodb|cockroach(?:db)?|couchdb|neo4j|influxdb|timescale(?:db)?|sqlite|mssql|sqlserver|oracle)\b/i;
var QUEUES = /\b(kafka|rabbitmq|nats|activemq|pulsar|redpanda|sqs|zookeeper|kinesis|pubsub|nsq|beanstalkd)\b/i;
function kindOf(image, name = "") {
  const words = `${image ?? ""} ${name}`.replace(/[/:._-]+/g, " ");
  if (QUEUES.test(words)) return "queue";
  if (STORES.test(words)) return "store";
  return "service";
}
var SCHEMES = {
  postgres: "sql",
  postgresql: "sql",
  mysql: "sql",
  mariadb: "sql",
  mssql: "sql",
  sqlserver: "sql",
  mongodb: "mongo",
  "mongodb+srv": "mongo",
  redis: "redis",
  rediss: "redis",
  amqp: "amqp",
  amqps: "amqp",
  kafka: "kafka",
  nats: "nats",
  http: "http",
  https: "http",
  grpc: "grpc",
  ws: "ws",
  wss: "ws"
};
function protocolOf(value) {
  const scheme = `${value ?? ""}`.match(/^([a-z][a-z0-9+.-]*):\/\//i)?.[1]?.toLowerCase();
  return scheme ? SCHEMES[scheme] ?? null : null;
}
function defaultProtocol(kind, image = "") {
  if (kind === "store") return /redis|valkey|memcached/i.test(image) ? "redis" : /mongo/i.test(image) ? "mongo" : /elastic|opensearch/i.test(image) ? "http" : "sql";
  if (kind === "queue") return /kafka|redpanda/i.test(image) ? "kafka" : /nats/i.test(image) ? "nats" : "amqp";
  return null;
}

// src/core/architecture/extract/compose.mjs
var match8 = (path) => /(?:^|\/)(?:docker-)?compose(?:[.-][\w.-]+)?\.ya?ml$/i.test(path);
function envValues(environment) {
  if (Array.isArray(environment)) return environment.map((e) => `${e ?? ""}`).map((e) => [e.split("=")[0], e.includes("=") ? e.slice(e.indexOf("=") + 1) : ""]);
  if (environment && typeof environment === "object") return Object.entries(environment).map(([k, v]) => [k, `${v ?? ""}`]);
  return [];
}
function namedHosts(value, names) {
  const found = /* @__PURE__ */ new Set();
  const text2 = `${value}`;
  const url = text2.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^:/?#,]+)/i);
  if (url && names.has(url[1])) found.add(url[1]);
  for (const part of text2.split(/[,\s]+/)) {
    const host = part.split(":")[0];
    if (names.has(host)) found.add(host);
  }
  return [...found];
}
function extract7(path, text2) {
  const doc = parseYaml(text2);
  const services = doc && typeof doc.services === "object" && doc.services && !Array.isArray(doc.services) ? doc.services : {};
  const names = new Set(Object.keys(services));
  const out = [];
  for (const [name, spec] of Object.entries(services)) {
    const s = spec && typeof spec === "object" ? spec : {};
    const image = typeof s.image === "string" ? s.image : "";
    const refs = /* @__PURE__ */ new Map();
    const add = (to, protocol, via) => {
      if (to === name || !names.has(to)) return;
      if (!refs.has(to) || protocol && !refs.get(to).protocol) refs.set(to, { to, protocol: protocol ?? null, via });
    };
    const deps = Array.isArray(s.depends_on) ? s.depends_on : s.depends_on && typeof s.depends_on === "object" ? Object.keys(s.depends_on) : [];
    for (const dep of deps) add(`${dep}`, null, "depends_on");
    for (const link of Array.isArray(s.links) ? s.links : []) add(`${link}`.split(":")[0], null, "links");
    for (const [key, value] of envValues(s.environment)) for (const host of namedHosts(value, names)) add(host, protocolOf(value), `env ${key}`);
    const build = typeof s.build === "string" ? s.build : typeof s.build?.context === "string" ? s.build.context : null;
    out.push({ name, kind: kindOf(image, name), image: image || null, build: build ? build.replace(/^\.\//, "") : null, refs: [...refs.values()] });
  }
  const byName = new Map(out.map((s) => [s.name, s]));
  for (const svc of out) for (const ref of svc.refs) if (!ref.protocol) ref.protocol = defaultProtocol(byName.get(ref.to).kind, byName.get(ref.to).image ?? "");
  return { services: out.map((s) => ({ ...s, source: "compose" })) };
}

// src/core/architecture/extract/k8s.mjs
var k8s_exports = {};
__export(k8s_exports, {
  extract: () => extract8,
  joinK8s: () => joinK8s,
  match: () => match9
});
var WORKLOADS = /* @__PURE__ */ new Set(["Deployment", "StatefulSet", "DaemonSet", "CronJob", "Job", "ReplicaSet"]);
var match9 = (path) => /\.ya?ml$/i.test(path) && !/(?:^|\/)templates\//.test(path) && !/(?:^|\/)(?:docker-)?compose/i.test(path);
var isObject = (v) => v && typeof v === "object" && !Array.isArray(v);
function podSpec(doc) {
  if (doc.kind === "CronJob") return doc.spec?.jobTemplate?.spec?.template?.spec;
  return doc.spec?.template?.spec;
}
function extract8(path, text2) {
  if (!/^\s*kind\s*:/m.test(text2) || !/^\s*apiVersion\s*:/m.test(text2)) return {};
  const objects = [];
  for (const doc of parseYamlAll(text2).docs) {
    if (!isObject(doc) || typeof doc.kind !== "string" || !isObject(doc.metadata)) continue;
    const name = `${doc.metadata.name ?? ""}`;
    if (!name) continue;
    const ns = `${doc.metadata.namespace ?? "default"}`;
    if (WORKLOADS.has(doc.kind)) {
      const pod = podSpec(doc) || {};
      const containers = Array.isArray(pod.containers) ? pod.containers : [];
      const env = containers.flatMap((c) => Array.isArray(c?.env) ? c.env : []).filter((e) => e && typeof e.value === "string").map((e) => [e.name, e.value]);
      const labels = { ...doc.spec?.template?.metadata?.labels || {}, ...doc.kind === "CronJob" ? doc.spec?.jobTemplate?.spec?.template?.metadata?.labels || {} : {} };
      objects.push({ type: "workload", kind: doc.kind, name, ns, labels, image: `${containers[0]?.image ?? ""}`, env });
    } else if (doc.kind === "Service") {
      objects.push({ type: "service", name, ns, selector: isObject(doc.spec?.selector) ? doc.spec.selector : {}, external: doc.spec?.type === "ExternalName" ? `${doc.spec.externalName ?? ""}` : null });
    } else if (doc.kind === "Ingress") {
      const backends = [];
      const take = (b) => {
        const svc = b?.service?.name ?? b?.serviceName;
        if (svc) backends.push(`${svc}`);
      };
      take(doc.spec?.defaultBackend ?? doc.spec?.backend);
      for (const rule of Array.isArray(doc.spec?.rules) ? doc.spec.rules : [])
        for (const p of Array.isArray(rule?.http?.paths) ? rule.http.paths : []) take(p?.backend);
      const hosts = (Array.isArray(doc.spec?.rules) ? doc.spec.rules : []).map((r) => r?.host).filter(Boolean);
      objects.push({ type: "ingress", name, ns, hosts, backends: [...new Set(backends)] });
    }
  }
  return objects.length ? { k8s: objects } : {};
}
function joinK8s(objects) {
  const workloads = objects.filter((o) => o.type === "workload");
  const services = objects.filter((o) => o.type === "service");
  const matches = (selector, labels) => Object.keys(selector).length > 0 && Object.entries(selector).every(([k, v]) => `${labels?.[k]}` === `${v}`);
  const serviceTargets = /* @__PURE__ */ new Map();
  for (const svc of services) {
    const targets = workloads.filter((w) => w.ns === svc.ns && matches(svc.selector, w.labels)).map((w) => w.name);
    serviceTargets.set(`${svc.ns}/${svc.name}`, targets.length ? targets : svc.external ? [svc.name] : []);
  }
  const out = /* @__PURE__ */ new Map();
  for (const w of workloads) out.set(w.name, { name: w.name, kind: kindOf(w.image, w.name), image: w.image || null, refs: [], source: "k8s" });
  for (const svc of services) if (svc.external && !out.has(svc.name)) out.set(svc.name, { name: svc.name, kind: "external", image: null, refs: [], source: "k8s" });
  const resolveHost = (host, ns) => {
    const parts = host.split(".");
    const svcNs = parts.length >= 2 && parts[1] !== "svc" ? parts[1] : ns;
    return serviceTargets.get(`${svcNs}/${parts[0]}`) || [];
  };
  for (const w of workloads) {
    const me = out.get(w.name);
    for (const [, value] of w.env) {
      const host = value.match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^@/]*@)?([^:/?#,]+)/i)?.[1] ?? value.split(":")[0];
      if (!/^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9-]+)*$/.test(host)) continue;
      for (const target of resolveHost(host, w.ns)) {
        if (target === w.name || me.refs.some((r) => r.to === target)) continue;
        me.refs.push({ to: target, protocol: protocolOf(value) ?? defaultProtocol(out.get(target)?.kind, out.get(target)?.image ?? ""), via: "env" });
      }
    }
  }
  for (const ing of objects.filter((o) => o.type === "ingress")) {
    const name = `ingress:${ing.name}`;
    const refs = ing.backends.flatMap((b) => serviceTargets.get(`${ing.ns}/${b}`) || []).map((to) => ({ to, protocol: "http", via: "ingress" }));
    out.set(name, { name, label: ing.hosts[0] || ing.name, kind: "ingress", image: null, refs, source: "k8s" });
  }
  return [...out.values()];
}

// src/core/architecture/extract/helm.mjs
var helm_exports = {};
__export(helm_exports, {
  extract: () => extract9,
  match: () => match10
});
var match10 = (path) => /(?:^|\/)Chart\.ya?ml$/.test(path);
function extract9(path, text2) {
  const doc = parseYaml(text2) || {};
  const name = `${doc.name ?? ""}`;
  if (!name) return {};
  const deps = (Array.isArray(doc.dependencies) ? doc.dependencies : []).map((d) => `${d?.name ?? ""}`).filter(Boolean);
  const services = [
    { name: `chart:${name}`, label: name, kind: "service", image: null, refs: deps.map((d) => ({ to: `chart:${d}`, protocol: null, via: "helm" })), source: "helm" },
    ...deps.map((d) => ({ name: `chart:${d}`, label: d, kind: kindOf(d, d) === "service" ? "external" : kindOf(d, d), image: null, refs: [], source: "helm" }))
  ];
  return { services, warnings: [`Helm charts are read from Chart.yaml only; templates in ${path.replace(/Chart\.ya?ml$/, "")}templates are not rendered.`] };
}

// src/core/architecture/extract/terraform.mjs
var terraform_exports = {};
__export(terraform_exports, {
  extract: () => extract10,
  joinTerraform: () => joinTerraform,
  match: () => match11,
  tfKind: () => tfKind
});
var match11 = (path) => path.endsWith(".tf");
var TYPES = [
  [/^aws_lambda_function$|^google_cloudfunctions2?_function$|^azurerm_(linux_|windows_)?function_app$/, "function"],
  [/^aws_(db_instance|rds_cluster|dynamodb_table|s3_bucket|elasticache_cluster|elasticache_replication_group|docdb_cluster|opensearch_domain)$|^google_(sql_database_instance|storage_bucket|bigtable_instance|spanner_instance|redis_instance|firestore_database)$|^azurerm_(\w*sql\w*server|cosmosdb_account|storage_account|redis_cache)$/, "store"],
  [/^aws_(sqs_queue|sns_topic|kinesis_stream|msk_cluster|mq_broker)$|^google_pubsub_(topic|subscription)$|^azurerm_(servicebus_\w+|eventhub\w*)$/, "queue"],
  [/^aws_(lb|alb|elb|api_gateway_rest_api|apigatewayv2_api|cloudfront_distribution)$|^google_compute_(url_map|global_forwarding_rule)$|^azurerm_(application_gateway|api_management|frontdoor\w*)$/, "ingress"],
  [/^aws_(ecs_service|eks_cluster|instance|apprunner_service|elastic_beanstalk_environment)$|^google_(cloud_run_service|cloud_run_v2_service|container_cluster|compute_instance|app_engine\w*)$|^azurerm_(linux_web_app|windows_web_app|container_app|kubernetes_cluster|app_service)$/, "service"]
];
var tfKind = (type) => TYPES.find(([re]) => re.test(type))?.[1] ?? null;
function blockBody(text2, open) {
  let depth = 0;
  let quote = false;
  for (let i = open; i < text2.length; i += 1) {
    const ch = text2[i];
    if (quote) {
      if (ch === '"' && text2[i - 1] !== "\\") quote = false;
      continue;
    }
    if (ch === '"') quote = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text2.slice(open + 1, i);
    }
  }
  return text2.slice(open + 1);
}
function extract10(path, text2) {
  const source = text2.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)(#|\/\/)[^\n]*/g, "$1");
  const blocks = [];
  for (const m of source.matchAll(/^\s*(resource|module)\s+"([\w-]+)"(?:\s+"([\w-]+)")?\s*\{/gm)) {
    const body = blockBody(source, m.index + m[0].length - 1);
    const id = m[1] === "module" ? `module.${m[2]}` : `${m[2]}.${m[3]}`;
    const refs = /* @__PURE__ */ new Set();
    for (const r of body.matchAll(/\b(module\.[\w-]+|[a-z][a-z0-9]*_[\w]+\.[\w-]+)\./g)) if (!r[1].startsWith("var.") && !r[1].startsWith("local.") && !r[1].startsWith("data.")) refs.add(r[1]);
    const src = m[1] === "module" ? body.match(/^\s*source\s*=\s*"([^"]+)"/m)?.[1] ?? null : null;
    blocks.push({ id, type: m[1] === "module" ? "module" : m[2], name: m[1] === "module" ? m[2] : m[3], refs: [...refs].filter((r) => r !== id).sort(), source: src });
  }
  return blocks.length ? { terraform: blocks } : {};
}
function joinTerraform(blocks) {
  const kept = /* @__PURE__ */ new Map();
  for (const b of blocks) {
    const kind = b.type === "module" ? "service" : tfKind(b.type);
    if (!kind) continue;
    kept.set(b.id, { name: b.id, label: b.type === "module" ? `module ${b.name}` : `${b.name} (${b.type.replace(/^(aws|google|azurerm)_/, "")})`, kind, image: null, provider: b.type === "module" ? "module" : b.type.split("_")[0], refs: [], source: "tf" });
  }
  for (const b of blocks) {
    const me = kept.get(b.id);
    if (!me) continue;
    for (const r of b.refs) if (kept.has(r) && !me.refs.some((x) => x.to === r)) me.refs.push({ to: r, protocol: null, via: "reference" });
  }
  return [...kept.values()];
}

// src/core/architecture/extract/serverless.mjs
var serverless_exports = {};
__export(serverless_exports, {
  extract: () => extract11,
  match: () => match12
});
var match12 = (path) => /(?:^|\/)(serverless\.ya?ml|template\.ya?ml|samconfig\.ya?ml)$/i.test(path) && !/samconfig/i.test(path);
var queueName = (arn) => `${arn ?? ""}`.split(":").pop().replace(/[^\w.-]/g, "") || null;
function extract11(path, text2) {
  if (!/(^|\n)\s*(functions|Resources)\s*:/.test(text2)) return {};
  const doc = parseYaml(text2) || {};
  const services = [];
  const endpoints = [];
  const fn = (name, events) => {
    const refs = [];
    for (const event of events) {
      if (!event || typeof event !== "object") continue;
      const [type, spec] = Object.entries(event)[0] || [];
      if (!type) continue;
      if (["http", "httpApi", "Api", "HttpApi"].includes(type)) {
        const s = typeof spec === "string" ? { method: spec.split(" ")[0], path: spec.split(" ")[1] } : spec?.Properties ?? spec ?? {};
        const method = `${s.method ?? s.Method ?? "ANY"}`.toUpperCase();
        const route = `${s.path ?? s.Path ?? "/"}`;
        endpoints.push({ method, path: route.startsWith("/") ? route : `/${route}`, group: name, file: path, line: null, source: "serverless" });
      } else if (["sqs", "SQS", "sns", "SNS", "stream", "Kinesis", "kafka", "MSK"].includes(type)) {
        const arn = typeof spec === "string" ? spec : spec?.arn ?? spec?.Properties?.Queue ?? spec?.Properties?.Topic ?? spec?.Properties?.Stream ?? spec?.topic;
        const q = queueName(typeof arn === "object" ? JSON.stringify(arn) : arn);
        if (q) {
          if (!services.some((s) => s.name === `queue:${q}`)) services.push({ name: `queue:${q}`, label: q, kind: "queue", image: null, refs: [], source: "serverless" });
          services.find((s) => s.name === `queue:${q}`).refs.push({ to: `fn:${name}`, protocol: type.toLowerCase(), via: "event" });
        }
      }
    }
    services.push({ name: `fn:${name}`, label: name, kind: "function", image: null, refs, source: "serverless" });
  };
  if (doc.functions && typeof doc.functions === "object")
    for (const [name, spec] of Object.entries(doc.functions)) fn(name, Array.isArray(spec?.events) ? spec.events : []);
  if (doc.Resources && typeof doc.Resources === "object") {
    for (const [name, res] of Object.entries(doc.Resources))
      if (res?.Type === "AWS::Serverless::Function") fn(name, Object.values(res.Properties?.Events || {}).map((e) => ({ [e?.Type]: e })));
  }
  return services.length ? { services, endpoints } : {};
}

// src/core/architecture/extract/openapi.mjs
var openapi_exports = {};
__export(openapi_exports, {
  extract: () => extract12,
  match: () => match13
});
var METHODS = ["get", "put", "post", "delete", "patch", "head", "options", "trace"];
var match13 = (path) => /\.(ya?ml|json)$/i.test(path) && /(openapi|swagger|api)/i.test(path);
function extract12(path, text2) {
  if (!/["']?(openapi|swagger)["']?\s*:/.test(text2.slice(0, 4e3))) return {};
  let doc = null;
  if (path.endsWith(".json")) {
    try {
      doc = JSON.parse(text2);
    } catch {
      return {};
    }
  } else doc = parseYaml(text2);
  if (!doc || typeof doc.paths !== "object" || !doc.paths) return {};
  const lines = text2.split("\n");
  const lineOf = (route) => {
    const k = lines.findIndex((l) => l.trim().replace(/^["']|["']?\s*:\s*\{?$/g, "") === route || l.trim().startsWith(`${route}:`) || l.includes(`"${route}"`));
    return k >= 0 ? k + 1 : null;
  };
  const endpoints = [];
  for (const [route, item] of Object.entries(doc.paths)) {
    if (!item || typeof item !== "object") continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!op || typeof op !== "object") continue;
      const tag = Array.isArray(op.tags) && op.tags.length ? `${op.tags[0]}` : route.split("/").filter(Boolean)[0] || "root";
      endpoints.push({ method: method.toUpperCase(), path: route, group: tag, file: path, line: lineOf(route), source: "openapi", summary: typeof op.summary === "string" ? op.summary.slice(0, 120) : null });
    }
  }
  return { endpoints, api: { title: `${doc.info?.title ?? ""}`.slice(0, 120) || null } };
}

// src/core/architecture/extract/graphql.mjs
var graphql_exports = {};
__export(graphql_exports, {
  extract: () => extract13,
  match: () => match14
});
var match14 = (path) => /\.(graphqls?|gql)$/i.test(path);
var ROOTS = { Query: "QUERY", Mutation: "MUTATION", Subscription: "SUBSCRIPTION" };
function extract13(path, text2) {
  const source = text2.replace(/#[^\n]*/g, (m) => " ".repeat(m.length)).replace(/"""[\s\S]*?"""/g, (m) => m.replace(/[^\n]/g, " "));
  const endpoints = [];
  for (const m of source.matchAll(/(?:extend\s+)?type\s+(Query|Mutation|Subscription)\b[^{]*\{([^}]*)\}/g)) {
    const bodyStart = m.index + m[0].indexOf("{") + 1;
    for (const f of m[2].matchAll(/^\s*(\w+)\s*[(:]/gm)) {
      endpoints.push({ method: ROOTS[m[1]], path: f[1], group: m[1], file: path, line: lineAt(text2, bodyStart + f.index + f[0].indexOf(f[1])), source: "graphql" });
    }
  }
  return endpoints.length ? { endpoints } : {};
}

// src/core/architecture/extract/proto.mjs
var proto_exports = {};
__export(proto_exports, {
  extract: () => extract14,
  match: () => match15
});
var match15 = (path) => path.endsWith(".proto");
function extract14(path, text2) {
  const source = text2.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/\/\/[^\n]*/g, (m) => " ".repeat(m.length));
  const endpoints = [];
  for (const s of source.matchAll(/\bservice\s+(\w+)\s*\{/g)) {
    let depth = 1;
    let end = s.index + s[0].length;
    while (end < source.length && depth > 0) {
      if (source[end] === "{") depth += 1;
      else if (source[end] === "}") depth -= 1;
      end += 1;
    }
    const body = source.slice(s.index + s[0].length, end);
    for (const r of body.matchAll(/\brpc\s+(\w+)\s*\(/g))
      endpoints.push({ method: "RPC", path: `${s[1]}.${r[1]}`, group: s[1], file: path, line: lineAt(text2, s.index + s[0].length + r.index), source: "proto" });
  }
  return endpoints.length ? { endpoints } : {};
}

// src/core/architecture/extract/routes.mjs
var routes_exports = {};
__export(routes_exports, {
  extract: () => extract15,
  match: () => match16
});
var VERB = "(get|post|put|patch|delete|head|options|all)";
var match16 = (path) => /\.(?:[cm]?[jt]sx?|py|go)$/.test(path) || /(?:^|\/)config\/routes\.rb$/.test(path);
var restOf = (name, path, line, file) => [
  ["GET", `/${name}`],
  ["POST", `/${name}`],
  ["GET", `/${name}/:id`],
  ["PATCH", `/${name}/:id`],
  ["DELETE", `/${name}/:id`]
].map(([method, route]) => ({ method, path: route, group: name, file, line, source: "rails", path0: path }));
function nextRoute(path) {
  const app = path.match(/(?:^|\/)app\/(.*)\/route\.[cm]?[jt]sx?$/);
  if (app) return `/${app[1].split("/").filter((p) => !/^\(.*\)$/.test(p)).join("/")}`;
  const pages = path.match(/(?:^|\/)pages\/(api\/.*)\.[cm]?[jt]sx?$/);
  if (pages) return `/${pages[1].replace(/\/index$/, "")}`;
  return null;
}
function extract15(path, text2) {
  const endpoints = [];
  const push = (method, route, index, source) => {
    const group = route.split("/").filter((p) => p && !p.startsWith(":") && !p.startsWith("{") && !p.startsWith("["))[0] || "root";
    endpoints.push({ method: method.toUpperCase(), path: route, group, file: path, line: lineAt(text2, index), source });
  };
  if (/\.(?:[cm]?[jt]sx?)$/.test(path)) {
    const names = /* @__PURE__ */ new Set(["app", "router", "server", "fastify", "routes"]);
    for (const m of text2.matchAll(/\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:new\s+)?(?:express\s*\(|(?:express\.)?Router\s*\(|fastify\s*\(|Fastify\s*\(|Koa\s*\(|KoaRouter\s*\()/g)) names.add(m[1]);
    const owners = [...names].map((n) => n.replace(/\$/g, "\\$")).join("|");
    for (const m of text2.matchAll(new RegExp(`\\b(?:${owners})\\.${VERB}\\(\\s*['"\`](/[^'"\`]*)['"\`]`, "g")))
      push(m[1] === "all" ? "ANY" : m[1], m[2], m.index, "express");
    const route = nextRoute(path);
    if (route) {
      const exported = [...text2.matchAll(/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\b/g)];
      if (exported.length) for (const m of exported) push(m[1], route, m.index, "next");
      else if (route.startsWith("/api/") && /export\s+default/.test(text2)) push("ANY", route, text2.search(/export\s+default/), "next");
    }
  } else if (path.endsWith(".py")) {
    for (const m of text2.matchAll(/@\w+\.route\(\s*['"](\/[^'"]*)['"](?:[^)]*methods\s*=\s*\[([^\]]*)\])?/g)) {
      const methods = m[2] ? [...m[2].matchAll(/['"](\w+)['"]/g)].map((x) => x[1]) : ["GET"];
      for (const method of methods) push(method, m[1], m.index, "flask");
    }
    for (const m of text2.matchAll(new RegExp(`@\\w+\\.${VERB}\\(\\s*['"](/[^'"]*)['"]`, "g"))) push(m[1], m[2], m.index, "fastapi");
  } else if (path.endsWith(".go")) {
    for (const m of text2.matchAll(/\b(?:http|mux)\.HandleFunc\(\s*"(\/[^"]*)"/g)) push("ANY", m[1].replace(/^(GET|POST|PUT|PATCH|DELETE) /, ""), m.index, "net/http");
    for (const m of text2.matchAll(/\b\w+\.(Get|Post|Put|Patch|Delete|GET|POST|PUT|PATCH|DELETE)\(\s*"(\/[^"]*)"/g)) push(m[1], m[2], m.index, "chi/gin");
  } else if (path.endsWith("routes.rb")) {
    for (const m of text2.matchAll(/^\s*resources?\s+:(\w+)/gm)) endpoints.push(...restOf(m[1], path, lineAt(text2, m.index), path).map(({ path0, ...e }) => e));
    for (const m of text2.matchAll(/^\s*(get|post|put|patch|delete)\s+['"](\/?[^'"]+)['"]/gm)) push(m[1], m[2].startsWith("/") ? m[2] : `/${m[2]}`, m.index, "rails");
  }
  return endpoints.length ? { endpoints } : {};
}

// src/core/architecture/model.mjs
var LANGUAGES = { js: js_exports, python: python_exports, go: go_exports, java: java_exports, rust: rust_exports, ruby: ruby_exports };
var FILE_EXTRACTORS = [js_exports, python_exports, go_exports, java_exports, rust_exports, ruby_exports, compose_exports, k8s_exports, helm_exports, terraform_exports, serverless_exports, openapi_exports, graphql_exports, proto_exports, routes_exports];
var DEFAULT_EXCLUDES = Object.freeze([
  "**/node_modules/**",
  "**/vendor/**",
  "**/dist/**",
  "**/build/**",
  "**/out/**",
  "**/.next/**",
  "**/coverage/**",
  "**/target/**",
  "**/test/**",
  "**/tests/**",
  "**/__tests__/**",
  "**/spec/**",
  "**/__mocks__/**",
  "**/fixtures/**",
  "**/testdata/**",
  "**/*.test.*",
  "**/*.spec.*",
  "**/*_test.go",
  "**/*_test.py",
  "**/test_*.py",
  "**/generated/**",
  "**/gen/**",
  "**/*.generated.*",
  "**/*.pb.go",
  "**/*.min.js",
  "**/*.d.ts"
]);
var MODEL_LIMITS = Object.freeze({ modules: 60, drillNotes: 80, drillFiles: 8, externals: 10, fileBytes: 1024 * 1024, splitFiles: 150 });
function wantedPath(path, config = {}) {
  if (contextPath(path)) return !/(?:^|\/)node_modules\//.test(path);
  if (matchAny([...DEFAULT_EXCLUDES, ...config.exclude || []], path)) return false;
  if (config.include?.length && !matchAny(config.include, path)) return false;
  return FILE_EXTRACTORS.some((x) => x.match(path));
}
function extractFacts(path, text2) {
  const facts = {};
  for (const x of FILE_EXTRACTORS) {
    if (!x.match(path)) continue;
    let got;
    try {
      got = x.extract(path, text2) || {};
    } catch {
      got = {};
    }
    for (const [key, value] of Object.entries(got)) {
      if (Array.isArray(value)) facts[key] = [...facts[key] || [], ...value];
      else if (value && typeof value === "object") facts[key] = { ...facts[key] || {}, ...value };
      else if (facts[key] === void 0) facts[key] = value;
    }
  }
  return facts;
}
function scanFiles(files, config = {}) {
  const contextFiles = /* @__PURE__ */ new Map();
  const facts = {};
  for (const [path, text2] of files) {
    if (!wantedPath(path, config)) continue;
    if (contextPath(path)) contextFiles.set(path, text2);
    if (!contextPath(path) || FILE_EXTRACTORS.some((x) => x.match(path))) {
      const f = extractFacts(path, text2);
      if (Object.keys(f).length || Object.values(LANGUAGES).some((l) => l.match(path))) facts[path] = f;
    }
  }
  return { facts, context: readContext(contextFiles) };
}
var isPackageDir = (context, dir) => [...context.packages || [], ...context.crates || []].some((p) => p.dir === dir);
function moduleOf(path, context, depth) {
  const pkg = [...context.packages || [], ...context.crates || []].filter((p) => p.dir && (path === p.dir || path.startsWith(`${p.dir}/`))).sort((a, b) => b.dir.length - a.dir.length)[0];
  if (pkg) return { path: pkg.dir, name: pkg.name };
  const dir = dirname(path);
  const jvm = dir.match(/^((?:.*\/)?src\/(?:main|test)\/(?:java|kotlin|scala))\/(.+)$/);
  if (jvm) {
    const kept2 = jvm[2].split("/").slice(0, depth + 1);
    return { path: `${jvm[1]}/${kept2.join("/")}`, name: kept2.join(".") };
  }
  const dirs = dir.split("/").filter(Boolean);
  if (!dirs.length) return { path: "", name: "(root)" };
  const kept = dirs.slice(0, depth);
  return { path: kept.join("/"), name: kept.slice(-1)[0] };
}
var sortBy = (key) => (a, b) => a[key] < b[key] ? -1 : a[key] > b[key] ? 1 : 0;
function buildModel({ repo, sha = null, facts, context, config = {} }) {
  const warnings = [];
  const paths = Object.keys(facts).sort();
  const fileSet = new Set(paths);
  const dirSet = new Set(paths.map(dirname));
  const exists = (p) => fileSet.has(p);
  const javaPackages = /* @__PURE__ */ new Map();
  for (const p of paths) if (facts[p].package) (javaPackages.get(facts[p].package) || javaPackages.set(facts[p].package, []).get(facts[p].package)).push(p);
  const codeFiles = paths.filter((p) => facts[p].lang);
  let depth = Math.max(1, Math.min(4, Number(config.groupingDepth) || 2));
  let assign;
  for (; ; ) {
    assign = new Map(codeFiles.map((p) => [p, moduleOf(p, context, depth)]));
    const count = new Set([...assign.values()].map((m) => m.path)).size;
    if (count <= MODEL_LIMITS.modules || depth === 1) break;
    depth -= 1;
  }
  for (let pass = 0; pass < 2; pass++) {
    const sizes = /* @__PURE__ */ new Map();
    for (const m of assign.values()) sizes.set(m.path, (sizes.get(m.path) || 0) + 1);
    const big = [...sizes].filter(([path, n]) => n >= MODEL_LIMITS.splitFiles && n > codeFiles.length * 0.4 && !isPackageDir(context, path));
    if (!big.length) break;
    const next = new Map(assign);
    for (const [file, m] of assign) {
      if (!big.some(([path]) => path === m.path)) continue;
      const level = (m.path ? m.path.split("/").length : 0) + 1;
      if (level > 4) continue;
      next.set(file, moduleOf(file, context, level));
    }
    if (new Set([...next.values()].map((m) => m.path)).size > MODEL_LIMITS.modules) break;
    assign = next;
  }
  const modules = /* @__PURE__ */ new Map();
  for (const [file, m] of assign) {
    const key = `mod:${repo}:${m.path || "(root)"}`;
    if (!modules.has(key)) modules.set(key, { key, path: m.path, name: m.name, files: [] });
    modules.get(key).files.push(file);
  }
  const named = /* @__PURE__ */ new Map();
  for (const m of modules.values()) named.set(m.name, (named.get(m.name) || 0) + 1);
  for (const m of modules.values()) if (named.get(m.name) > 1 && m.path) m.name = m.path;
  if (modules.size > MODEL_LIMITS.modules) {
    const ranked = [...modules.values()].sort((a, b) => b.files.length - a.files.length || (a.key < b.key ? -1 : 1));
    const other = { key: `mod:${repo}:(other)`, path: "(other)", name: "Other modules", files: [] };
    for (const m of ranked.slice(MODEL_LIMITS.modules - 1)) {
      other.files.push(...m.files);
      modules.delete(m.key);
      for (const f of m.files) assign.set(f, { path: "(other)", name: other.name });
    }
    modules.set(other.key, other);
    warnings.push(`${ranked.length - MODEL_LIMITS.modules + 1} small modules are shown together as Other modules.`);
  }
  const moduleKeyOfPath = (p) => {
    const m = assign.get(p);
    return m ? `mod:${repo}:${m.path || "(root)"}` : null;
  };
  const moduleKeyOfDir = (dir) => {
    let best = null;
    for (const m of modules.values()) if (m.path && (dir === m.path || dir.startsWith(`${m.path}/`)) && (!best || m.path.length > best.path.length)) best = m;
    if (best) return best.key;
    const f = codeFiles.find((p) => p.startsWith(`${dir}/`));
    return f ? moduleKeyOfPath(f) : null;
  };
  const weights = /* @__PURE__ */ new Map();
  const fileEdges = [];
  const externals = /* @__PURE__ */ new Map();
  for (const file of codeFiles) {
    const lang = LANGUAGES[facts[file].lang];
    const from = moduleKeyOfPath(file);
    for (const spec of facts[file].imports || []) {
      let target = null;
      try {
        target = lang.resolve(spec, file, { exists, context, dirs: dirSet, packages: javaPackages });
      } catch {
        target = null;
      }
      if (!target) continue;
      if (target.pkg) {
        externals.set(target.pkg, (externals.get(target.pkg) || 0) + 1);
        continue;
      }
      const to = target.path ? moduleKeyOfPath(target.path) : target.dir !== void 0 ? moduleKeyOfDir(target.dir) : null;
      if (target.path) fileEdges.push({ from: file, to: target.path });
      if (!to || to === from) continue;
      const id = `${from}->${to}`;
      weights.set(id, (weights.get(id) || 0) + 1);
    }
  }
  const moduleEdges = [...weights].map(([id, weight]) => {
    const [from, to] = id.split("->");
    return { from, to, weight };
  });
  const moduleKeys = [...modules.keys()].sort();
  const cycles = findCycles(moduleKeys, moduleEdges);
  const inCycle = new Set(cycles.flatMap((c) => c));
  const cycleOf = /* @__PURE__ */ new Map();
  cycles.forEach((c, k) => c.forEach((m) => cycleOf.set(m, k)));
  for (const e of moduleEdges) e.cycle = inCycle.has(e.from) && cycleOf.get(e.from) === cycleOf.get(e.to);
  const owners = context.codeowners || [];
  const moduleList = [...modules.values()].map((m) => ({
    key: m.key,
    path: m.path,
    name: m.name,
    files: m.files.sort(),
    owner: owners.length ? moduleOwner(owners, m.files) : null,
    drill: m.files.length > MODEL_LIMITS.drillFiles
  })).sort(sortBy("key"));
  const drills = {};
  for (const m of moduleList.filter((x) => x.drill)) {
    const groupOf2 = (file) => {
      const rest = file.slice(m.path ? m.path.length + 1 : 0);
      const parts = rest.split("/");
      return parts.length > 1 ? parts.slice(0, Math.min(2, parts.length - 1)).join("/") : rest;
    };
    let groups = /* @__PURE__ */ new Map();
    for (const f of m.files) (groups.get(groupOf2(f)) || groups.set(groupOf2(f), []).get(groupOf2(f))).push(f);
    if (groups.size > MODEL_LIMITS.drillNotes) {
      groups = /* @__PURE__ */ new Map();
      for (const f of m.files) {
        const g = groupOf2(f).split("/")[0];
        (groups.get(g) || groups.set(g, []).get(g)).push(f);
      }
    }
    const groupKey = /* @__PURE__ */ new Map();
    for (const [g, files] of groups) for (const f of files) groupKey.set(f, `${m.key}/${g}`);
    const w = /* @__PURE__ */ new Map();
    for (const e of fileEdges) {
      const a = groupKey.get(e.from);
      const b = groupKey.get(e.to);
      if (a && b && a !== b) w.set(`${a}->${b}`, (w.get(`${a}->${b}`) || 0) + 1);
    }
    drills[m.key] = {
      groups: [...groups].map(([g, files]) => ({ key: `${m.key}/${g}`, name: g, files: files.length })).sort(sortBy("key")).slice(0, MODEL_LIMITS.drillNotes),
      edges: [...w].map(([id, weight]) => ({ from: id.split("->")[0], to: id.split("->")[1], weight })).sort(sortBy("from"))
    };
  }
  const raw = [];
  for (const p of paths) for (const s of facts[p].services || []) raw.push({ ...s, file: p });
  raw.push(...joinK8s(paths.flatMap((p) => facts[p].k8s || [])).map((s) => ({ ...s, file: null })));
  raw.push(...joinTerraform(paths.flatMap((p) => facts[p].terraform || [])).map((s) => ({ ...s, file: null })));
  const services = /* @__PURE__ */ new Map();
  for (const s of raw) {
    const key = `svc:${repo}:${s.source}:${s.name}`;
    if (services.has(key)) continue;
    const mod = s.build ? moduleKeyOfDir(s.build.replace(/\/$/, "")) : null;
    services.set(key, { key, name: s.name, label: s.label || s.name, kind: s.kind, source: s.source, image: s.image ?? null, provider: s.provider ?? null, module: mod, file: s.file, refs: s.refs });
  }
  const serviceEdges = [];
  for (const s of services.values())
    for (const r of s.refs || []) {
      const to = `svc:${repo}:${s.source}:${r.to}`;
      if (services.has(to)) serviceEdges.push({ from: s.key, to, protocol: r.protocol ?? null });
    }
  for (const p of paths) for (const w of facts[p].warnings || []) warnings.push(w);
  const endpoints = /* @__PURE__ */ new Map();
  for (const p of paths)
    for (const e of facts[p].endpoints || []) {
      const key = `api:${repo}:${e.method} ${e.path}`;
      if (endpoints.has(key) && endpoints.get(key).source === "openapi") continue;
      endpoints.set(key, { key, method: e.method, path: e.path, group: e.group || "root", file: e.file, line: e.line ?? null, source: e.source, module: moduleKeyOfPath(e.file) });
    }
  const topExternals = config.showExternal ? [...externals].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MODEL_LIMITS.externals).map(([name, fanIn]) => ({ key: `ext:${repo}:${name}`, name, fanIn })) : [];
  return {
    repo,
    sha,
    groupingDepth: depth,
    modules: moduleList,
    moduleEdges: moduleEdges.sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1),
    externals: topExternals,
    drills,
    services: [...services.values()].map(({ refs, ...s }) => s).sort(sortBy("key")),
    serviceEdges: serviceEdges.sort((a, b) => a.from < b.from ? -1 : a.from > b.from ? 1 : a.to < b.to ? -1 : 1),
    endpoints: [...endpoints.values()].sort(sortBy("key")),
    cycles,
    hotspots: hotspots(moduleKeys, moduleEdges),
    warnings: [...new Set(warnings)],
    files: paths.length
  };
}
var edgeId = (e) => `${e.from}->${e.to}`;
function diffModels(before, after) {
  const by = (list, id) => new Map((list || []).map((x) => [id(x), x]));
  const key = (x) => x.key;
  const delta = { added: {}, removed: {}, renamed: [], newCycles: [] };
  const pairs = { modules: key, services: key, endpoints: key, moduleEdges: edgeId, serviceEdges: edgeId };
  for (const [field, id] of Object.entries(pairs)) {
    const a = by(before?.[field], id);
    const b = by(after?.[field], id);
    delta.added[field] = [...b.keys()].filter((k) => !a.has(k)).sort().map((k) => b.get(k));
    delta.removed[field] = [...a.keys()].filter((k) => !b.has(k)).sort().map((k) => a.get(k));
  }
  const rel = (m) => new Set(m.files.map((f) => m.path ? f.slice(m.path.length + 1) : f));
  for (const gone of delta.removed.modules) {
    const was = rel(gone);
    let best = null;
    for (const born of delta.added.modules) {
      const now = rel(born);
      const shared = [...was].filter((f) => now.has(f)).length;
      const overlap = shared / Math.max(was.size, now.size, 1);
      if (overlap >= 0.7 && (!best || overlap > best.overlap)) best = { from: gone.key, to: born.key, overlap: Math.round(overlap * 100) / 100 };
    }
    if (best && !delta.renamed.some((r) => r.to === best.to)) delta.renamed.push(best);
  }
  const seen = new Set((before?.cycles || []).map((c) => c.join("|")));
  delta.newCycles = (after?.cycles || []).filter((c) => !seen.has(c.join("|")));
  delta.empty = Object.values(delta.added).every((l) => !l.length) && Object.values(delta.removed).every((l) => !l.length);
  return delta;
}

// src/core/architecture/scan.mjs
var SCAN_LIMITS = Object.freeze({ incrementalFiles: 100 });
var scanConfigKey = (config = {}) => JSON.stringify({ include: config.include || [], exclude: config.exclude || [], v: 1 });
async function factsAt(github, repo, sha, { config = {}, stored = null } = {}) {
  const configKey = scanConfigKey(config);
  if (stored && stored.sha === sha && stored.configKey === configKey) return { ...stored, mode: "same", changed: [], commits: [], skipped: [] };
  if (stored?.sha && stored.configKey === configKey) {
    const cmp = await github.compare(repo, stored.sha, sha).catch((error) => {
      if (error?.code === "not_found") return null;
      throw error;
    });
    if (!cmp) return { ...await fullScan(github, repo, sha, config), configKey, commits: [], changed: [] };
    const relevant = cmp.files.filter((f) => wantedPath(f.path, config) || f.previous && wantedPath(f.previous, config));
    let context = stored.context;
    const contextFiles = relevant.filter((f) => contextPath(f.path) || f.previous && contextPath(f.previous));
    if (contextFiles.length && contextFiles.length <= 20 && relevant.length <= SCAN_LIMITS.incrementalFiles && !cmp.truncated) {
      const changes = [];
      for (const f of contextFiles) {
        if (f.previous) changes.push({ path: f.previous, text: null });
        changes.push({ path: f.path, text: f.status === "removed" ? null : await github.contents(repo, f.path, sha) });
      }
      context = patchContext(stored.context, changes);
    }
    if (context && cmp.status !== "diverged" && !cmp.truncated && relevant.length <= SCAN_LIMITS.incrementalFiles) {
      const facts = { ...stored.facts };
      for (const f of relevant) {
        if (f.previous) delete facts[f.previous];
        if (f.status === "removed") {
          delete facts[f.path];
          continue;
        }
        if (!wantedPath(f.path, config) || contextPath(f.path) && !extractsFrom(f.path)) continue;
        const text2 = await github.contents(repo, f.path, sha);
        if (text2 === null) delete facts[f.path];
        else facts[f.path] = extractFacts(f.path, text2);
      }
      return { sha, configKey, facts, context, mode: "incremental", changed: relevant.map((f) => f.path), commits: cmp.commits, skipped: [] };
    }
    const full = await fullScan(github, repo, sha, config);
    return { ...full, configKey, commits: cmp.commits, changed: cmp.files.map((f) => f.path) };
  }
  return { ...await fullScan(github, repo, sha, config), configKey, commits: [], changed: [] };
}
async function fullScan(github, repo, sha, config) {
  const { files, skipped } = await github.tarball(repo, sha, { want: (path) => wantedPath(path, config) });
  const { facts, context } = scanFiles(files, config);
  return { sha, facts, context, mode: "full", skipped: skipped.map((s) => s.path).slice(0, 50) };
}
async function headFacts(github, repo, base, files, headSha, { config = {}, maxFiles = 60 } = {}) {
  const facts = { ...base.facts };
  const read = [];
  const unread = [];
  const contextChanges = [];
  for (const f of files.filter((x) => contextPath(x.path) || x.previous && contextPath(x.previous)).slice(0, 20)) {
    if (f.previous) contextChanges.push({ path: f.previous, text: null });
    contextChanges.push({ path: f.path, text: f.status === "removed" ? null : await github.contents(repo, f.path, headSha) });
  }
  const context = contextChanges.length ? patchContext(base.context, contextChanges) ?? base.context : base.context;
  for (const f of files) {
    if (f.previous) delete facts[f.previous];
    if (f.status === "removed") {
      delete facts[f.path];
      continue;
    }
    if (!wantedPath(f.path, config) || contextPath(f.path)) continue;
    if (read.length >= maxFiles) {
      unread.push(f.path);
      if (!facts[f.path]) facts[f.path] = extractFacts(f.path, "");
      continue;
    }
    const text2 = await github.contents(repo, f.path, headSha);
    read.push(f.path);
    if (text2 === null) delete facts[f.path];
    else facts[f.path] = extractFacts(f.path, text2);
  }
  return { facts, context, read, unread };
}
var extractsFrom = (path) => Object.keys(extractFacts(path, "")).length > 0;

// src/core/mermaid/text.mjs
var CODES = [
  ["#", "#35;"],
  ['"', "#quot;"],
  ["&", "#amp;"],
  ["<", "#lt;"],
  [">", "#gt;"],
  ["`", "#96;"],
  ["|", "#124;"],
  ["%", "#37;"],
  ["\\", "#92;"]
];
function encodeLabel(text2) {
  let out = `${text2 ?? ""}`.replace(/\r\n?/g, "\n");
  for (const [from, to] of CODES) out = out.split(from).join(to);
  out = out.replace(/\n/g, "<br>");
  out = out.replace(/style/g, "#115;tyle").replace(/classDef/g, "#99;lassDef");
  return out.trim() === "" ? " " : out;
}
var quoted = (text2) => `"${encodeLabel(text2)}"`;
var RESERVED = /* @__PURE__ */ new Set([
  "end",
  "graph",
  "flowchart",
  "subgraph",
  "style",
  "linkstyle",
  "classdef",
  "class",
  "click",
  "call",
  "href",
  "default",
  "direction",
  "interpolate",
  "mindmap",
  "gantt",
  "section",
  "title",
  "td",
  "tb",
  "bt",
  "rl",
  "lr"
]);
var SAFE_ID = /^[A-Za-z_][A-Za-z0-9_]*(?:[-.][A-Za-z0-9_]+)*$/;
var isSafeId = (id) => SAFE_ID.test(id) && !RESERVED.has(id.toLowerCase()) && !RESERVED.has(id.split(/[-.]/)[0].toLowerCase());
function idNamer(prefix = "n") {
  const used = /* @__PURE__ */ new Set();
  const given = /* @__PURE__ */ new Map();
  return function name(id) {
    if (given.has(id)) return given.get(id);
    let base = `${id ?? ""}`;
    if (!isSafeId(base)) {
      base = base.replace(/[^A-Za-z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
      if (!base || !/^[A-Za-z_]/.test(base) || RESERVED.has(base.toLowerCase())) base = `${prefix}_${base || "x"}`;
    }
    base = base.replace(/style/g, "Style").replace(/classDef/g, "ClassDef");
    let out = base;
    for (let i = 2; used.has(out); i += 1) out = `${base}_${i}`;
    used.add(out);
    given.set(id, out);
    return out;
  };
}

// src/core/architecture/impact.mjs
var COMMENT_NODES = 40;
function impactOf(baseModel, headModel, delta, changedPaths) {
  const changed = new Set(changedPaths);
  const all = new Map([...baseModel.modules, ...headModel.modules].map((m) => [m.key, m]));
  const added = new Set(delta.added.modules.map((m) => m.key));
  const removed = new Set(delta.removed.modules.map((m) => m.key));
  const touched = /* @__PURE__ */ new Set();
  for (const m of all.values()) if (!added.has(m.key) && !removed.has(m.key) && m.files.some((f) => changed.has(f))) touched.add(m.key);
  const hit = /* @__PURE__ */ new Set([...touched, ...added, ...removed]);
  const blast = /* @__PURE__ */ new Set();
  for (const e of baseModel.moduleEdges) if (hit.has(e.to) && !hit.has(e.from)) blast.add(e.from);
  const shown = /* @__PURE__ */ new Set([...hit, ...blast]);
  const addedEdges = new Set(delta.added.moduleEdges.map((e) => `${e.from}->${e.to}`));
  const edges = [
    ...headModel.moduleEdges.filter((e) => shown.has(e.from) && shown.has(e.to)).map((e) => ({ ...e, change: addedEdges.has(`${e.from}->${e.to}`) ? "added" : "kept" })),
    ...delta.removed.moduleEdges.filter((e) => shown.has(e.from) && shown.has(e.to)).map((e) => ({ ...e, change: "removed" }))
  ];
  const kindOf2 = (key) => added.has(key) ? "added" : removed.has(key) ? "removed" : touched.has(key) ? "touched" : "blast";
  return {
    modules: [...shown].sort().map((key) => ({ key, name: all.get(key)?.name ?? key, kind: kindOf2(key) })),
    edges,
    endpoints: { added: delta.added.endpoints, removed: delta.removed.endpoints },
    services: { added: delta.added.services, removed: delta.removed.services },
    counts: {
      added: added.size,
      touched: touched.size,
      removed: removed.size,
      blast: blast.size,
      newEdges: delta.added.moduleEdges.length,
      droppedEdges: delta.removed.moduleEdges.length,
      endpointsAdded: delta.added.endpoints.length,
      endpointsRemoved: delta.removed.endpoints.length,
      servicesChanged: delta.added.services.length + delta.removed.services.length
    },
    empty: delta.empty
  };
}
var KIND_WORD = Object.freeze({ added: "added", touched: "changed", removed: "removed", blast: "depends on a change" });
var MERMAID_CLASS = { added: "fill:#dcfce7,stroke:#16a34a,color:#0f172a", touched: "fill:#fef3c7,stroke:#d97706,color:#0f172a", removed: "fill:#fee2e2,stroke:#dc2626,color:#0f172a", blast: "fill:#f1f5f9,stroke:#94a3b8,color:#0f172a" };
function impactMermaid(impact) {
  let modules = impact.modules;
  let dropped = 0;
  if (modules.length > COMMENT_NODES) {
    const order = { added: 0, removed: 1, touched: 2, blast: 3 };
    const kept = [...modules].sort((a, b) => order[a.kind] - order[b.kind] || (a.key < b.key ? -1 : 1)).slice(0, COMMENT_NODES);
    dropped = modules.length - kept.length;
    modules = kept;
  }
  const shown = new Set(modules.map((m) => m.key));
  const named = idNamer("m");
  const nameOf = new Map(modules.map((m) => [m.key, named(m.key.slice(m.key.lastIndexOf(":") + 1))]));
  const out = ["flowchart LR"];
  for (const m of modules) out.push(`  ${nameOf.get(m.key)}[${quoted(`${m.name} (${KIND_WORD[m.kind]})`)}]:::${m.kind}`);
  for (const e of impact.edges) {
    if (!shown.has(e.from) || !shown.has(e.to)) continue;
    const link = e.change === "added" ? "==>" : e.change === "removed" ? "-.->" : "-->";
    out.push(`  ${nameOf.get(e.from)} ${link}${e.change === "removed" ? `|${quoted("dropped")}|` : ""} ${nameOf.get(e.to)}`);
  }
  for (const [kind, style] of Object.entries(MERMAID_CLASS)) if (modules.some((m) => m.kind === kind)) out.push(`  classDef ${kind} ${style}`);
  return { text: out.join("\n"), dropped };
}
var GROUPS = Object.freeze({ ingress: "ingress", service: "services", function: "services", store: "datastores", queue: "queues", external: "external" });
var GROUP_WORDS = Object.freeze({ ingress: "Ways in", services: "Services", datastores: "Data stores", queues: "Queues", external: "Outside services" });
var groupOf = (kind) => GROUPS[kind] ?? "services";
var SERVICE_FIELDS = ["kind", "image", "provider", "label"];
var edgeKey = (e) => `${e.from}->${e.to}`;
function systemImpact(baseModel, headModel) {
  const before = new Map((baseModel?.services || []).map((s) => [s.key, s]));
  const after = new Map((headModel?.services || []).map((s) => [s.key, s]));
  const status = /* @__PURE__ */ new Map();
  const was = /* @__PURE__ */ new Map();
  for (const [key, s] of after) {
    const old = before.get(key);
    if (!old) status.set(key, "added");
    else {
      const diff = Object.fromEntries(SERVICE_FIELDS.filter((f) => (old[f] ?? null) !== (s[f] ?? null)).map((f) => [f, old[f] ?? null]));
      status.set(key, Object.keys(diff).length ? "changed" : "kept");
      if (Object.keys(diff).length) was.set(key, diff);
    }
  }
  for (const key of before.keys()) if (!after.has(key)) status.set(key, "removed");
  const beforeEdges = new Map((baseModel?.serviceEdges || []).map((e) => [edgeKey(e), e]));
  const afterEdges = new Map((headModel?.serviceEdges || []).map((e) => [edgeKey(e), e]));
  const edges = [];
  for (const [id, e] of afterEdges) {
    const old = beforeEdges.get(id);
    if (!old) edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: "added" });
    else if ((old.protocol ?? null) !== (e.protocol ?? null)) edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: "changed", was: { protocol: old.protocol ?? null } });
    else edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: "kept" });
  }
  for (const [id, e] of beforeEdges) if (!afterEdges.has(id)) edges.push({ from: e.from, to: e.to, protocol: e.protocol ?? null, change: "removed" });
  const hit = new Set([...status].filter(([, s]) => s !== "kept").map(([k]) => k));
  for (const e of edges) if (e.change !== "kept") {
    hit.add(e.from);
    hit.add(e.to);
  }
  const shown = new Set(hit);
  for (const e of edges) if (e.change === "kept" && (hit.has(e.from) || hit.has(e.to))) {
    shown.add(e.from);
    shown.add(e.to);
  }
  const services = [...shown].filter((k) => status.has(k)).sort().map((key) => {
    const s = after.get(key) ?? before.get(key);
    return { key, name: s.label || s.name, kind: s.kind, group: groupOf(s.kind), source: s.source, change: status.get(key), ...was.has(key) && { was: was.get(key) } };
  });
  const visible = new Set(services.map((s) => s.key));
  const shownEdges = edges.filter((e) => visible.has(e.from) && visible.has(e.to) && (e.change !== "kept" || hit.has(e.from) || hit.has(e.to))).sort((a, b) => edgeKey(a) < edgeKey(b) ? -1 : edgeKey(a) > edgeKey(b) ? 1 : 0);
  const byGroup = {};
  for (const s of services) {
    if (s.change === "kept") continue;
    byGroup[s.group] ??= { added: 0, removed: 0, changed: 0 };
    byGroup[s.group][s.change] += 1;
  }
  const count = (list, change) => list.filter((x) => x.change === change).length;
  const counts = {
    added: count(services, "added"),
    removed: count(services, "removed"),
    changed: count(services, "changed"),
    edgesAdded: count(edges, "added"),
    edgesRemoved: count(edges, "removed"),
    edgesChanged: count(edges, "changed"),
    byGroup
  };
  const empty = !counts.added && !counts.removed && !counts.changed && !counts.edgesAdded && !counts.edgesRemoved && !counts.edgesChanged;
  return { services, edges: shownEdges, counts, empty };
}
var SHAPE = {
  ingress: (label) => `>${label}]`,
  store: (label) => `[(${label})]`,
  queue: (label) => `[/${label}/]`,
  external: (label) => `{{${label}}}`,
  service: (label) => `(${label})`,
  function: (label) => `(${label})`
};
var SYSTEM_CLASS = { added: "fill:#dcfce7,stroke:#16a34a,color:#0f172a", removed: "fill:#fee2e2,stroke:#dc2626,stroke-dasharray:4 3,color:#0f172a", changed: "fill:#fef3c7,stroke:#d97706,color:#0f172a", kept: "fill:#f8fafc,stroke:#94a3b8,color:#0f172a" };
var CHANGE_WORD = { added: "added", removed: "removed", changed: "changed", kept: null };
function systemMermaid(system, { maxNodes = COMMENT_NODES } = {}) {
  let services = system.services;
  let dropped = 0;
  if (services.length > maxNodes) {
    const order = { added: 0, removed: 1, changed: 2, kept: 3 };
    services = [...services].sort((a, b) => order[a.change] - order[b.change] || (a.key < b.key ? -1 : 1)).slice(0, maxNodes);
    dropped = system.services.length - services.length;
  }
  const shown = new Set(services.map((s) => s.key));
  const named = idNamer("s");
  const nameOf = new Map(services.map((s) => [s.key, named(s.key.slice(s.key.indexOf(":", 4) + 1))]));
  const out = ["flowchart LR"];
  const groups = ["ingress", "services", "queues", "datastores", "external"];
  for (const g of groups) {
    const members = services.filter((s) => s.group === g);
    if (!members.length) continue;
    out.push(`  subgraph ${g}[${quoted(GROUP_WORDS[g])}]`);
    for (const s of members) {
      const word = CHANGE_WORD[s.change];
      const label = quoted(word ? `${s.name} (${word})` : s.name);
      out.push(`    ${nameOf.get(s.key)}${(SHAPE[s.kind] || SHAPE.service)(label)}:::${s.change}`);
    }
    out.push("  end");
  }
  for (const e of system.edges) {
    if (!shown.has(e.from) || !shown.has(e.to)) continue;
    const words = [e.protocol, e.change === "removed" ? "removed" : e.change === "added" ? "new" : e.change === "changed" ? `was ${e.was?.protocol ?? "none"}` : null].filter(Boolean).join(", ");
    const link = e.change === "added" ? "==>" : e.change === "removed" ? "-.->" : "-->";
    out.push(`  ${nameOf.get(e.from)} ${link}${words ? `|${quoted(words)}|` : ""} ${nameOf.get(e.to)}`);
  }
  for (const [change, style] of Object.entries(SYSTEM_CLASS)) if (services.some((s) => s.change === change)) out.push(`  classDef ${change} ${style}`);
  return { text: out.join("\n"), dropped };
}
function architectureDiff(baseModel, headModel, delta, changedPaths) {
  const modules = impactOf(baseModel, headModel, delta, changedPaths);
  const system = systemImpact(baseModel, headModel);
  return { modules, system, empty: modules.empty && system.empty };
}

// src/diff.mjs
async function pullDiff(github, repo, pr, { config = {}, maxFiles = 150, files: given = null } = {}) {
  const files = given ?? await github.pullFiles(repo, pr.number);
  const base = await factsAt(github, repo, pr.base.sha, { config });
  const head = await headFacts(github, repo, base, files, pr.head.sha, { config, maxFiles });
  const baseModel = buildModel({ repo, sha: pr.base.sha, facts: base.facts, context: base.context, config });
  const headModel = buildModel({ repo, sha: pr.head.sha, facts: head.facts, context: head.context, config });
  const delta = diffModels(baseModel, headModel);
  const diff = architectureDiff(baseModel, headModel, delta, files.flatMap((f) => [f.path, f.previous].filter(Boolean)));
  return { baseModel, headModel, delta, diff, files, read: head.read, unread: head.unread, skipped: base.skipped || [] };
}
function fingerprint(diff) {
  const shape = {
    services: diff.system.services.filter((s) => s.change !== "kept").map((s) => [s.key, s.change, s.was ?? null]),
    edges: diff.system.edges.filter((e) => e.change !== "kept").map((e) => [e.from, e.to, e.protocol, e.change]),
    modules: diff.modules.modules.filter((m) => m.kind === "added" || m.kind === "removed").map((m) => [m.key, m.kind]),
    moduleEdges: diff.modules.edges.filter((e) => e.change !== "kept").map((e) => [e.from, e.to, e.change]),
    endpoints: [...diff.modules.endpoints.added.map((e) => ["+", e.key]), ...diff.modules.endpoints.removed.map((e) => ["-", e.key])]
  };
  return createHash("sha256").update(JSON.stringify(shape)).digest("hex").slice(0, 16);
}
function architectureChanged(diff) {
  const c = diff.modules.counts;
  return !diff.system.empty || c.added > 0 || c.removed > 0 || c.newEdges > 0 || c.droppedEdges > 0 || c.endpointsAdded > 0 || c.endpointsRemoved > 0;
}

// src/comment.mjs
var MARKER = "slatebox-architecture-action:v1";
var MARKER_RE = new RegExp(`^<!-- ${MARKER}:([A-Za-z0-9+/=]*) -->`);
var MAX_BODY = 6e4;
function readMarker(body) {
  const m = `${body ?? ""}`.match(MARKER_RE);
  if (!m) return null;
  try {
    return JSON.parse(Buffer.from(m[1], "base64").toString("utf8"));
  } catch {
    return {};
  }
}
var writeMarker = (state) => `<!-- ${MARKER}:${Buffer.from(JSON.stringify(state)).toString("base64")} -->`;
var findComment = (comments) => comments.find((c) => readMarker(c.body) !== null) ?? null;
var SINGULAR = { ingress: "way in", services: "service", queues: "queue", datastores: "data store", external: "outside service" };
var plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
var code = (s) => `\`${`${s}`.replace(/`/g, "'")}\``;
var plain = (s) => `${s ?? ""}`.replace(/[\\`*_{}[\]<>()#+!|~@]/g, (c) => `\\${c}`).replace(/\r?\n/g, " ");
function headline(diff) {
  const s = diff.system.counts;
  const m = diff.modules.counts;
  const parts = [];
  if (s.added) parts.push(`${s.added} added`);
  if (s.changed) parts.push(`${s.changed} changed`);
  if (s.removed) parts.push(`${s.removed} removed`);
  const system = parts.length ? `${parts.join(", ")} in the running system` : null;
  const lines = [];
  if (s.edgesAdded) lines.push(plural(s.edgesAdded, "new connection"));
  if (s.edgesRemoved) lines.push(plural(s.edgesRemoved, "dropped connection"));
  if (s.edgesChanged) lines.push(plural(s.edgesChanged, "changed connection"));
  const mods = [];
  if (m.added) mods.push(plural(m.added, "module") + " added");
  if (m.removed) mods.push(plural(m.removed, "module") + " removed");
  if (m.newEdges) mods.push(plural(m.newEdges, "new dependency", "new dependencies"));
  if (m.droppedEdges) mods.push(plural(m.droppedEdges, "dropped dependency", "dropped dependencies"));
  const ends = m.endpointsAdded + m.endpointsRemoved;
  if (ends) mods.push(plural(ends, "endpoint change"));
  const all = [system, ...lines, ...mods].filter(Boolean);
  return all.length ? `${all.join(" \xB7 ")}.` : "No architecture change.";
}
function systemTable(diff) {
  const rows = Object.entries(diff.system.counts.byGroup);
  if (!rows.length) return [];
  const order = ["ingress", "services", "queues", "datastores", "external"];
  rows.sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
  const out = ["| | Added | Changed | Removed |", "|---|---:|---:|---:|"];
  for (const [group, c] of rows) out.push(`| ${GROUP_WORDS[group]} | ${c.added} | ${c.changed} | ${c.removed} |`);
  return [...out, ""];
}
function changeList(diff) {
  const out = [];
  for (const s of diff.system.services.filter((x) => x.change !== "kept")) {
    const was = s.was ? ` (was ${Object.entries(s.was).map(([k, v]) => `${k} ${code(v ?? "none")}`).join(", ")})` : "";
    out.push(`- ${SINGULAR[s.group]} **${plain(s.name)}** ${s.change}${was}, from ${s.source}`);
  }
  const nameOf = new Map(diff.system.services.map((s) => [s.key, s.name]));
  for (const e of diff.system.edges.filter((x) => x.change !== "kept"))
    out.push(`- connection ${plain(nameOf.get(e.from) ?? e.from)} \u2192 ${plain(nameOf.get(e.to) ?? e.to)}${e.protocol ? ` (${e.protocol})` : ""} ${e.change === "added" ? "added" : e.change === "removed" ? "removed" : `changed (was ${e.was?.protocol ?? "none"})`}`);
  return out;
}
function renderComment({ diff, sha, review = null, reviewOn = false, slate = null, slateError = null, state = {}, notes = [] }) {
  const lines = [writeMarker(state), "### Architecture diff", "", headline(diff), ""];
  if (!diff.system.empty) {
    const { text: text2, dropped } = systemMermaid(diff.system);
    lines.push("```mermaid", text2, "```", "");
    if (dropped) lines.push(`_${plural(dropped, "more service")} not drawn._`, "");
    lines.push(...systemTable(diff));
    const changes = changeList(diff);
    if (changes.length) lines.push("<details><summary>What changed</summary>", "", ...changes, "", "</details>", "");
  }
  const m = diff.modules;
  if (m.modules.some((x) => x.kind !== "blast") && (m.counts.added || m.counts.removed || m.counts.newEdges || m.counts.droppedEdges)) {
    const { text: text2, dropped } = impactMermaid(m);
    lines.push(`<details${diff.system.empty ? " open" : ""}><summary>Modules: ${m.counts.added} added, ${m.counts.touched} changed, ${m.counts.removed} removed</summary>`, "", "```mermaid", text2, "```", "");
    if (dropped) lines.push(`_${plural(dropped, "more module")} not drawn._`, "");
    lines.push("</details>", "");
  }
  const ends = [...m.endpoints.added.map((e) => ["added", e]), ...m.endpoints.removed.map((e) => ["removed", e])];
  if (ends.length) {
    lines.push(`<details><summary>Endpoints: ${m.endpoints.added.length} added, ${m.endpoints.removed.length} removed</summary>`, "");
    for (const [what, e] of ends.slice(0, 50)) lines.push(`- ${code(`${e.method} ${e.path}`)} ${what}${e.file ? ` in ${code(e.file)}` : ""}`);
    if (ends.length > 50) lines.push(`- and ${ends.length - 50} more`);
    lines.push("", "</details>", "");
  }
  if (slate?.url) lines.push(`[Open the live slate](${slate.url}) to talk it through and mark it up with your team.`, "");
  else if (slateError) lines.push(`_The live slate was not updated: ${plain(slateError)}_`, "");
  if (reviewOn) lines.push(renderReview(review), "");
  for (const n of notes) lines.push(`_${plain(n)}_`);
  if (notes.length) lines.push("");
  lines.push(`<sub>Drawn from code at ${code(`${sha}`.slice(0, 7))} by the [Slatebox architecture action](https://github.com/Slatebox/architecture-action). [Slatebox](https://slatebox.com) is a free, open source canvas for teams.</sub>`);
  let body = lines.join("\n");
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}

_The rest did not fit in one comment._`;
  return body;
}
var REVIEW_START = "<!-- architecture-review -->";
var REVIEW_END = "<!-- /architecture-review -->";
function renderReview(review) {
  const lines = [REVIEW_START];
  if (review?.state === "done") {
    const r = review.review;
    const what = r.verdict === "no-change" ? "No diagram change needed" : "Diagram reviewed";
    lines.push(`**Architecture review:** ${what}, by ${plain(r.login)} ([comment](${r.url}))${r.note ? `: ${plain(r.note)}` : "."}`);
  } else if (review?.state === "needed") {
    lines.push("**Architecture review:** needed. A reviewer other than the author comments one of these:", "", "```", "/architecture reviewed", "/architecture no-change <why no diagram change is needed>", "```");
  } else lines.push("**Architecture review:** not needed.");
  const refused = review?.refused ?? [];
  if (refused.length) lines.push("", ...refused.slice(0, 5).map((r) => `_Not counted (${r.why}): [comment](${r.url})._`));
  lines.push(REVIEW_END);
  return lines.join("\n");
}
function replaceReview(body, review, state) {
  const at = body.indexOf(REVIEW_START);
  const end = body.indexOf(REVIEW_END);
  if (at < 0 || end < at) return null;
  const next = body.slice(0, at) + renderReview(review) + body.slice(end + REVIEW_END.length);
  return next.replace(MARKER_RE, writeMarker(state));
}
function renderNoChange({ sha, state = {}, slate = null }) {
  return [
    writeMarker(state),
    "### Architecture diff",
    "",
    `No architecture change at ${code(`${sha}`.slice(0, 7))}.`,
    "",
    ...slate?.url ? [`[Open the live slate](${slate.url}).`, ""] : [],
    "<sub>Drawn from code by the [Slatebox architecture action](https://github.com/Slatebox/architecture-action). [Slatebox](https://slatebox.com) is a free, open source canvas for teams.</sub>"
  ].join("\n");
}

// src/review.mjs
var STATUS_CONTEXT = "Slatebox architecture review";
var COMMAND = /^\s*\/architecture\s+(reviewed|no[- ]change)\b[ \t:,-]*(.*)$/im;
var WRITERS = /* @__PURE__ */ new Set(["admin", "maintain", "write"]);
var MIN_REASON = 10;
function parseCommand(body) {
  const first = `${body ?? ""}`.split(/\r?\n/).find((line) => line.trim()) ?? "";
  const m = first.match(COMMAND);
  if (!m) return null;
  return { verdict: m[1].toLowerCase().startsWith("no") ? "no-change" : "reviewed", note: m[2].trim().slice(0, 500) };
}
async function reviewState({ changed, entries, author, since, permissionOf }) {
  if (!changed) return { state: "not-needed", refused: [] };
  const refused = [];
  const sinceMs = since ? Date.parse(since) : 0;
  const ordered = [...entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  for (const e of ordered) {
    const command = parseCommand(e.body);
    if (!command) continue;
    if (Date.parse(e.at) < sinceMs) continue;
    const why = e.type === "Bot" || /\[bot\]$/.test(e.login) ? "a bot cannot review" : e.login.toLowerCase() === `${author}`.toLowerCase() ? "the author cannot review their own pull request" : command.verdict === "no-change" && command.note.length < MIN_REASON ? "no-change needs a reason" : !WRITERS.has(await permissionOf(e.login)) ? "only people with write access can review" : null;
    if (why) {
      refused.push({ login: e.login, why, url: e.url });
      continue;
    }
    return { state: "done", review: { login: e.login, verdict: command.verdict, note: command.note, at: e.at, url: e.url }, refused };
  }
  return { state: "needed", refused };
}
function statusFor(review, { targetUrl } = {}) {
  const base = { context: STATUS_CONTEXT, ...targetUrl && { target_url: targetUrl } };
  if (review.state === "not-needed") return { ...base, state: "success", description: "No architecture change." };
  if (review.state === "done") {
    const what = review.review.verdict === "no-change" ? "No diagram change needed" : "Diagram reviewed";
    return { ...base, state: "success", description: `${what}, by ${review.review.login}.`.slice(0, 140) };
  }
  return { ...base, state: "pending", description: "Architecture changed: waiting for a reviewer other than the author." };
}

// src/main.mjs
var PULL_EVENTS = /* @__PURE__ */ new Set(["pull_request", "pull_request_target"]);
var COMMENT_ON = /* @__PURE__ */ new Set(["changes", "always", "never"]);
var WRITER_ASSOCIATIONS = /* @__PURE__ */ new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
var NEVER_WITH_REVIEW = "review-check keeps its state in the comment; use comment-on changes or always.";
var fromWriter = (who) => WRITER_ASSOCIATIONS.has(`${who?.author_association ?? ""}`.toUpperCase());
function pullOf(eventName, event, runner2) {
  if (PULL_EVENTS.has(eventName)) return { number: event.pull_request?.number, reviewOnly: false };
  if (eventName === "issue_comment") {
    if (!event.issue?.pull_request) return { skip: "The comment is on an issue, not a pull request." };
    if (!parseCommand(event.comment?.body)) return { skip: "The comment is not an /architecture command." };
    if (!fromWriter(event.comment)) return { skip: "The comment is from someone without write access to this repository: nothing to do." };
    return { number: event.issue.number, reviewOnly: true, trigger: event.comment };
  }
  if (eventName === "pull_request_review") {
    if (!fromWriter(event.review)) return { skip: "The review is from someone without write access to this repository: nothing to do." };
    if (!parseCommand(event.review?.body)) return { number: event.pull_request?.number, reviewOnly: true, quiet: true };
    return { number: event.pull_request?.number, reviewOnly: true, trigger: event.review };
  }
  if (eventName === "workflow_dispatch") {
    const n = Number(runner2.input("pull-request"));
    return Number.isInteger(n) && n > 0 ? { number: n, reviewOnly: false } : { skip: "Give the pull-request input to run by hand." };
  }
  return { skip: `The action runs on pull_request, issue_comment and pull_request_review events, not ${eventName}.` };
}
var nowIso = (now) => new Date(now()).toISOString();
async function main({ runner: runner2, env = process.env, github, slatebox = null, now = Date.now, readEvent = (path) => JSON.parse(readFileSync(path, "utf8")) }) {
  const repo = env.GITHUB_REPOSITORY;
  const eventName = env.GITHUB_EVENT_NAME;
  const event = env.GITHUB_EVENT_PATH ? readEvent(env.GITHUB_EVENT_PATH) : {};
  const target = pullOf(eventName, event, runner2);
  if (target.skip) {
    runner2.info(target.skip);
    return { skipped: target.skip };
  }
  const commentOn = runner2.input("comment-on", "changes");
  if (!COMMENT_ON.has(commentOn)) throw new Error(`comment-on must be changes, always or never, not "${commentOn}".`);
  const reviewOn = runner2.bool("review-check", false);
  if (reviewOn && commentOn === "never") throw new Error(NEVER_WITH_REVIEW);
  const slateOnForks = runner2.bool("slate-on-forks", false);
  const config = {
    include: runner2.list("include"),
    exclude: runner2.list("exclude"),
    groupingDepth: Number(runner2.input("grouping-depth", "2")),
    showExternal: false
  };
  const maxFiles = Math.max(1, Math.min(1e3, Number(runner2.input("max-files", "150")) || 150));
  const pr = await github.pull(repo, target.number);
  if (pr.state !== "open") {
    runner2.info(`#${pr.number} is ${pr.merged ? "merged" : "closed"}: nothing to do.`);
    return { skipped: "closed" };
  }
  const comments = await github.comments(repo, pr.number);
  const trusted = runner2.input("comment-author", "");
  const ours = findComment(comments.filter((c) => c.user?.login === "github-actions[bot]" || trusted && c.user?.login === trusted));
  const kept = ours ? readMarker(ours.body) : null;
  const permissions = /* @__PURE__ */ new Map();
  const permissionOf = async (login) => {
    if (!permissions.has(login)) permissions.set(login, await github.permission(repo, login).catch(() => "none"));
    return permissions.get(login);
  };
  async function readReview(changed2, since2) {
    if (!reviewOn) return null;
    const reviews = await github.reviews(repo, pr.number);
    const entries = [
      ...comments.filter((c) => c.id !== ours?.id).map((c) => ({ id: c.id, login: c.user?.login ?? "", type: c.user?.type, body: c.body, at: c.created_at, url: c.html_url })),
      ...reviews.map((r) => ({ id: r.id, login: r.user?.login ?? "", type: r.user?.type, body: r.body, at: r.submitted_at, url: r.html_url }))
    ];
    const state2 = await reviewState({ changed: changed2, entries, author: pr.user?.login ?? "", since: since2, permissionOf });
    const early = target.trigger && !kept && parseCommand(target.trigger.body) && state2.state !== "done";
    if (early) state2.refused = [{ login: target.trigger.user?.login ?? "", why: "it came before the diagram was posted: sign off again now", url: target.trigger.html_url }, ...state2.refused.filter((r) => r.url !== target.trigger.html_url)];
    return state2;
  }
  async function writeStatus(review2, url) {
    if (!reviewOn || !review2) return;
    try {
      await github.setStatus(repo, pr.head.sha, statusFor(review2, { targetUrl: url }));
    } catch (error) {
      runner2.warning(`The review status was not set (${error.message}). Give the workflow "statuses: write".`);
    }
  }
  if (target.reviewOnly && kept?.fingerprint && kept.headSha === pr.head.sha) {
    if (!reviewOn) {
      runner2.info("review-check is off: nothing to record.");
      return { skipped: "review-off" };
    }
    const review2 = await readReview(kept.changed, kept.since);
    const body2 = replaceReview(ours.body, review2, kept);
    if (body2 && body2 !== ours.body) await github.updateComment(repo, ours.id, body2).catch((error) => runner2.warning(`The comment was not updated (${error.message}).`));
    await writeStatus(review2, ours.html_url);
    runner2.output("review-state", review2.state);
    runner2.info(`Review: ${review2.state}.`);
    return { review: review2 };
  }
  if (target.quiet && !kept) return { skipped: "not-a-command" };
  if (pr.draft && !runner2.bool("include-drafts", false)) {
    runner2.info(`#${pr.number} is a draft: skipped (set include-drafts to read drafts too).`);
    return { skipped: "draft" };
  }
  const result = await pullDiff(github, repo, pr, { config, maxFiles });
  const { diff } = result;
  const changed = architectureChanged(diff);
  const fp = fingerprint(diff);
  const since = kept?.fingerprint === fp && kept.since ? kept.since : nowIso(now);
  const notes = [];
  if (result.unread.length) notes.push(`${result.unread.length} changed files past max-files were counted by path only.`);
  if (result.skipped.length) notes.push(`${result.skipped.length} files over 1 MB were not read.`);
  let slate = kept?.shareId ? { shareId: kept.shareId, url: kept.slateUrl } : null;
  let slateMermaid = kept?.slateMermaid ?? null;
  let slateError = null;
  const fromFork = Boolean(pr.head?.repo?.full_name && pr.base?.repo?.full_name && pr.head.repo.full_name !== pr.base.repo.full_name);
  if (slatebox && fromFork && !slateOnForks) runner2.info("A pull request from a fork: the live slate is not drawn (set slate-on-forks to draw it).");
  if (slatebox && (!fromFork || slateOnForks) && (changed || slate)) {
    const mermaid = changed ? !diff.system.empty ? systemMermaid(diff.system).text : impactMermaid(diff.modules).text : 'flowchart LR\n  none["No architecture change"]';
    if (mermaid !== slateMermaid || !slate) {
      try {
        const drawn = await slatebox.draw({ mermaid, name: `${repo}#${pr.number} ${pr.title ?? ""}`.slice(0, 200), shareId: slate?.shareId, base: slateMermaid, key: `${repo}#${pr.number}:${pr.head.sha}` });
        slate = { shareId: drawn.shareId, url: drawn.url };
        slateMermaid = mermaid;
        runner2.info(drawn.created ? `Drew a new slate: ${drawn.url}` : `Updated the slate: ${drawn.url}`);
      } catch (error) {
        slateError = error.status === 401 ? "the Slatebox token was refused" : error.message;
        runner2.warning(`The live slate was not drawn: ${error.message}`);
      }
    }
  }
  const review = await readReview(changed, since);
  const state = { fingerprint: fp, since, changed, headSha: pr.head.sha, ...slate && { shareId: slate.shareId, slateUrl: slate.url, slateMermaid } };
  const body = changed || commentOn === "always" ? renderComment({ diff, sha: pr.head.sha, review, reviewOn, slate, slateError, state, notes }) : renderNoChange({ sha: pr.head.sha, state, slate });
  let commentUrl = ours?.html_url ?? null;
  if (commentOn !== "never" && (ours || changed || commentOn === "always")) {
    try {
      if (ours) {
        if (ours.body !== body) await github.updateComment(repo, ours.id, body);
      } else commentUrl = (await github.createComment(repo, pr.number, body)).html_url;
    } catch (error) {
      runner2.warning(`The pull request comment was not written (${error.message}). Give the workflow "pull-requests: write"; a pull request from a fork gets a read-only token (see the README).`);
    }
  }
  await writeStatus(review, commentUrl);
  runner2.summary(body.replace(/^<!--[^\n]*-->\n/, ""));
  const s = diff.system.counts;
  runner2.output("changed", changed ? "true" : "false");
  runner2.output("fingerprint", fp);
  runner2.output("services-added", s.added);
  runner2.output("services-removed", s.removed);
  runner2.output("services-changed", s.changed);
  runner2.output("connections-added", s.edgesAdded);
  runner2.output("connections-removed", s.edgesRemoved);
  runner2.output("mermaid", diff.system.empty ? impactMermaid(diff.modules).text : systemMermaid(diff.system).text);
  runner2.output("comment-url", commentUrl ?? "");
  runner2.output("slate-url", slate?.url ?? "");
  runner2.output("review-state", review?.state ?? "");
  runner2.info(`#${pr.number}: ${changed ? "architecture changed" : "no architecture change"} (${result.files.length} files, ${result.read.length} read at the head).`);
  return { diff, changed, fingerprint: fp, body, review, slate };
}

// src/index.mjs
var runner = createRunner();
try {
  const token = runner.input("github-token", process.env.GITHUB_TOKEN || "");
  if (!token) throw new Error("No GitHub token: leave github-token at its default (the workflow token) or give one.");
  const slateboxToken = runner.input("slatebox-token", "");
  runner.secret(slateboxToken);
  const github = createGitHub({ token, apiUrl: process.env.GITHUB_API_URL || "https://api.github.com" });
  const slatebox = slateboxToken ? createSlatebox({ token: slateboxToken, url: runner.input("slatebox-url", "https://app.slatebox.com") }) : null;
  await main({ runner, github, slatebox });
} catch (error) {
  runner.error(error?.message || `${error}`);
  process.exitCode = 1;
}

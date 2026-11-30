// A .tar.gz read as it streams: only the files `want` asks for are kept, as text, each at most
// maxFileBytes (larger ones are listed in skipped). GitHub's tarballs put every path under one
// top folder (owner-repo-sha/); it is dropped. Handles ustar prefixes, GNU long names (L) and pax
// headers (x); links, folders and everything else are passed over.
import { createGunzip } from 'node:zlib'
import { Readable } from 'node:stream'

const BLOCK = 512

const text = (buf, start, length) => {
  const slice = buf.subarray(start, start + length)
  const end = slice.indexOf(0)
  return slice.subarray(0, end < 0 ? slice.length : end).toString('utf8')
}
const octal = (buf, start, length) => {
  const raw = text(buf, start, length).trim()
  return raw ? parseInt(raw, 8) : 0
}
const paxPath = (body) => {
  // records: "<len> key=value\n"
  let at = 0
  let path = null
  while (at < body.length) {
    const space = body.indexOf(0x20, at)
    if (space < 0) break
    const len = parseInt(body.subarray(at, space).toString('utf8'), 10)
    if (!len) break
    const record = body.subarray(space + 1, at + len - 1).toString('utf8')
    const eq = record.indexOf('=')
    if (record.slice(0, eq) === 'path') path = record.slice(eq + 1)
    at += len
  }
  return path
}

/** A byte queue that hands out exact lengths without copying more than it must. */
class Bytes {
  constructor() {
    this.chunks = []
    this.length = 0
  }
  push(chunk) {
    this.chunks.push(chunk)
    this.length += chunk.length
  }
  take(n) {
    if (n > this.length) return null
    const out = Buffer.allocUnsafe(n)
    let filled = 0
    while (filled < n) {
      const head = this.chunks[0]
      const want = n - filled
      if (head.length <= want) {
        head.copy(out, filled)
        filled += head.length
        this.chunks.shift()
      } else {
        head.copy(out, filled, 0, want)
        this.chunks[0] = head.subarray(want)
        filled += want
      }
    }
    this.length -= n
    return out
  }
  drop(n) {
    let left = Math.min(n, this.length)
    const dropped = left
    while (left > 0) {
      const head = this.chunks[0]
      if (head.length <= left) {
        left -= head.length
        this.chunks.shift()
      } else {
        this.chunks[0] = head.subarray(left)
        left = 0
      }
    }
    this.length -= dropped
    return dropped
  }
}

/**
 * source: a web ReadableStream or a Node stream of .tar.gz bytes.
 * → { files: [[path, text]], skipped: [{ path, bytes }] }
 */
export async function readTarball(source, { want = () => true, maxFileBytes = 1024 * 1024, maxBytes = 512 * 1024 * 1024, stripTop = true } = {}) {
  const input = typeof source?.getReader === 'function' ? Readable.fromWeb(source) : source
  const gunzip = input.pipe(createGunzip())
  input.on('error', (error) => gunzip.destroy(error))
  const bytes = new Bytes()
  const files = []
  const skipped = []
  let seen = 0
  // state: the current entry, when its body is being read or passed over
  let entry = null
  let longName = null
  let paxName = null
  const strip = (path) => {
    const clean = path.replace(/^\.\//, '')
    if (!stripTop) return clean
    const slash = clean.indexOf('/')
    return slash < 0 ? '' : clean.slice(slash + 1)
  }
  const step = () => {
    for (;;) {
      if (entry) {
        const padded = Math.ceil(entry.size / BLOCK) * BLOCK
        if (entry.keep) {
          if (bytes.length < padded) return
          const body = bytes.take(padded).subarray(0, entry.size)
          if (entry.kind === 'longname') longName = text(body, 0, body.length)
          else if (entry.kind === 'pax') paxName = paxPath(body)
          else files.push([entry.path, body.toString('utf8')])
          entry = null
        } else {
          entry.left -= bytes.drop(entry.left)
          if (entry.left > 0) return
          entry = null
        }
        continue
      }
      if (bytes.length < BLOCK) return
      const header = bytes.take(BLOCK)
      if (header.every((b) => b === 0)) continue // the end blocks
      const size = octal(header, 124, 12)
      const type = String.fromCharCode(header[156] || 0x30)
      const padded = Math.ceil(size / BLOCK) * BLOCK
      if (type === 'L') {
        entry = { kind: 'longname', size, keep: true }
        continue
      }
      if (type === 'x') {
        entry = { kind: 'pax', size, keep: true }
        continue
      }
      const name = text(header, 0, 100)
      const prefix = text(header, 257, 6).startsWith('ustar') ? text(header, 345, 155) : ''
      const raw = paxName || longName || (prefix ? `${prefix}/${name}` : name)
      paxName = null
      longName = null
      const path = strip(raw)
      const isFile = type === '0' || type === '\0' || type === '7'
      if (isFile && path && want(path)) {
        if (size > maxFileBytes) {
          skipped.push({ path, bytes: size })
          entry = { kind: 'skip', left: padded, keep: false }
        } else entry = { kind: 'file', path, size, keep: true }
      } else entry = { kind: 'skip', left: padded, keep: false }
    }
  }
  for await (const chunk of gunzip) {
    seen += chunk.length
    if (seen > maxBytes) {
      gunzip.destroy()
      throw Object.assign(new Error(`The repository is larger than ${Math.round(maxBytes / 1048576)} MB unpacked.`), { code: 'too_large' })
    }
    bytes.push(chunk)
    step()
  }
  step()
  return { files, skipped }
}

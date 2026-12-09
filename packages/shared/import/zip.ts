/**
 * Just enough of ZIP to read an export in the browser: the central directory,
 * stored and deflated entries, inflated with the platform's
 * DecompressionStream. No ZIP64 (exports are far smaller than 4 GB) and no
 * encryption: TV Time's archive is password-protected, so its files have to
 * be extracted first, and saying so is the most useful thing to do with one.
 */

export class EncryptedZipError extends Error {
  constructor() {
    super("This ZIP is password-protected")
  }
}

const EOCD = 0x06054b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50

export async function readZip(
  data: ArrayBuffer,
  wanted: (name: string) => boolean
): Promise<{ name: string; text: string }[]> {
  const view = new DataView(data)
  // The end record sits behind an archive comment of up to 64 KB.
  const floor = Math.max(0, data.byteLength - 22 - 0xffff)
  let end = -1
  for (let i = data.byteLength - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === EOCD) {
      end = i
      break
    }
  }
  if (end < 0) throw new Error("Not a ZIP file")

  const count = view.getUint16(end + 10, true)
  let offset = view.getUint32(end + 16, true)
  const decoder = new TextDecoder()
  const files: { name: string; text: string }[] = []

  for (let n = 0; n < count; n++) {
    if (view.getUint32(offset, true) !== CENTRAL) {
      throw new Error("Damaged ZIP file")
    }
    const flags = view.getUint16(offset + 8, true)
    const method = view.getUint16(offset + 10, true)
    const size = view.getUint32(offset + 20, true)
    const nameLength = view.getUint16(offset + 28, true)
    const extraLength = view.getUint16(offset + 30, true)
    const commentLength = view.getUint16(offset + 32, true)
    const local = view.getUint32(offset + 42, true)
    const name = decoder.decode(new Uint8Array(data, offset + 46, nameLength))
    offset += 46 + nameLength + extraLength + commentLength

    if (name.endsWith("/") || !wanted(name)) continue
    if (flags & 1) throw new EncryptedZipError()
    if (view.getUint32(local, true) !== LOCAL) {
      throw new Error("Damaged ZIP file")
    }
    const start =
      local +
      30 +
      view.getUint16(local + 26, true) +
      view.getUint16(local + 28, true)
    const bytes = new Uint8Array(data, start, size)

    if (method === 0) {
      files.push({ name, text: decoder.decode(bytes) })
    } else if (method === 8) {
      const stream = new Blob([bytes])
        .stream()
        .pipeThrough(new DecompressionStream("deflate-raw"))
      files.push({ name, text: await new Response(stream).text() })
    } else {
      throw new Error(`Unsupported compression in ${name}`)
    }
  }
  return files
}

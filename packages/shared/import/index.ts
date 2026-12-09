import { parseTrakt } from "./trakt"
import { parseTvTime } from "./tvtime"
import { readZip } from "./zip"
import type { ImportFile, ImportSource, ImportedShow } from "./history"

export * from "./history"
export { EncryptedZipError } from "./zip"

/** Generous for a watch history: Trakt's for ten years of TV is a few MB. */
export const MAX_IMPORT_FILE_BYTES = 100 * 1024 * 1024

const EXTENSION: Record<ImportSource, RegExp> = {
  trakt: /\.json$/i,
  tvtime: /\.csv$/i,
}

export const ACCEPTED_FILES: Record<ImportSource, string> = {
  trakt: ".zip,.json",
  tvtime: ".zip,.csv",
}

/**
 * Turns the files a user picked into shows. Each may be the export's ZIP or
 * files already extracted from it. Throws, with a message fit to show the
 * user, when a file is the wrong type or too big.
 */
export async function parseImport(
  source: ImportSource,
  files: { name: string; size: number; data: () => Promise<ArrayBuffer> }[]
): Promise<ImportedShow[]> {
  const texts: ImportFile[] = []
  for (const file of files) {
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      throw new Error(`${file.name} is larger than 100 MB`)
    }
    if (/\.zip$/i.test(file.name)) {
      texts.push(
        ...(await readZip(await file.data(), (name) =>
          EXTENSION[source].test(name)
        ))
      )
    } else if (EXTENSION[source].test(file.name)) {
      texts.push({
        name: file.name,
        text: new TextDecoder().decode(await file.data()),
      })
    } else {
      throw new Error(
        `${file.name} isn't a ${ACCEPTED_FILES[source].replace(",", " or ")} file`
      )
    }
  }
  return source === "trakt" ? parseTrakt(texts) : parseTvTime(texts)
}

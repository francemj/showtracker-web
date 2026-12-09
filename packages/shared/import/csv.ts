/**
 * RFC 4180 CSV: quoted fields may hold commas, newlines and doubled quotes.
 * TV Time's show names do ("Love, Death & Robots"), so splitting on commas
 * won't do. Rows come back keyed by the header row.
 */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ""
  let quoted = false

  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') {
        quoted = false
      } else {
        field += c
      }
    } else if (c === '"') {
      quoted = true
    } else if (c === ",") {
      row.push(field)
      field = ""
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(field)
      rows.push(row)
      row = []
      field = ""
    } else {
      field += c
    }
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }

  const [header, ...body] = rows.filter((r) => r.some((f) => f !== ""))
  if (!header) return []
  const names = header.map((h) => h.replace(/^\uFEFF/, "").trim())
  return body.map((r) =>
    Object.fromEntries(names.map((name, i) => [name, r[i] ?? ""]))
  )
}

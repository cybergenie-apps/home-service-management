import { AppError } from "./validation";

export function readCsv(source: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;
  let done = false;
  const input = source.replace(/^\uFEFF/, "");
  for (let index = 0; index <= input.length; index++) {
    const char = input[index];
    if (quoted) {
      if (char === undefined) throw new AppError("One quoted CSV cell was left open.");
      if (char === '"' && input[index + 1] === '"') { value += '"'; index++; }
      else if (char === '"') { quoted = false; done = true; }
      else value += char;
      continue;
    }
    if (char === '"' && value === "" && !done) { quoted = true; continue; }
    if (char === "," || char === "\n" || char === "\r" || char === undefined) {
      row.push(value.trim());
      value = "";
      done = false;
      if (char !== ",") {
        if (row.some(Boolean)) rows.push(row);
        row = [];
        if (char === "\r" && input[index + 1] === "\n") index++;
      }
    } else if (done || char === '"') throw new AppError("The CSV contains an invalid quoted cell.");
    else value += char;
  }
  const headers = rows.shift();
  if (!headers?.includes("title") || new Set(headers).size !== headers.length) {
    throw new AppError("Include one title column and use unique column names.");
  }
  if (rows.length > 100) throw new AppError("Import up to 100 rows at a time.");
  if (rows.some((item) => item.length !== headers.length)) throw new AppError("Every row must match the header columns.");
  return rows.map((item) => Object.fromEntries(headers.map((header,index) => [header,item[index]])));
}

export function csvCell(input: unknown) {
  let value = input == null ? "" : typeof input === "object" ? JSON.stringify(input) : String(input);
  if (/^[\s\uFEFF]*[=+\-@\t\r\n]/.test(value)) value = "'" + value;
  return '"' + value.replaceAll('"','""') + '"';
}

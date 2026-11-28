/** RFC 4180 CSV and TSV into rows: quoted fields, doubled quotes, embedded newlines, BOM. */

export const parseDelimited = (text: string, delimiter: "," | "\t" = ","): string[][] => {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let index = 0;
  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };
  while (index < source.length) {
    const char = source[index] ?? "";
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"';
          index += 1;
        } else quoted = false;
      } else field += char;
    } else if (char === '"' && field === "") quoted = true;
    else if (char === delimiter) endField();
    else if (char === "\n") endRow();
    else if (char === "\r") {
      if (source[index + 1] === "\n") index += 1;
      endRow();
    } else field += char;
    index += 1;
  }
  if (field !== "" || row.length > 0) endRow();
  return rows;
};

export const sniffDelimiter = (text: string, name: string): "," | "\t" => {
  if (/\.tsv$/i.test(name)) return "\t";
  const head = text.slice(0, 2_000).split(/\r?\n/)[0] ?? "";
  return (head.match(/\t/g)?.length ?? 0) > (head.match(/,/g)?.length ?? 0) ? "\t" : ",";
};

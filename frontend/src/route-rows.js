// What the route shows of a step: which lines of its code and how its files are named.
const WHOLE = 30; // a step this short is shown as it is
const HEAD = 3; // the signature of a function
const AROUND = 2;

// Rows of one step: {from, hit} is a line with its number, {from, hidden} a folded run that can be opened.
export function codeRows(total, start, highlight, opened = new Set()) {
  const end = start + total - 1;
  const hit = (line) => highlight.some(([first, last]) => line >= first && line <= last);
  const near = (line) => total <= WHOLE || line < start + HEAD
    || (highlight.length ? highlight.some(([first, last]) => line >= first - AROUND && line <= last + AROUND) : line < start + WHOLE);
  const rows = [];
  for (let line = start; line <= end; line += 1) {
    if (near(line)) {
      rows.push({ from: line, hit: hit(line) });
      continue;
    }
    let last = line;
    while (last < end && !near(last + 1)) last += 1;
    // A fold that hides one or two lines takes as much room as the lines themselves.
    if (last - line < AROUND || opened.has(line)) {
      for (let number = line; number <= last; number += 1) rows.push({ from: number, hit: false });
    } else rows.push({ from: line, hidden: last - line + 1 });
    line = last;
  }
  return rows;
}

const PLAIN = new Set(['__init__.py', '__main__.py']);

// A file is called by its name; the folder is added when the name alone does not tell which file it is.
export function fileNames(paths) {
  const unique = [...new Set(paths)];
  const times = new Map();
  for (const path of unique) {
    const name = path.split('/').at(-1);
    times.set(name, (times.get(name) ?? 0) + 1);
  }
  return (path) => {
    const parts = path.split('/');
    const name = parts.at(-1);
    return (PLAIN.has(name) || times.get(name) > 1) && parts.length > 1 ? parts.slice(-2).join('/') : name;
  };
}

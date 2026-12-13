const LINE_FEED = String.fromCharCode(10);
const COLUMN_GAP = '  ';
const RULE_CHARACTER = '-';

/**
 * 把表格排成等宽的列，列间空两格。中文等全角字符按两列宽计算，所以在等宽字体里能对齐。
 * 最后一列不补空格，免得每行结尾拖着一串空白。
 */
export function renderTable(
  headers: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headers.map((header, column) =>
    Math.max(displayWidth(header), ...rows.map(row => displayWidth(row[column] ?? ''))),
  );
  const lines = [
    formatRow(headers, widths),
    widths.map(width => RULE_CHARACTER.repeat(width)).join(COLUMN_GAP),
    ...rows.map(row => formatRow(row, widths)),
  ];
  return lines.join(LINE_FEED) + LINE_FEED;
}

function formatRow(cells: readonly string[], widths: readonly number[]): string {
  return widths
    .map((width, column) => {
      const cell = cells[column] ?? '';
      const isLast = column === widths.length - 1;
      return isLast ? cell : cell + ' '.repeat(Math.max(0, width - displayWidth(cell)));
    })
    .join(COLUMN_GAP);
}

/** 终端里的显示宽度：码位超过一个字节的字符（中文、全角符号）按 2 计。 */
function displayWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    width += (character.codePointAt(0) ?? 0) > 0xff ? 2 : 1;
  }
  return width;
}

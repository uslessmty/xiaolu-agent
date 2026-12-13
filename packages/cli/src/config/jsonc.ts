import type { ConfigIssue } from '@xiaolu-agent/core';
import type { ParseError } from 'jsonc-parser';
import { parse, printParseErrorCode } from 'jsonc-parser';

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
const LINE_FEED = String.fromCharCode(10);
/** 一处语法错误常会连带出后面一串；只报最前面几处，其余合并成一句提醒。 */
const MAX_REPORTED_SYNTAX_ISSUES = 5;

/** 语法错误的中文说明，按 jsonc-parser 给出的错误名查。 */
const ERROR_DESCRIPTIONS: Readonly<Record<string, string>> = {
  InvalidSymbol: '有无法识别的符号',
  InvalidNumberFormat: '数字的写法不合法',
  PropertyNameExpected: '这里应当是一个用双引号包起来的属性名',
  ValueExpected: '这里缺少一个值',
  ColonExpected: '这里缺少冒号',
  CommaExpected: '这里缺少逗号',
  CloseBraceExpected: '对象没有闭合，缺少右花括号',
  CloseBracketExpected: '数组没有闭合，缺少右方括号',
  EndOfFileExpected: '内容没有结束',
  InvalidCommentToken: '注释的写法不合法',
  UnexpectedEndOfComment: '注释没有闭合',
  UnexpectedEndOfString: '字符串没有闭合',
  UnexpectedEndOfNumber: '数字没有写完',
  InvalidUnicode: 'Unicode 转义不合法',
  InvalidEscapeCharacter: '转义字符不合法',
  InvalidCharacter: '有非法字符',
};

export interface JsoncParseResult {
  /** 解析结果；有语法错误时为 undefined。空文件或只有注释的文件得到空对象，表示没有配置。 */
  readonly value: unknown;
  /** 语法错误，路径里带文件位置（第几行第几列）。 */
  readonly issues: readonly ConfigIssue[];
}

/** 解析 JSONC 文本：允许注释与尾逗号。语法错误不抛，转成带行列的配置问题。 */
export function parseJsonc(text: string, context: { readonly path: string }): JsoncParseResult {
  const content = text.startsWith(BYTE_ORDER_MARK) ? text.slice(BYTE_ORDER_MARK.length) : text;
  const parseErrors: ParseError[] = [];
  const parsed: unknown = parse(content, parseErrors, {
    allowTrailingComma: true,
    allowEmptyContent: true,
  });
  if (parseErrors.length === 0) return { value: parsed ?? {}, issues: [] };
  const issues = parseErrors
    .slice(0, MAX_REPORTED_SYNTAX_ISSUES)
    .map(error => syntaxIssueOf(error, content, context.path));
  const unreportedCount = parseErrors.length - issues.length;
  if (unreportedCount > 0) {
    issues.push({
      path: context.path,
      message: `还有 ${String(unreportedCount)} 处语法错误没有逐条列出；先改最前面几处，再重新检查`,
    });
  }
  return { value: undefined, issues };
}

function syntaxIssueOf(error: ParseError, content: string, filePath: string): ConfigIssue {
  const offset = Math.max(0, error.offset);
  const textBefore = content.slice(0, offset);
  const lineBreakBefore = textBefore.lastIndexOf(LINE_FEED);
  const line = textBefore.split(LINE_FEED).length;
  const errorName = printParseErrorCode(error.error);
  const description = ERROR_DESCRIPTIONS[errorName] ?? `语法错误（${errorName}）`;
  return {
    path: `${filePath}（第 ${String(line)} 行，第 ${String(offset - lineBreakBefore)} 列）`,
    message: `不是合法的 JSONC：${description}`,
  };
}

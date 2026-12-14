import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  dotenvPath,
  DotenvRejectedError,
  parseDotenv,
  readDotenv,
  writeDotenv,
} from '../src/auth/dotenv.js';
import { DOTENV_PLATFORM } from './support/cli.js';

const BYTE_ORDER_MARK = String.fromCharCode(0xfeff);
const TAB = String.fromCharCode(9);
const LINE_FEED = String.fromCharCode(10);
const CARRIAGE_RETURN_LINE_FEED = String.fromCharCode(13, 10);
const SINGLE_QUOTE = String.fromCharCode(39);
const DOUBLE_QUOTE = String.fromCharCode(34);
const BACKSLASH = String.fromCharCode(92);

const SAMPLE_FILE = '/users/me/.xiaolu-agent/.env';
const FILE_OPTIONS = { platform: DOTENV_PLATFORM };
/** 权限位只有 POSIX 有；Windows 上跳过与权限有关的断言。 */
const ON_POSIX = process.platform !== 'win32';

const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

const text = (...lines: readonly string[]): string => lines.join(LINE_FEED);

/** 用占位符写出带引号、反斜杠、制表符的文本，免得在源码里堆转义。 */
function raw(template: string): string {
  return template
    .replaceAll('<sq>', SINGLE_QUOTE)
    .replaceAll('<dq>', DOUBLE_QUOTE)
    .replaceAll('<bs>', BACKSLASH)
    .replaceAll('<tab>', TAB);
}

/** 造一个临时 home 目录，返回其中 `.env` 的路径。默认连 `.xiaolu-agent` 目录一起建好，文件不建。 */
function newDotenvFile(options: { readonly withDirectory?: boolean } = {}): string {
  const home = mkdtempSync(join(tmpdir(), 'xiaolu-agent-dotenv-'));
  temporaryDirectories.push(home);
  const path = join(home, '.xiaolu-agent', '.env');
  if (options.withDirectory !== false) mkdirSync(dirname(path), { recursive: true });
  return path;
}

function modeOf(path: string): number {
  return statSync(path).mode & 0o777;
}

function rejectionOf(action: () => unknown): DotenvRejectedError | undefined {
  try {
    action();
    return undefined;
  } catch (error) {
    if (error instanceof DotenvRejectedError) return error;
    throw error;
  }
}

describe('parseDotenv', () => {
  it('基本形态：裸值、export 前缀、单引号、双引号、注释与空行、空值', () => {
    const result = parseDotenv(
      text(
        '# 凭证',
        'ZHIPU_API_KEY=abc123',
        '  OPENAI_API_KEY = padded  ',
        `export DEEPSEEK_API_KEY='single quoted "value"'`,
        `KIMI_API_KEY="double quoted 'value'"`,
        'MOONSHOT_API_KEY=',
        '',
        '   # 缩进的注释',
      ),
      { path: SAMPLE_FILE },
    );

    expect(result).toEqual({
      values: {
        ZHIPU_API_KEY: 'abc123',
        OPENAI_API_KEY: 'padded',
        DEEPSEEK_API_KEY: 'single quoted "value"',
        KIMI_API_KEY: "double quoted 'value'",
        MOONSHOT_API_KEY: '',
      },
      issues: [],
    });
  });

  it('带 BOM 的文件与 CRLF 行尾都能解析', () => {
    const result = parseDotenv(
      BYTE_ORDER_MARK + ['A=1', 'B=2', ''].join(CARRIAGE_RETURN_LINE_FEED),
      { path: SAMPLE_FILE },
    );

    expect(result).toEqual({ values: { A: '1', B: '2' }, issues: [] });
  });

  it('双引号里只认两种转义（反斜杠加双引号、两个反斜杠），其余反斜杠是字面内容', () => {
    const result = parseDotenv(
      text(
        raw('A=<dq>a<bs><dq>b<bs><bs>c<dq>'),
        raw('B=<dq>x<bs>ny<dq>'),
        raw('C=<dq><bs><dq><dq>'),
      ),
      { path: SAMPLE_FILE },
    );

    expect(result.values).toEqual({
      A: 'a' + DOUBLE_QUOTE + 'b' + BACKSLASH + 'c',
      B: 'x' + BACKSLASH + 'ny',
      C: DOUBLE_QUOTE,
    });
  });

  it('不加引号的值：行内注释、紧贴值的 #、整段是注释、空值', () => {
    const result = parseDotenv(
      text('A=value # comment', 'B=abc#def', 'C=#comment', 'D= # comment', 'E=a # one # two', 'F='),
      { path: SAMPLE_FILE },
    );

    expect(result.values).toEqual({ A: 'value', B: 'abc#def', C: '', D: '', E: 'a', F: '' });
  });

  it('引号后面可以跟注释', () => {
    const result = parseDotenv(text("A='x' # note", 'B="y"  ', "C='z'#tight"), {
      path: SAMPLE_FILE,
    });

    expect(result.values).toEqual({ A: 'x', B: 'y', C: 'z' });
  });

  it('不做变量展开', () => {
    const result = parseDotenv(text('A=${HOME}', 'B=$HOME'), { path: SAMPLE_FILE });

    expect(result.values).toEqual({ A: '${HOME}', B: '$HOME' });
  });

  it('export 只在后面跟着空白时才算前缀', () => {
    const result = parseDotenv(
      text('exportfoo=1', 'export=2', 'export A=3', raw('export<tab>B=4')),
      { path: SAMPLE_FILE },
    );

    expect(result.values).toEqual({ exportfoo: '1', export: '2', A: '3', B: '4' });
  });

  it('空文本', () => {
    expect(parseDotenv('', { path: SAMPLE_FILE })).toEqual({ values: {}, issues: [] });
  });

  it('读不懂的行逐条报出行号，并且整个文件都不取值', () => {
    const result = parseDotenv(
      text('GOOD=1', 'BROKEN', 'A B=1', "C='unterminated", "D='x' junk", 'E="y" junk', 'GOOD=2'),
      { path: SAMPLE_FILE },
    );
    const messages = result.issues.map(issue => issue.message);

    expect(result.values).toEqual({});
    expect(result.issues.every(issue => issue.path === SAMPLE_FILE)).toBe(true);
    expect(messages).toHaveLength(6);
    expect(messages[0]).toBe('第 2 行：缺少等号，不是 KEY=VALUE 的形式');
    expect(messages[1]).toMatch(/^第 3 行：不是 KEY=VALUE 的形式$/);
    expect(messages[2]).toMatch(/^第 4 行（C）：单引号没有闭合$/);
    expect(messages[3]).toMatch(/^第 5 行（D）：引号后面/);
    expect(messages[4]).toMatch(/^第 6 行（E）：引号后面/);
    expect(messages[5]).toMatch(/^第 7 行（GOOD）：与第 1 行/);
  });

  it('双引号没闭合', () => {
    const result = parseDotenv(text('A="abc'), { path: SAMPLE_FILE });

    expect(result.values).toEqual({});
    expect(result.issues.map(issue => issue.message)).toEqual(['第 1 行（A）：双引号没有闭合']);
  });
});

describe('dotenvPath', () => {
  it('默认在 home 目录下的 .xiaolu-agent/.env', () => {
    expect(dotenvPath({ env: {}, homeDir: '/users/me' })).toBe(
      join('/users/me', '.xiaolu-agent', '.env'),
    );
  });

  it('XIAOLU_AGENT_HOME 替代的是 home 目录', () => {
    expect(dotenvPath({ env: { XIAOLU_AGENT_HOME: '/elsewhere' }, homeDir: '/users/me' })).toBe(
      join('/elsewhere', '.xiaolu-agent', '.env'),
    );
  });
});

describe('readDotenv', () => {
  it('文件不存在时返回空对象', () => {
    expect(readDotenv(newDotenvFile(), FILE_OPTIONS)).toEqual({});
  });

  it.skipIf(!ON_POSIX)('权限是 600 时正常读取', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1'));
    chmodSync(path, 0o600);

    expect(readDotenv(path, FILE_OPTIONS)).toEqual({ A: '1' });
  });

  it.skipIf(!ON_POSIX)('权限 644：拒绝加载，问题指向文件并带上修复命令', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1'));
    chmodSync(path, 0o644);

    const rejected = rejectionOf(() => readDotenv(path, FILE_OPTIONS));

    expect(rejected).toBeInstanceOf(DotenvRejectedError);
    expect(rejected?.reason).toBe('permissions');
    expect(rejected?.issues).toHaveLength(1);
    expect(rejected?.issues[0]?.path).toBe(path);
    expect(rejected?.issues[0]?.message).toContain('644');
    expect(rejected?.issues[0]?.message).toContain(`chmod 600 ${path}`);
  });

  it.skipIf(!ON_POSIX)('权限 640（同组可读）同样拒绝', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1'));
    chmodSync(path, 0o640);

    expect(rejectionOf(() => readDotenv(path, FILE_OPTIONS))?.reason).toBe('permissions');
  });

  it('win32 没有权限位，不看权限', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1'));
    if (ON_POSIX) chmodSync(path, 0o644);

    expect(readDotenv(path, { platform: 'win32' })).toEqual({ A: '1' });
  });

  it('有读不懂的行：按语法问题拒绝，一个值都不给', () => {
    const path = newDotenvFile();
    writeFileSync(path, text("A='unterminated", 'B=2'));
    chmodSync(path, 0o600);

    const rejected = rejectionOf(() => readDotenv(path, FILE_OPTIONS));

    expect(rejected?.reason).toBe('syntax');
    expect(rejected?.issues.map(issue => issue.message)).toEqual(['第 1 行（A）：单引号没有闭合']);
  });
});

describe('writeDotenv', () => {
  it('文件与目录都不存在时创建：内容正确，权限 600', () => {
    const path = newDotenvFile({ withDirectory: false });

    writeDotenv(path, { ZHIPU_API_KEY: 'abc123' }, FILE_OPTIONS);

    expect(readFileSync(path, 'utf8')).toBe(text('ZHIPU_API_KEY=abc123', ''));
    if (ON_POSIX) expect(modeOf(path)).toBe(0o600);
  });

  it('新键追加在末尾', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1'));

    writeDotenv(path, { B: '2' }, FILE_OPTIONS);

    expect(readFileSync(path, 'utf8')).toBe(text('A=1', 'B=2', ''));
  });

  it('改已有的键：注释、空行、别的键与顺序原样保留；值为 undefined 是删除', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('# 凭证', 'A=old', '', 'export B=keep', 'C=3', '# 结尾'));

    writeDotenv(path, { A: 'new', B: undefined, D: '4' }, FILE_OPTIONS);

    expect(readFileSync(path, 'utf8')).toBe(
      text('# 凭证', 'A=new', '', 'C=3', '# 结尾', 'D=4', ''),
    );
  });

  it('文件里同一个键出现两次时，改写后只剩一行', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1', 'B=1', 'A=2'));

    writeDotenv(path, { A: 'x' }, FILE_OPTIONS);

    expect(readFileSync(path, 'utf8')).toBe(text('A=x', 'B=1', ''));
  });

  it('原文用 CRLF 时保持 CRLF；末尾没有换行时补上', () => {
    const path = newDotenvFile();
    writeFileSync(path, 'A=1' + CARRIAGE_RETURN_LINE_FEED + 'B=2');

    writeDotenv(path, { B: '3', C: '4' }, FILE_OPTIONS);

    expect(readFileSync(path, 'utf8')).toBe(
      ['A=1', 'B=3', 'C=4', ''].join(CARRIAGE_RETURN_LINE_FEED),
    );
  });

  it.each([
    "it's",
    'a"b',
    `a'b"c`,
    'a' + BACKSLASH + 'b',
    'has space',
    'a#b',
    'a #b',
    '$HOME ${X}',
    '#leading',
    '-leading-dash',
  ])('值 %j 需要引号时写出的形态能原样读回', value => {
    const path = newDotenvFile();

    writeDotenv(path, { KEY: value }, FILE_OPTIONS);

    const written = readFileSync(path, 'utf8');
    expect(written.split(LINE_FEED)).toHaveLength(2);
    expect(parseDotenv(written, { path }).values).toEqual({ KEY: value });
  });

  it('值里有换行：拒绝写入，文件保持原样', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1'));

    expect(() => {
      writeDotenv(path, { A: 'x' + LINE_FEED + 'B=evil' }, FILE_OPTIONS);
    }).toThrow('控制字符');
    expect(readFileSync(path, 'utf8')).toBe(text('A=1'));
  });

  it('值里有制表符也算控制字符：拒绝写入（多半是粘贴时带上的）', () => {
    const path = newDotenvFile();

    expect(() => {
      writeDotenv(path, { A: 'x' + TAB + 'y' }, FILE_OPTIONS);
    }).toThrow('控制字符');
    expect(existsSync(path)).toBe(false);
  });

  it('键名不合法时拒绝写入', () => {
    const path = newDotenvFile();

    expect(() => {
      writeDotenv(path, { 'A B': '1' }, FILE_OPTIONS);
    }).toThrow('键名');
    expect(existsSync(path)).toBe(false);
  });

  it('只删键而文件不存在：不创建文件', () => {
    const path = newDotenvFile({ withDirectory: false });

    writeDotenv(path, { A: undefined }, FILE_OPTIONS);

    expect(existsSync(path)).toBe(false);
  });

  it.skipIf(!ON_POSIX)('改写后权限收紧到 600', () => {
    const path = newDotenvFile();
    writeFileSync(path, text('A=1'));
    chmodSync(path, 0o644);

    writeDotenv(path, { A: '2' }, FILE_OPTIONS);

    expect(modeOf(path)).toBe(0o600);
  });
});

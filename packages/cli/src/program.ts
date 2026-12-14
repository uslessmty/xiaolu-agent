import { Command, CommanderError } from 'commander';

import { registerAuthCommands } from './commands/auth.js';
import { registerConfigCommands } from './commands/config.js';
import { registerModelsCommands } from './commands/models.js';
import { registerProviderCommands } from './commands/provider.js';
import { registerRunCommands } from './commands/run.js';
import type { CommandContext } from './commands/shared.js';
import type { CliDependencies } from './runtime.js';
import { USAGE } from './runtime.js';

const LINE_FEED = String.fromCharCode(10);

/** 帮助里的几个固定标题，换成中文。 */
const HELP_TITLES: Readonly<Record<string, string>> = {
  'Usage:': '用法：',
  'Arguments:': '参数：',
  'Options:': '选项：',
  'Global Options:': '全局选项：',
  'Commands:': '命令：',
};

/** commander 报用法错误时带的错误码，换成看得懂的说法。 */
const USAGE_ERROR_LABELS: Readonly<Record<string, string>> = {
  'commander.unknownCommand': '不认识的命令',
  'commander.unknownOption': '不认识的选项',
  'commander.missingArgument': '缺少必填参数',
  'commander.missingMandatoryOptionValue': '缺少必填选项',
  'commander.optionMissingArgument': '选项后面少了值',
  'commander.conflictingOption': '两个选项不能同时用',
  'commander.excessArguments': '参数多了',
  'commander.invalidArgument': '选项的值不合法',
};

/**
 * 解析命令行参数并执行对应动作，返回进程退出码。
 * 只通过 dependencies 与外界交互；除了 commander 打印帮助，不碰 process。
 */
export async function run(argv: readonly string[], dependencies: CliDependencies): Promise<number> {
  let exitCode = 0;
  const program = new Command();
  program
    .name('xiaolu-agent')
    .usage('<命令> [选项]')
    .description('管理模型厂商与配置，并向模型发请求')
    .version(dependencies.version, '-v, --version', '打印版本号');
  program.exitOverride();
  program.configureOutput({
    writeOut: text => {
      dependencies.output.writeStdout(text);
    },
    writeErr: text => {
      dependencies.output.writeStderr(text);
    },
    // 用法错误统一在下面写成中文，commander 自己的那行英文不输出。
    outputError: () => undefined,
  });
  program.configureHelp({
    styleTitle: title => HELP_TITLES[title] ?? title,
    subcommandTerm: subcommandTermOf,
  });
  program.helpOption('-h, --help', '显示帮助');
  program.helpCommand('help [command]', '显示某个命令的用法');
  // 内置的 help 命令在命令列表里也用中文写法。
  const helpCommand = program.commands.find(command => command.name() === 'help');
  helpCommand?.usage('[命令]');

  const context: CommandContext = {
    dependencies,
    exit: code => {
      exitCode = code;
    },
  };
  registerRunCommands(program, context);
  registerAuthCommands(program, context);
  registerProviderCommands(program, context);
  registerModelsCommands(program, context);
  registerConfigCommands(program, context);

  try {
    await program.parseAsync([...argv], { from: 'user' });
  } catch (error) {
    if (!(error instanceof CommanderError)) throw error;
    // --help 与 --version：内容已经打印好了。
    if (error.exitCode === 0) return 0;
    // 一个命令都没给：commander 已经把帮助打到了 stderr，这里不再多说。
    if (error.code !== 'commander.help') {
      const label = USAGE_ERROR_LABELS[error.code] ?? '命令写法不对';
      const detail = error.message.replace(/^error: /, '');
      dependencies.output.writeStderr(
        `用法错误：${label}（${detail}）。${LINE_FEED}${USAGE}${LINE_FEED}`,
      );
    }
    return 1;
  }
  return exitCode;
}

/**
 * 上一级帮助的命令列表里每个命令怎么写。commander 缺省写的是英文的 `[options]` 与 `<prompt>`，
 * 这里改用各命令自己写的用法行；用法行不含命令名时补上。
 */
function subcommandTermOf(command: Command): string {
  const usage = command.usage();
  return usage.startsWith(command.name()) ? usage : `${command.name()} ${usage}`;
}

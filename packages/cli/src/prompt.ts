import {
  confirm as askConfirm,
  isCancel,
  password as askPassword,
  select as askSelect,
} from '@clack/prompts';

import type { PromptAdapter, SelectOption } from './runtime.js';

/** 生产用的交互提问：走 @clack/prompts，直接读写进程的标准输入输出。用户按取消时按"没有回答"处理。 */
export function createClackPrompt(): PromptAdapter {
  return {
    async select<T extends string>(
      title: string,
      options: readonly SelectOption<T>[],
    ): Promise<T | undefined> {
      // clack 的选项类型对泛型值推不出来，所以按字符串调；值本来就是字符串，原样转回去。
      const answer = await askSelect<string>({
        message: title,
        options: options.map(option => ({
          value: option.value,
          label: option.label,
          ...(option.hint === undefined ? {} : { hint: option.hint }),
        })),
      });
      return isCancel(answer) ? undefined : (answer as T);
    },
    async password(title: string): Promise<string | undefined> {
      const answer = await askPassword({ message: title });
      return isCancel(answer) ? undefined : answer;
    },
    async confirm(title: string): Promise<boolean> {
      const answer = await askConfirm({ message: title, active: '是', inactive: '否' });
      return isCancel(answer) ? false : answer;
    },
  };
}

import { describe, expect, it } from 'vitest';

import {
  createValidator,
  PROJECT_CONFIG_SCHEMA,
  USER_CONFIG_SCHEMA,
} from '../src/config/schema/index.js';
import { validProjectConfig, validUserConfig } from './samples/valid.js';

describe('配置 schema 与样例', () => {
  it('有效样例：用户级过用户 schema，项目级过项目 schema（类型侧由 satisfies 把关）', () => {
    const validator = createValidator();

    expect(validator.user(validUserConfig)).toBe(true);
    expect(validator.project(validProjectConfig)).toBe(true);
  });

  it('样例经过 JSON 往返后仍然通过：配置文件里读出来的就是这种形状', () => {
    const validator = createValidator();
    const roundTrippedUser: unknown = JSON.parse(JSON.stringify(validUserConfig));
    const roundTrippedProject: unknown = JSON.parse(JSON.stringify(validProjectConfig));

    expect(validator.user(roundTrippedUser)).toBe(true);
    expect(validator.project(roundTrippedProject)).toBe(true);
  });

  it('项目级 schema 拒绝用户级的内容，并指出是哪个字段', () => {
    const validator = createValidator();
    const roundTrippedUser: unknown = JSON.parse(JSON.stringify(validUserConfig));

    expect(validator.project(roundTrippedUser)).toBe(false);
    const errors = (validator.project.errors ?? []).map(error => {
      const extraProperty: unknown =
        error.keyword === 'additionalProperties' ? error.params['additionalProperty'] : undefined;
      return [error.instancePath, error.keyword, extraProperty];
    });
    expect(errors).toContainEqual(['/providers/my-relay', 'additionalProperties', 'kind']);
    expect(errors).toContainEqual(['/providers/my-relay', 'additionalProperties', 'apiKeyEnv']);
    expect(errors).toContainEqual(['', 'additionalProperties', 'permissions']);
  });

  it('用户级 schema 要求每个厂商都写 kind', () => {
    const validator = createValidator();

    expect(validator.user({ providers: { x: { baseUrl: 'https://x.example.com/v1' } } })).toBe(
      false,
    );
    expect(
      (validator.user.errors ?? []).map(error => [error.instancePath, error.keyword]),
    ).toContainEqual(['/providers/x', 'required']);
  });

  it('字段形状固定的对象都不接受未定义的字段', () => {
    for (const schema of [USER_CONFIG_SCHEMA, PROJECT_CONFIG_SCHEMA]) {
      expectClosedObjects(schema, 'schema');
    }
  });
});

/** 有 properties 的对象是固定形状的，必须关掉 additionalProperties；按键取值的表（没有 properties）不受此限。 */
function expectClosedObjects(node: unknown, location: string): void {
  if (typeof node !== 'object' || node === null || Array.isArray(node)) return;
  const record: Record<string, unknown> = { ...node };
  if ('properties' in record) {
    expect(record.additionalProperties, location).toBe(false);
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === 'enum' || key === 'required') continue;
    expectClosedObjects(value, `${location}/${key}`);
  }
}

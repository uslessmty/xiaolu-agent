/** 权限规则的形状：对哪个工具、参数匹配什么、给出什么决定。 */
export interface PermissionRule {
  readonly tool: string;
  readonly match?: { readonly [key: string]: string };
  readonly decision: 'allow' | 'deny' | 'ask';
}

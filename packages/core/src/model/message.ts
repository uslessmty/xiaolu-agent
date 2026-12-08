/** 只给原厂适配器读写的不透明口袋；SDK 本身永不解析其内容。 */
export interface ProviderMeta {
  readonly [key: string]: unknown;
}

export interface WithProviderMeta {
  readonly providerMeta?: ProviderMeta;
}

export type Role = 'system' | 'user' | 'assistant' | 'tool';

/** 媒体字节所在的位置：可拉取的地址、内联的 base64、或媒体库（MediaStore）里的内容寻址句柄。 */
export type MediaSource =
  { readonly url: string } | { readonly data: string } | { readonly ref: string };

/**
 * 消息的语义部件。跨厂商有相同语义的内容归一为部件；只有原厂适配器看得懂的信息放 providerMeta。
 */
export type Part =
  | ({ readonly type: 'text'; readonly text: string; readonly cache?: boolean } & WithProviderMeta)
  | ({
      readonly type: 'reasoning';
      readonly text: string;
      readonly signature?: string;
    } & WithProviderMeta)
  | ({
      readonly type: 'tool-call';
      readonly id: string;
      readonly name: string;
      readonly input: unknown;
    } & WithProviderMeta)
  | ({
      readonly type: 'tool-result';
      readonly toolCallId: string;
      readonly name: string;
      readonly content: readonly Part[];
      readonly isError?: boolean;
    } & WithProviderMeta)
  | ({
      readonly type: 'image' | 'video' | 'audio' | 'file';
      readonly mime: string;
      readonly source: MediaSource;
    } & WithProviderMeta);

export interface Message extends WithProviderMeta {
  readonly role: Role;
  readonly parts: readonly Part[];
}

/** 媒体字节的内容寻址存储。core 只定义接口；实现由宿主提供（文件系统、对象存储等）。 */
export interface MediaStore {
  /** 存入字节，返回按内容哈希得到的句柄：同样的字节永远得到同样的句柄。 */
  put(bytes: Uint8Array): Promise<{ readonly ref: string }>;
  /** 按句柄取回字节。 */
  get(ref: string): Promise<Uint8Array>;
}

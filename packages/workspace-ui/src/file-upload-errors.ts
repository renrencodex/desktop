import type { FileUploadClientFailure } from "@cloud-machine/client-contracts";

/** Web 和桌面端只显示受控文案，不展示浏览器或远端返回的原始异常。 */
export const FILE_UPLOAD_ERROR_MESSAGES = {
  FILE_UPLOAD_LOCAL_READ_FAILED:
    "无法读取本地文件，请确认文件已下载完成且没有程序正在修改它，再重新选择",
  FILE_UPLOAD_LOCAL_NOT_FOUND: "找不到本地文件，请确认文件未被移动或删除后重新选择",
  FILE_UPLOAD_LOCAL_FORBIDDEN: "没有读取本地文件的权限，请检查权限后重新选择",
  FILE_UPLOAD_LOCAL_CHANGED: "读取的文件大小与所选文件不符，请等待文件写入完成后重新选择",
  FILE_UPLOAD_EDIT_CONFLICT: "目标文件有未保存的修改，请先保存或撤销修改再上传",
  FILE_UPLOAD_TARGET_CHANGED: "上传期间目标路径发生变化，请刷新目录后重试",
  FILE_UPLOAD_WRITE_FAILED: "云电脑写入文件失败，请检查目标目录和磁盘状态",
  FILE_UPLOAD_TOO_LARGE: "文件超过云电脑目标文件系统的大小限制，请更换目录或拆分文件",
  FILE_UPLOAD_STALLED: "上传已停止：长时间没有传输进度，请重试",
  FILE_UPLOAD_LIMIT_REACHED: "这台电脑正在处理过多上传，请稍后重试",
  FILE_UPLOAD_INVALID: "上传数据校验失败，请重新上传",
  FILE_UPLOAD_CANCELLED: "上传已取消",
  FILE_UPLOAD_BACKPRESSURE: "电脑上传通道拥塞，请稍后重试",
  FILE_UPLOAD_CONNECTION_LOST: "上传通道已断开，请重试",
  FILE_UPLOAD_ERROR: "上传通道异常，请重试",
  FS_NO_SPACE: "云电脑磁盘空间不足，请清理目标磁盘后重试",
  FS_QUOTA_EXCEEDED: "云电脑磁盘配额已用完，请清理文件或增加配额后重试",
  FS_READ_ONLY: "云电脑目标目录为只读，请选择可写目录",
  FS_ALREADY_EXISTS: "目标位置已存在同名项目，请更换名称后重试",
  FS_INVALID: "云电脑无法处理该路径，请检查文件名和目标目录",
  AGENT_MAINTENANCE: "云电脑正在维护，请稍后重试",
} satisfies Record<FileUploadClientFailure, string> & Record<string, string>;

export function localReadFailureCode(error: unknown) {
  switch ((error as { name?: unknown } | null)?.name) {
    case "NotFoundError":
      return "FILE_UPLOAD_LOCAL_NOT_FOUND";
    case "SecurityError":
    case "NotAllowedError":
      return "FILE_UPLOAD_LOCAL_FORBIDDEN";
    default:
      return "FILE_UPLOAD_LOCAL_READ_FAILED";
  }
}

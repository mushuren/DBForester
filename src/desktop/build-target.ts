// 开发模式与打包脚本共用资源目录。保留已有 DEB 缓存，RPM 独立准备。
export function desktopBuildTarget(
  target = `${process.platform}-${process.arch}`,
  linuxFormat = process.env.DESKTOP_LINUX_FORMAT ?? "deb",
) {
  if (target.startsWith("linux-") && linuxFormat !== "deb" && linuxFormat !== "rpm") {
    throw new Error("DESKTOP_LINUX_FORMAT 仅支持 deb 或 rpm。");
  }
  const format = target.startsWith("win32-") ? "exe" : target.startsWith("darwin-") ? "dmg"
    : linuxFormat === "rpm" ? "rpm" : "deb";
  return { format, directory: format === "rpm" ? target + "-rpm" : target } as const;
}

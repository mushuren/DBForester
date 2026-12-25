export interface AppInfo {
  name: string;
  description: string;
  version: string;
  platform: string;
  arch: string;
  build: {
    builtAt: string | null;
    commit: string | null;
  };
}

export function versionLabel(version: string) {
  if (version === '0.0.0') return '尚未正式发布';
  return version.split('+')[0].includes('-') ? '预发布版本' : undefined;
}

export function formatAppInfo(info: AppInfo, systemLabel: '系统' | '服务端系统') {
  const label = versionLabel(info.version);
  return [
    info.name, `版本：${info.version}`, ...(label ? [label] : []),
    `${systemLabel}：${info.platform} ${info.arch}`,
    `构建时间：${info.build.builtAt ?? '未提供'}`,
    `提交：${info.build.commit ?? '未提供'}`,
  ].join('\n');
}

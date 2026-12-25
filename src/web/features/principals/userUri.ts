import type { UriProfile } from '../../../shared/uri-profile';
import type { PrincipalIdentity } from './principalModel';

function encode(value: string) {
  try {
    return encodeURIComponent(value).replace(/[!'()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  } catch {
    throw new Error('连接信息中含有无效的字符。');
  }
}

function validDatabase(name: string) {
  return !!name && !/[\s/\\."$\0]/.test(name) && new TextEncoder().encode(name).length < 64;
}

// An explicit resource can come from a direct role, a custom role or a group.
// A wildcard or incomplete grant invalidates the inference, not the suggestions.
export function businessDatabases(inheritedPrivileges: unknown) {
  const databases = new Set<string>();
  let ambiguous = false;
  if (Array.isArray(inheritedPrivileges)) {
    for (const grant of inheritedPrivileges) {
      const resource = grant?.resource;
      if (resource?.cluster === true) continue;
      if (!Array.isArray(grant?.actions) || !grant.actions.length || resource?.anyResource ||
          typeof resource?.db !== 'string' || !validDatabase(resource.db)) {
        ambiguous = true;
        continue;
      }
      if (!['admin', 'local', 'config'].includes(resource.db)) databases.add(resource.db);
    }
  }
  const choices = [...databases].sort();
  return { initial: !ambiguous && choices.length === 1 ? choices[0] : '', choices };
}

function invalidHost(srv: boolean): never {
  throw new Error(srv ? '请填写一个有效的 SRV 域名，不含端口。' : '请填写有效的主机名或 IP 和端口，多个地址用逗号分隔。');
}

function checkHost(host: string, srv: boolean) {
  const match = /^(\[[\da-f:.]+\]|[a-z\d_.-]+)(?::(\d{1,5}))?$/i.exec(host);
  if (!match) invalidHost(srv);
  const [, name, port] = match;
  if (port && (srv || Number(port) < 1 || Number(port) > 65535)) invalidHost(srv);
  // URL validates bracketed IPv6. Reject abbreviated, octal or hexadecimal IPv4
  // spellings so that browsers and clients will agree on the destination.
  let normalized: string;
  try {
    normalized = new URL('http://' + name).hostname;
  } catch {
    invalidHost(srv);
  }
  if (name.startsWith('[')) {
    if (srv) invalidHost(true);
    return /^\[(?:::1?|::ffff:7f[\da-f]{2}:[\da-f]+)\]$/.test(normalized);
  }
  if (name.toLowerCase() !== normalized) invalidHost(srv);
  const domain = normalized.replace(/\.$/, '');
  const labels = domain.split('.');
  if (domain.length > 253 || labels.some(label => !/^[a-z\d_](?:[a-z\d_-]{0,61}[a-z\d_])?$/.test(label))) invalidHost(srv);
  if (srv && (labels.length < 2 || domain.includes('_') || /^\d+(\.\d+){3}$/.test(domain))) invalidHost(true);
  return domain === 'localhost' || domain.endsWith('.localhost') || domain === '0.0.0.0' || domain.startsWith('127.') && /^\d+(\.\d+){3}$/.test(domain);
}

export function userUri(profile: UriProfile, target: PrincipalIdentity, database: string, address = profile.hosts.join(',')) {
  if (target.kind !== 'users' || target.database === '$external' || !target.name || target.name.includes('\0') ||
      !validDatabase(target.database)) throw new Error('该账号不适用密码连接 URI。');
  if (database && !validDatabase(database)) throw new Error('请检查默认数据库名称及长度。');
  const { scheme, options } = profile;
  const srv = scheme === 'mongodb+srv';
  const hosts = address.split(',').map(host => host.trim());
  if (/[\r\n\t]/.test(address) || (srv || options.directConnection || options.loadBalanced) && hosts.length !== 1) {
    invalidHost(srv);
  }
  const local = hosts.map(host => checkHost(host, srv)).some(Boolean);
  const params = ['authSource=' + encode(target.database)];
  for (const key of ['replicaSet', 'tls', 'directConnection', 'loadBalanced', 'srvServiceName', 'srvMaxHosts'] as const) {
    if (options[key] !== undefined) params.push(key + '=' + encode(String(options[key])));
  }
  const prefix = scheme + '://' + encode(target.name) + ':';
  const suffix = '@' + hosts.join(',') + '/' + encode(database) + '?' + params.join('&');
  return {
    template: prefix + '<password>' + suffix,
    masked: prefix + '••••••••' + suffix,
    local,
    complete(password: string) {
      if (!password || password.includes('\0')) throw new Error('请检查登录密码。');
      return prefix + encode(password) + suffix;
    },
  };
}

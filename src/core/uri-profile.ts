import { MongoClient } from "mongodb";
import type { UriProfile } from "../shared/uri-profile.js";
import type { ConnectionSecret } from "./connections.js";
import { AppError } from "./errors.js";
import type { Vault } from "./security.js";
import { runtimeRevision, type ConnectionRow } from "./store.js";

// Parse the saved URI and driver overrides together. Only copy specific routing
// values. Do not pass through the seed URI, credentials, file paths or raw options.
export function uriProfile(row: ConnectionRow, vault: Vault): UriProfile {
  let client: MongoClient | undefined;
  try {
    const secret = vault.decrypt<ConnectionSecret>(row.secret);
    client = new MongoClient(secret.uri, secret.options);
    const parsed = client.options;
    const scheme = parsed.srvHost ? "mongodb+srv" : "mongodb";
    const hosts = parsed.srvHost ? [parsed.srvHost] : parsed.hosts.map(host => host.toString());
    if (!hosts.length || parsed.hosts.some(host => host.socketPath) ||
        hosts.some(host => !host || /[%\\/@?#\s]/.test(host))) {
      throw new Error();
    }
    const options: UriProfile["options"] = {};
    if (parsed.replicaSet) options.replicaSet = parsed.replicaSet;
    if (parsed.directConnection) options.directConnection = true;
    if (parsed.loadBalanced) options.loadBalanced = true;
    if (typeof parsed.tls === "boolean") options.tls = parsed.tls;
    if (parsed.srvHost) {
      if (parsed.srvServiceName !== "mongodb") options.srvServiceName = parsed.srvServiceName;
      if (parsed.srvMaxHosts) options.srvMaxHosts = parsed.srvMaxHosts;
    }
    const warnings: string[] = [];
    if (parsed.tlsCAFile || parsed.tlsCertificateKeyFile || parsed.tlsCRLFile ||
        parsed.ca || parsed.crl || parsed.cert || parsed.key || parsed.pfx) {
      warnings.push("连接使用本地证书配置，接收方需在自己的客户端配置证书。");
    }
    if (parsed.rejectUnauthorized === false || parsed.checkServerIdentity) {
      warnings.push("复制的 URI 保留标准证书校验，请确认接收方信任服务器证书。");
    }
    if (parsed.proxyHost) warnings.push("当前连接使用代理，接收方需自行配置网络代理。");
    if (parsed.srvHost && parsed.tls === false) warnings.push("当前 SRV 连接已明确关闭 TLS，请核对接收方的网络安全要求。");
    return { scheme, hosts, options, runtime_revision: runtimeRevision(row), warnings };
  } catch {
    throw new AppError(422, "URI_PROFILE", "无法提取可分享的连接地址，请检查连接配置。");
  } finally {
    // Without connect(), no network, DNS or certificate I/O takes place.
    void client?.close().catch(() => {});
  }
}

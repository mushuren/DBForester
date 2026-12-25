import { MongoClient } from "mongodb";
import type { ConnectionSecret } from "./connections.js";
import type { Vault } from "./security.js";

// Let the same driver resolve credentials, authSource defaults, ports, IPv6 and option overrides.
// Construction only parses the configuration. No DNS lookup or authentication is performed.
export function querySourceKeys(vault: Vault, cid: string, secret: ConnectionSecret) {
  let client: MongoClient | undefined;
  try {
    client = new MongoClient(secret.uri, secret.options);
    const o = client.options, c = o.credentials;
    const digest = (domain: string, values: unknown[]) =>
      vault.operationDigest(Buffer.from(JSON.stringify([domain, cid, ...values])));
    const identity = digest("query-identity", [
      c?.username, c?.source, c?.mechanism,
      c?.mechanism === "MONGODB-X509" && !c.username ? o.tlsCertificateKeyFile : undefined,
    ]);
    const hosts = o.srvHost ? ["srv", o.srvHost.toLowerCase(), o.srvServiceName] :
      ["seeds", ...new Set(o.hosts.map(host => host.toString()).sort())];
    return { identity, id: digest("query-source", [hosts, o.replicaSet, o.directConnection, o.loadBalanced, identity]) };
  } catch {
    // An old, unreadable configuration remains editable, but cannot own new records.
    return undefined;
  } finally {
    void client?.close().catch(() => {});
  }
}

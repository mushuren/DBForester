/** Only options that can be shared with a different database user and client. */
export interface UriProfile {
  scheme: "mongodb" | "mongodb+srv";
  hosts: string[];
  options: {
    replicaSet?: string;
    tls?: boolean;
    directConnection?: boolean;
    loadBalanced?: boolean;
    srvServiceName?: string;
    srvMaxHosts?: number;
  };
  runtime_revision: number;
  warnings: string[];
}

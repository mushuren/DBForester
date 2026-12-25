/** Stable application identifiers shared by the client, server and packaging tools. */
export const productName = 'DBForester';
export const packageName = 'dbforester';
export const configFilename = `${packageName}.toml`;
export const databaseFilename = `${packageName}.sqlite3`;

export const resetConfirmation = `RESET ${productName}`;
export const sessionCookie = `${packageName}_session`;
export const resetCookie = `${packageName}_reset_challenge`;
export const shardedManifestFormat = `${packageName}-sharded-manifest`;

export const desktopAppId = `org.${packageName}.desktop`;

import { productName } from '../../src/shared/brand.js';
import path from "node:path";
import type { Configuration } from "electron-builder";
import { root } from "./resources.js";

export const windowsAppIcon = path.join(root, "src/web/public/brand/icon.ico");

// Shared by the distributable and the isolated installer acceptance fixture.
export function windowsInstallerOptions(): NonNullable<Configuration["nsis"]> {
  return {
    // The migration hook runs once the entire application archive has been extracted.
    preCompressedFileExtensions: null,
    oneClick: false, perMachine: false, allowElevation: true, allowToChangeInstallationDirectory: true,
    installerIcon: windowsAppIcon, uninstallerIcon: windowsAppIcon,
    include: path.join(root, "assets/desktop/installer.nsh"),
    deleteAppDataOnUninstall: false, runAfterFinish: true,
    createDesktopShortcut: false, createStartMenuShortcut: false,
    installerLanguages: ["zh_CN", "en_US"], artifactName: productName + "-${version}-windows-${arch}-Setup.exe",
  };
}

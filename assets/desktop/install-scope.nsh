; Windows assisted installer only. The uninstaller and the updater protocol
; keep their existing identities. No presence flag alone authorizes a launch.
!define DBFORESTER_INSTALL_ASSETS "${__FILEDIR__}"
Var dbUserRoot
Var dbMachineRoot
Var dbProductMatches
Var dbMachineRegistered
Var dbProductVersion
Var dbFileVersion
!include "${DBFORESTER_INSTALL_ASSETS}\install-migration.nsh"
!include "${DBFORESTER_INSTALL_ASSETS}\install-integrity.nsh"
!include "${DBFORESTER_INSTALL_ASSETS}\install-transition.nsh"

; This hook expands inside the assisted mode page, before its leave callback.
!macro customInstallMode
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE DBForesterModeChosen
!macroend

!macro DBForesterReadInstall HIVE MODE
  ReadRegStr $0 ${HIVE} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ReadRegStr $1 ${HIVE} "${UNINSTALL_REGISTRY_KEY}" UninstallString
  StrCpy $2 "/${MODE}"
  Call DBForesterValidateInstall
!macroend

!macro DBForesterScope
  !define /ifndef DBF_HIVE HKLM
  !define /ifndef DBF_INSTALL "${INSTALL_REGISTRY_KEY}"
  !define /ifndef DBF_UNINSTALL "${UNINSTALL_REGISTRY_KEY}"
  !define DBF_JOURNAL "${DBF_INSTALL}\PendingMigration"
  !insertmacro DBForesterMigration
  !insertmacro DBForesterIntegrity
  !insertmacro DBForesterTransition
  LangString DBForesterStartFailed 2052 "无法启动已安装的 DBForester。请检查程序文件或返回选择为所有人修复安装。"
  LangString DBForesterStartFailed 1033 "Could not start the installed DBForester. Check its files or go back and repair the installation for all users."
  LangString DBForesterUnsafeTarget 2052 "无法安全确定安装目录或更新范围。请检查已有安装，并为每个安装范围选择独立的目录。"
  LangString DBForesterUnsafeTarget 1033 "Cannot safely determine the installation folder or update scope. Check existing installations and choose a separate folder for each scope."
  LangString DBForesterPersonalPreserved 2052 "DBForester 安装未完成。原个人版已保留，未清除本地用户资料。$\r$\n请检查安装目录、磁盘空间及权限后重试。无法确认归属的文件会保留。"
  LangString DBForesterPersonalPreserved 1033 "Setup did not finish. Your per-user installation and data were kept. Check the folder, free space and permissions, then retry. Unidentified files were left in place."
  LangString DBForesterInstallError 2052 "DBForester 安装未完成。请检查安装目录、磁盘空间及权限后重试。无法确认归属的文件会保留。"
  LangString DBForesterInstallError 1033 "Setup did not finish. Check the folder, free space and permissions, then retry. Unidentified files were left in place."
  LangString DBForesterCleanupPending 2052 "已为所有用户安装 DBForester，可以正常使用。原个人版清理未完成，稍后可重新运行安装程序重试。"
  LangString DBForesterCleanupPending 1033 "DBForester is installed for all users and ready to use. Per-user cleanup is incomplete. Run setup again later to retry."

  ; Check the executable's actual version resource, including its translation
  ; table. Do not trust just a file name, DisplayName or an arbitrary command.
  Function DBForesterProduct
    System::Store S
    StrCpy $dbProductVersion ""
    StrCpy $dbFileVersion ""
    StrCpy $dbProductMatches 0
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
    IntOp $1 $1 & 0x410
    StrCmp $1 0 0 done
    System::Call 'version::GetFileVersionInfoSizeW(w r0, *i .r1) i.r2'
    IntCmp $2 0 done done
    IntCmp $2 1048576 done 0 done
    System::Alloc $2
    Pop $3
    StrCmp $3 0 done
    System::Call 'version::GetFileVersionInfoW(w r0, i 0, i r2, p r3) i.r4'
    StrCmp $4 0 release
    System::Call 'version::VerQueryValueW(p r3, w "\VarFileInfo\Translation", *p .r5, *i .r6) i.r4'
    StrCmp $4 0 release
    IntCmp $6 4 0 release
    System::Call '*$5(&i2.r6, &i2.r7)'
    IntFmt $6 "%04x" $6
    IntFmt $7 "%04x" $7
    System::Call 'version::VerQueryValueW(p r3, w "\StringFileInfo\$6$7\ProductName", *p .r5, *i .r9) i.r4'
    StrCmp $4 0 release
    System::Call 'kernel32::lstrcpynW(w .r8, p r5, i ${NSIS_MAX_STRLEN})'
    StrCmp $8 "${PRODUCT_NAME}" 0 release
    StrCpy $dbProductMatches 1
    System::Call 'version::VerQueryValueW(p r3, w "\StringFileInfo\$6$7\ProductVersion", *p .r5, *i .r9) i.r4'
    StrCmp $4 0 release
    System::Call 'kernel32::lstrcpynW(w .r8, p r5, i ${NSIS_MAX_STRLEN})'
    StrCpy $dbProductVersion $8
    System::Call 'version::VerQueryValueW(p r3, w "\StringFileInfo\$6$7\FileVersion", *p .r5, *i .r9) i.r4'
    StrCmp $4 0 release
    System::Call 'kernel32::lstrcpynW(w .r8, p r5, i ${NSIS_MAX_STRLEN})'
    StrCpy $dbFileVersion $8
    release:
      System::Free $3
    done:
      System::Store L
  FunctionEnd

  ; Input: $0 installation folder, $1 uninstall registration, $2 scope.
  ; Output: $7 canonical folder, or empty for an incomplete/unrelated install.
  Function DBForesterValidateInstall
    StrCpy $7 ""
    StrCpy $6 0
    StrCmp $0 "" done
    System::Call 'shlwapi::PathIsRelativeW(w r0) i.r3'
    StrCmp $3 0 0 done
    ClearErrors
    GetFullPathName $0 "$0"
    IfErrors done
    StrCmp $1 '"$0\${UNINSTALL_FILENAME}" $2' 0 done
    StrCpy $6 1
    IfFileExists "$0\${UNINSTALL_FILENAME}" 0 done
    StrCpy $3 "$0\resources\app.asar"
    System::Call 'kernel32::GetFileAttributesW(w r3) i.r4'
    IntOp $4 $4 & 0x410
    StrCmp $4 0 0 done
    ClearErrors
    FileOpen $4 "$3" r
    IfErrors done
    FileSeek $4 0 END $5
    FileClose $4
    IfErrors done
    StrCmp $5 0 done
    StrCpy $1 $0
    StrCpy $0 "$1\${APP_EXECUTABLE_FILENAME}"
    Call DBForesterProduct
    StrCmp $dbProductMatches 1 0 done
    StrCpy $0 "$1\${UNINSTALL_FILENAME}"
    Call DBForesterProduct
    StrCmp $dbProductMatches 1 0 done
    StrCpy $7 $1
    done:
      ClearErrors
  FunctionEnd

  Function DBForesterPersonal
    !insertmacro DBForesterReadInstall HKCU currentuser
    StrCpy $8 1
  FunctionEnd

  Function DBForesterProbe
    System::Store S
    !insertmacro DBForesterReadInstall HKLM allusers
    StrCpy $dbMachineRoot $7
    StrCpy $dbMachineRegistered $6
    StrCpy $8 0
    ${If} ${UAC_IsInnerInstance}
      !insertmacro UAC_AsUser_Call Function DBForesterPersonal ${UAC_SYNCREGISTERS}
    ${Else}
      Call DBForesterPersonal
    ${EndIf}
    StrCmp $8 1 0 invalid
    StrCpy $dbUserRoot $7
    System::Store L
    Return
    invalid:
      Call DBForesterInvalidTarget
  FunctionEnd

  Function DBForesterInvalidTarget
    MessageBox MB_ICONSTOP|MB_OK "$(DBForesterUnsafeTarget)" /SD IDOK
    SetErrorLevel 87
    Quit
  FunctionEnd

  Function DBForesterResolveMode
    Call DBForesterProbe
    ${If} ${isForCurrentUser}
    ${AndIf} ${isForAllUsers}
      Goto invalid
    ${EndIf}
    ; Resolve an update from the running executable's /D target. Without a
    ; target, an older updater cannot safely disambiguate a historical pair.
    ${If} ${isUpdated}
      !insertmacro GetDParameter $0
      StrCpy $1 $0 1 -1
      ${If} $1 == '"'
        StrCpy $0 $0 -1
      ${EndIf}
      ${If} $0 != ""
        ClearErrors
        GetFullPathName $0 "$0"
        IfErrors invalid
      ${EndIf}
      ${If} ${isForCurrentUser}
        StrCmp $0 "" +2
        StrCmp $0 $dbUserRoot 0 invalid
        StrCpy $0 $dbUserRoot
      ${ElseIf} ${isForAllUsers}
        StrCmp $0 "" +2
        StrCmp $0 $dbMachineRoot 0 invalid
        StrCpy $0 $dbMachineRoot
      ${ElseIf} $0 == ""
        StrCmp $dbUserRoot "" machineOnly
        StrCmp $dbMachineRoot "" 0 invalid
        StrCpy $0 $dbUserRoot
        Goto resolved
        machineOnly:
          StrCpy $0 $dbMachineRoot
      ${EndIf}
      resolved:
      StrCmp $0 "" invalid
      ${If} $0 == $dbMachineRoot
        !insertmacro setInstallModePerAllUsers
        StrCpy $hasPerMachineInstallation "1"
        StrCpy $hasPerUserInstallation "0"
        StrCpy $INSTDIR $dbMachineRoot
      ${ElseIf} $0 == $dbUserRoot
        !insertmacro setInstallModePerUser
        StrCpy $hasPerMachineInstallation "0"
        StrCpy $hasPerUserInstallation "1"
        StrCpy $INSTDIR $dbUserRoot
      ${Else}
        Goto invalid
      ${EndIf}
    ${ElseIf} ${UAC_IsInnerInstance}
      !insertmacro setInstallModePerAllUsers
    ${ElseIf} ${isForCurrentUser}
      Call DBForesterModeChosen
    ${ElseIf} ${Silent}
      ; A silent reinstall must not be promoted just because HKLM is nonempty.
      ${If} $installMode == "CurrentUser"
        StrCpy $hasPerMachineInstallation "0"
      ${EndIf}
      Call DBForesterModeChosen
    ${EndIf}
    Return
    invalid:
      Call DBForesterInvalidTarget
  FunctionEnd

  Function DBForesterModeChosen
    ; Retain an existing per-user copy for upgrades of a legacy pair.
    Call DBForesterProbe
    StrCmp $installMode "CurrentUser" 0 done
    StrCmp $dbUserRoot "" 0 done
    StrCmp $dbMachineRoot "" done
    StrCpy $0 $dbMachineRoot
    StrCpy $1 ""
    Call DBForesterCheckTarget
    IfSilent reuse
    ClearErrors
    ${If} ${UAC_IsAdmin}
      ${StdUtils.ExecShellAsUser} $0 "$dbMachineRoot\${APP_EXECUTABLE_FILENAME}" "open" ""
      StrCmp $0 "ok" reuse failed
    ${Else}
      Exec '"$dbMachineRoot\${APP_EXECUTABLE_FILENAME}"'
      IfErrors failed
    ${EndIf}
    reuse:
      SetErrorLevel 0
      Quit
    failed:
      MessageBox MB_ICONSTOP|MB_OK "$(DBForesterStartFailed)"
      ${If} ${isForCurrentUser}
        SetErrorLevel 2
        Quit
      ${EndIf}
      ; Abort returns to the scope page. No successful finish page is shown.
      Abort
    done:
  FunctionEnd
!macroend

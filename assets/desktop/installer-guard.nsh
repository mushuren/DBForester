!include "${__FILEDIR__}\installer-tree.nsh"

; Only a decision made on the interactive uninstall page can authorize cleanup.
; The stock NSIS template also accepts a command-line delete switch. It takes
; precedence over --updated and can be forwarded to an older uninstaller.
!ifdef DELETE_APP_DATA_ON_UNINSTALL
  !error "DBForester requires deleteAppDataOnUninstall: false"
!endif

!macro DBForesterRejectDeleteSwitch
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--delete-app-data" $R1
  ${IfNot} ${Errors}
    SetErrorLevel 87
    Quit
  ${EndIf}
  ClearErrors
  ${If} ${isDeleteAppData}
    SetErrorLevel 87
    Quit
  ${EndIf}
  ClearErrors
!macroend

!macro preInit
  !ifndef BUILD_UNINSTALLER
    !insertmacro DBForesterRejectDeleteSwitch
  !endif
!macroend

!macro customUnInit
  !insertmacro DBForesterRejectDeleteSwitch
!macroend

; Use the current token's Windows known folders even when the installer has
; selected the all-users shell context. Never read a deletion path from argv.
!macro DBForesterFolders FAILED
  System::Call 'shell32::SHGetFolderPathW(p 0, i 0x1a, p 0, i 0, w .r1) i.r3'
  StrCmp $3 0 0 ${FAILED}
  StrCmp $1 "" ${FAILED}
  System::Call 'shell32::SHGetFolderPathW(p 0, i 0x1c, p 0, i 0, w .r2) i.r3'
  StrCmp $3 0 0 ${FAILED}
  StrCmp $2 "" ${FAILED}
  StrCpy $1 "$1\${PRODUCT_FILENAME}"
  StrCpy $2 "$2\${APP_PACKAGE_NAME}-updater"
!macroend

!macro DBForesterPriorLocation HIVE
  ReadRegStr $0 ${HIVE} "${INSTALL_REGISTRY_KEY}" InstallLocation
  ${If} $0 == ""
    ; Mirrors the fallback in electron-builder's uninstallOldVersion.
    ReadRegStr $0 ${HIVE} "${UNINSTALL_REGISTRY_KEY}" UninstallString
    !ifdef UNINSTALL_REGISTRY_KEY_2
      ${If} $0 == ""
        ReadRegStr $0 ${HIVE} "${UNINSTALL_REGISTRY_KEY_2}" UninstallString
      ${EndIf}
    !endif
    Push $0
    Call GetInQuotes
    Pop $0
    ${GetParent} "$0" $0
  ${EndIf}
  ${If} $0 != ""
    Call DBForesterCheckInstallDir
    Call DBForesterCheckInstalledTree
  ${EndIf}
!macroend

; The standard uninstaller removes its installation directory recursively.
; Guard both the old and new locations, including before invoking an old build.
!macro DBForesterInstallGuard PREFIX
  !insertmacro DBForesterTree "${PREFIX}"
  Function ${PREFIX}DBForesterCheckInstalledTree
    StrCpy $dbTreeAction "inspect"
    StrCpy $dbTreeError 0
    Call ${PREFIX}DBForesterWalk
    StrCmp $dbTreeError 0 +2
    Call ${PREFIX}DBForesterUnsafeDir
  FunctionEnd

  Function ${PREFIX}DBForesterUnsafeDir
    MessageBox MB_OK|MB_ICONSTOP "$(DBForesterUnsafeInstallDir)" /SD IDOK
    SetErrorLevel 87
    Quit
  FunctionEnd

  ; Return the result in a register so the UAC child can check the initiating
  ; user's folders as well as the elevated account's folders.
  Function ${PREFIX}DBForesterSeparateFolders
    StrCpy $4 0
    !insertmacro DBForesterFolders done
    System::Call 'shlwapi::PathIsPrefixW(w r0, w r1) i.r3'
    StrCmp $3 0 0 done
    System::Call 'shlwapi::PathIsPrefixW(w r1, w r0) i.r3'
    StrCmp $3 0 0 done
    System::Call 'shlwapi::PathIsPrefixW(w r0, w r2) i.r3'
    StrCmp $3 0 0 done
    System::Call 'shlwapi::PathIsPrefixW(w r2, w r0) i.r3'
    StrCmp $3 0 0 done
    ; A custom desktop home can veto a conflicting install. It can never
    ; become a deletion target.
    ReadEnvStr $5 DBFORESTER_DESKTOP_HOME
    ${If} $5 != ""
      ClearErrors
      GetFullPathName $5 "$5"
      IfErrors done
      System::Call 'shlwapi::PathIsPrefixW(w r0, w r5) i.r3'
      StrCmp $3 0 0 done
      System::Call 'shlwapi::PathIsPrefixW(w r5, w r0) i.r3'
      StrCmp $3 0 0 done
    ${EndIf}
    StrCpy $4 1
    done:
  FunctionEnd

  Function ${PREFIX}DBForesterCheckInstallDir
    ; $0 = install directory. Reject either containment direction.
    System::Store S
    StrCmp $0 "" unsafe
    ClearErrors
    GetFullPathName $3 "$0"
    !ifdef BUILD_UNINSTALLER
      IfErrors unsafe
    !else
      ; The default install folder can be absent before scope selection.
      ; Allow only a missing path, never an access or lookup failure.
      ${If} ${Errors}
        System::Call 'shlwapi::PathIsRelativeW(w r0) i.r3'
        StrCmp $3 0 0 unsafe
        System::Call 'kernel32::GetFileAttributesW(w r0) i.r3 ?e'
        Pop $4
        StrCmp $3 -1 0 unsafe
        StrCmp $4 2 +2
        StrCmp $4 3 0 unsafe
        System::Call 'kernel32::GetFullPathNameW(w r0, i 260, w .r3, p 0) i.r2'
        IntCmp $2 260 unsafe 0 unsafe
        StrCmp $2 0 unsafe
        ClearErrors
      ${EndIf}
    !endif
    StrCpy $0 $3
    StrLen $3 $0
    IntCmp $3 3 unsafe unsafe
    IntCmp $3 260 unsafe 0 unsafe
    Call ${PREFIX}DBForesterSeparateFolders
    StrCmp $4 1 0 unsafe
    ${If} ${UAC_IsInnerInstance}
      StrCpy $4 0
      !insertmacro UAC_AsUser_Call Function ${PREFIX}DBForesterSeparateFolders ${UAC_SYNCREGISTERS}
      StrCmp $4 1 0 unsafe
    ${EndIf}

    StrCpy $dbTreeError 0
    Call ${PREFIX}DBForesterCheckAncestors
    StrCmp $dbTreeError 1 unsafe
    System::Store L
    Return
    unsafe:
      Call ${PREFIX}DBForesterUnsafeDir
  FunctionEnd

  ; An alias through a junction can conceal an overlap. This check is shared
  ; with cleanup, where failure must preserve data and report on the finish page.
  Function ${PREFIX}DBForesterCheckAncestors
    System::Store S
    System::Call 'shlwapi::PathIsRelativeW(w r0) i.r3'
    StrCmp $3 0 0 unsafe
    parent:
      System::Call 'kernel32::GetFileAttributesW(w r0) i.r3 ?e'
      Pop $4
      ${If} $3 == -1
        StrCmp $4 2 next
        StrCmp $4 3 next unsafe
      ${EndIf}
      IntOp $3 $3 & 0x400
      StrCmp $3 0 0 unsafe
    next:
      ${GetParent} "$0" $3
      StrCmp $3 "" done
      StrCmp $0 $3 done
      StrCpy $0 $3
      StrLen $4 $0
      IntCmp $4 3 done done parent
    unsafe:
      StrCpy $dbTreeError 1
    done:
      System::Store L
  FunctionEnd
!macroend

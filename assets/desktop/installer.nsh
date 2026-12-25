!include "nsDialogs.nsh"
!include "${__FILEDIR__}\installer-guard.nsh"

!ifdef BUILD_UNINSTALLER
  !include "${__FILEDIR__}\uninstall-options.nsh"
  !include "${__FILEDIR__}\uninstall-data.nsh"
!endif

!define MUI_FINISHPAGE_RUN_TEXT "$(DBForesterRunAfterFinish)"

!ifndef BUILD_UNINSTALLER
  !include "${__FILEDIR__}\install-scope.nsh"
  !define MUI_FINISHPAGE_TEXT "$dbFinishText"
  Var dbForesterShortcutDialog
  Var dbForesterStartMenuCheckbox
  Var dbForesterDesktopCheckbox
  Var dbForesterStartMenuChoice
  Var dbForesterDesktopChoice
  Var dbForesterUserChoicesLoaded
  Var dbForesterUserStartMenuChoice
  Var dbForesterUserDesktopChoice
  Var dbForesterAllChoicesLoaded
  Var dbForesterAllStartMenuChoice
  Var dbForesterAllDesktopChoice
!endif

!macro customPageAfterChangeDir
  Page custom DBForesterShortcutPage DBForesterShortcutPageLeave
!macroend

!macro customHeader
  LangString DBForesterUnsafeInstallDir 2052 "无法安全操作此安装目录。请检查目录位置，避免与用户资料或更新缓存重叠。"
  LangString DBForesterUnsafeInstallDir 1033 "This installation folder is not safe to use. Check its location and keep it separate from user data and the update cache."
  !ifdef BUILD_UNINSTALLER
    !insertmacro DBForesterInstallGuard "un."
    !insertmacro DBForesterOptions
    !insertmacro DBForesterData
  !else
    !insertmacro DBForesterInstallGuard ""
  !endif

  LangString DBForesterShortcutTitle 2052 "快捷方式"
  LangString DBForesterShortcutTitle 1033 "Shortcuts"
  LangString DBForesterShortcutSubtitle 2052 "选择安装后使用的快捷方式。"
  LangString DBForesterShortcutSubtitle 1033 "Choose shortcuts for DBForester."
  LangString DBForesterStartMenuShortcut 2052 "添加到开始菜单(&S)"
  LangString DBForesterStartMenuShortcut 1033 "Add to the &Start menu"
  LangString DBForesterDesktopShortcut 2052 "创建桌面快捷方式(&D)"
  LangString DBForesterDesktopShortcut 1033 "Create a &desktop shortcut"
  LangString DBForesterRunAfterFinish 2052 "运行 DBForester(&R)"
  LangString DBForesterRunAfterFinish 1033 "&Run DBForester"

  !ifndef BUILD_UNINSTALLER
    !insertmacro DBForesterScope

    Function DBForesterSaveShortcutChoices
      ${If} $installMode == "all"
        StrCpy $dbForesterAllChoicesLoaded "1"
        StrCpy $dbForesterAllStartMenuChoice $dbForesterStartMenuChoice
        StrCpy $dbForesterAllDesktopChoice $dbForesterDesktopChoice
      ${Else}
        StrCpy $dbForesterUserChoicesLoaded "1"
        StrCpy $dbForesterUserStartMenuChoice $dbForesterStartMenuChoice
        StrCpy $dbForesterUserDesktopChoice $dbForesterDesktopChoice
      ${EndIf}
    FunctionEnd

    Function DBForesterLoadShortcutChoices
      ${If} $installMode == "all"
      ${AndIf} $dbForesterAllChoicesLoaded == "1"
        StrCpy $dbForesterStartMenuChoice $dbForesterAllStartMenuChoice
        StrCpy $dbForesterDesktopChoice $dbForesterAllDesktopChoice
        Return
      ${ElseIf} $installMode != "all"
      ${AndIf} $dbForesterUserChoicesLoaded == "1"
        StrCpy $dbForesterStartMenuChoice $dbForesterUserStartMenuChoice
        StrCpy $dbForesterDesktopChoice $dbForesterUserDesktopChoice
        Return
      ${EndIf}

      ; Capture before electron-builder uninstalls the previous version.
      ; Actual shortcut presence also respects links deleted outside the installer.
      !insertmacro setLinkVars
      Push $0
      ReadRegStr $0 SHELL_CONTEXT "${INSTALL_REGISTRY_KEY}" InstallLocation
      StrCpy $dbForesterStartMenuChoice ${BST_CHECKED}
      StrCpy $dbForesterDesktopChoice ${BST_CHECKED}
      ${If} $0 != ""
        StrCpy $dbForesterStartMenuChoice ${BST_UNCHECKED}
        StrCpy $dbForesterDesktopChoice ${BST_UNCHECKED}
        ${If} ${FileExists} "$oldStartMenuLink"
          StrCpy $dbForesterStartMenuChoice ${BST_CHECKED}
        ${EndIf}
        ${If} ${FileExists} "$oldDesktopLink"
          StrCpy $dbForesterDesktopChoice ${BST_CHECKED}
        ${EndIf}
      ${EndIf}
      Pop $0
      ${If} ${isNoDesktopShortcut}
        StrCpy $dbForesterDesktopChoice ${BST_UNCHECKED}
      ${EndIf}
      Call DBForesterSaveShortcutChoices
    FunctionEnd

    Function DBForesterShortcutPage
      StrCpy $0 $INSTDIR
      Call DBForesterCheckInstallDir
      Call DBForesterLoadShortcutChoices
      ${If} ${isUpdated}
        Abort
      ${EndIf}
      !insertmacro MUI_HEADER_TEXT "$(DBForesterShortcutTitle)" "$(DBForesterShortcutSubtitle)"
      nsDialogs::Create 1018
      Pop $dbForesterShortcutDialog
      ${If} $dbForesterShortcutDialog == error
        Abort
      ${EndIf}
      ${NSD_CreateCheckbox} 0u 12u 100% 16u "$(DBForesterStartMenuShortcut)"
      Pop $dbForesterStartMenuCheckbox
      ${NSD_SetState} $dbForesterStartMenuCheckbox $dbForesterStartMenuChoice
      ${NSD_OnClick} $dbForesterStartMenuCheckbox DBForesterShortcutChanged
      ${NSD_CreateCheckbox} 0u 38u 100% 16u "$(DBForesterDesktopShortcut)"
      Pop $dbForesterDesktopCheckbox
      ${NSD_SetState} $dbForesterDesktopCheckbox $dbForesterDesktopChoice
      ${NSD_OnClick} $dbForesterDesktopCheckbox DBForesterShortcutChanged
      ${If} ${isNoDesktopShortcut}
        EnableWindow $dbForesterDesktopCheckbox 0
      ${EndIf}
      nsDialogs::Show
    FunctionEnd

    Function DBForesterShortcutChanged
      Pop $0
      ; Save on toggle as NSIS does not call the leave callback on Back.
      Call DBForesterShortcutPageLeave
    FunctionEnd

    Function DBForesterShortcutPageLeave
      ${NSD_GetState} $dbForesterStartMenuCheckbox $dbForesterStartMenuChoice
      ${NSD_GetState} $dbForesterDesktopCheckbox $dbForesterDesktopChoice
      Call DBForesterSaveShortcutChoices
    FunctionEnd
  !endif
!macroend

!macro customInit
  StrCpy $dbFinishText "$(MUI_TEXT_FINISH_INFO_TEXT)"
  StrCpy $0 $INSTDIR
  Call DBForesterCheckInstallDir
  !insertmacro DBForesterPriorLocation HKCU
  !insertmacro DBForesterPriorLocation HKLM
  ClearErrors
  Call DBForesterResolveMode
  ; Silent installs do not visit the custom page.
  Call DBForesterLoadShortcutChoices
!macroend

!macro customInstall
  Call DBForesterVerifyMachine
  Call DBForesterLoadShortcutChoices
  ; Keep the finish page independent from either optional shortcut.
  StrCpy $launchLink "$appExe"
  ${If} $dbForesterStartMenuChoice == ${BST_CHECKED}
    !insertmacro createMenuDirectory
    ClearErrors
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
    IfErrors 0 +2
      StrCpy $dbShortcutFailed 1
    WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
  ${Else}
    WinShell::UninstShortcut "$newStartMenuLink"
    Delete "$newStartMenuLink"
  ${EndIf}
  ${If} $oldStartMenuLink != $newStartMenuLink
    WinShell::UninstShortcut "$oldStartMenuLink"
    Delete "$oldStartMenuLink"
    !insertmacro cleanupOldMenuDirectory
  ${EndIf}

  ; Preserve the upstream flag's meaning: skip desktop link changes altogether.
  ${IfNot} ${isNoDesktopShortcut}
    ${If} $dbForesterDesktopChoice == ${BST_CHECKED}
      ClearErrors
      CreateShortCut "$newDesktopLink" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
      IfErrors 0 +2
        StrCpy $dbShortcutFailed 1
      WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
    ${Else}
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
    ${EndIf}
    ${If} $oldDesktopLink != $newDesktopLink
      WinShell::UninstShortcut "$oldDesktopLink"
      Delete "$oldDesktopLink"
    ${EndIf}
  ${EndIf}
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  Call DBForesterFinishMigration
!macroend

!macro customUnInstall
  StrCpy $0 $INSTDIR
  Call un.DBForesterCheckInstallDir
  Call un.DBForesterCheckInstalledTree
  ${IfNot} ${isKeepShortcuts}
    WinShell::UninstShortcut "$oldStartMenuLink"
    Delete "$oldStartMenuLink"
    ${If} $oldMenuDirectory != ""
      RMDir "$SMPROGRAMS\$oldMenuDirectory"
    ${EndIf}
    WinShell::UninstShortcut "$oldDesktopLink"
    Delete "$oldDesktopLink"
  ${EndIf}
!macroend

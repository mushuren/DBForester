; Test-only inputs. The generated installer never writes HKLM or requests
; elevation. Machine registration is a disposable, uniquely named HKCU key.
!if "${APP_ID}" != "${FIXTURE_ID}"
  !error "Unexpected test application ID"
!endif
!if "${PRODUCT_FILENAME}" != "${FIXTURE_PRODUCT}"
  !error "Unexpected test application name"
!endif
!if "${PRODUCT_FILENAME}" == "DBForester"
  !error "Production identities are not allowed"
!endif
!define FIXTURE_KEY "Software\DBForesterScopeTest-${APP_GUID}"
Var testAction

Var testFault
!define DBF_HIVE HKCU
!define DBF_INSTALL "${FIXTURE_KEY}-migration\Install"
!define DBF_UNINSTALL "${FIXTURE_KEY}-migration\Uninstall"
!define TEST_TARGET "${FIXTURE_DIR}\全机 安装"
!define TEST_REPORT "${FIXTURE_DIR}\migration.ini"

!macro DBForesterPause POINT
  ${If} $testFault == "${POINT}"
    WriteINIStr "${TEST_REPORT}" test paused "${POINT}"
    Sleep 180000
    SetErrorLevel 99
    Quit
  ${EndIf}
!macroend

!macro DBForesterTestExtract
  ${If} $testAction == "migrate"
    StrCmp $dbStage "" 0 +3
      SetErrorLevel 88
      Quit
    ${If} $testFault == "extract"
      Delete "$dbStage\resources\app.asar"
    ${EndIf}
  ${EndIf}
!macroend

!macro DBForesterTestWrite
  ${If} $dbWalk == "publish"
  ${AndIf} $3 == "$dbTargetRoot\resources\app.asar"
    StrCmp $testFault "write" failed
    !insertmacro DBForesterPause "during-write"
  ${EndIf}
!macroend

; Exercise the real archive and the template's registration macro redirected
; to HKCU. Never continue into the stock machine registry or shortcut code.
!macro DBForesterPublishFixture
  ${If} $testAction == "migrate"
    SetShellVarContext current
    StrCpy $newDesktopLink "${FIXTURE_DIR}\desktop.lnk"
    StrCpy $oldDesktopLink $newDesktopLink
    StrCpy $newStartMenuLink "${FIXTURE_DIR}\start.lnk"
    StrCpy $oldStartMenuLink $newStartMenuLink
    StrCpy $dbForesterAllDesktopChoice 1
    StrCpy $dbForesterAllStartMenuChoice 1
    WriteRegStr HKCU "${DBF_INSTALL}" InstallLocation "$INSTDIR"
    !insertmacro DBForesterPause "partial-registration"
    ${If} $testFault != "register"
      !insertmacro DBForesterFixtureRegistration
    ${EndIf}
    ${If} $testFault == "registry-path"
      WriteRegStr HKCU "${DBF_INSTALL}" InstallLocation "${FIXTURE_DIR}\other"
    ${ElseIf} $testFault == "registry-mode"
      WriteRegStr HKCU "${DBF_UNINSTALL}" UninstallString '"$INSTDIR\${UNINSTALL_FILENAME}" /currentuser'
    ${ElseIf} $testFault == "asar"
      FileOpen $0 "$INSTDIR\resources\app.asar" a
      FileWrite $0 "broken"
      FileClose $0
    ${ElseIf} $testFault == "native"
      Delete "$INSTDIR\${TEST_NATIVE}"
    ${ElseIf} $testFault == "uninstaller"
      Delete "$INSTDIR\${UNINSTALL_FILENAME}"
    ${ElseIf} $testFault == "wrong-uninstaller"
      CopyFiles /SILENT "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "$INSTDIR\${UNINSTALL_FILENAME}"
    ${EndIf}
    !insertmacro customInstall
    WriteINIStr "${TEST_REPORT}" test verified "$dbVerified"
    WriteINIStr "${TEST_REPORT}" test phase "$dbPhase"
    StrCpy $0 0
    StrCmp $dbFinishText "$(DBForesterCleanupPending)" 0 +2
      StrCpy $0 1
    WriteINIStr "${TEST_REPORT}" test warning "$0"
    ReadRegStr $0 HKCU "${DBF_JOURNAL}" State
    WriteINIStr "${TEST_REPORT}" test state "$0"
    Quit
  ${EndIf}
!macroend

!macro DBForesterMachineFixture
  ReadINIStr $5 "${FIXTURE_DIR}\scenario.ini" test machine
  ${If} $5 == "yes"
    WriteRegStr HKCU "${FIXTURE_KEY}" InstallLocation "${FIXTURE_MACHINE}"
    WriteRegStr HKCU "${FIXTURE_KEY}" UninstallString '"${FIXTURE_MACHINE}\${UNINSTALL_FILENAME}" /allusers'
  ${EndIf}
  ReadRegStr $0 HKCU "${FIXTURE_KEY}" InstallLocation
  ReadRegStr $1 HKCU "${FIXTURE_KEY}" UninstallString
  DeleteRegKey HKCU "${FIXTURE_KEY}"
  ${If} $testAction == "migrate"
  ${OrIf} $testAction == "pending-update"
    ReadRegStr $0 HKCU "${DBF_INSTALL}" InstallLocation
    ReadRegStr $1 HKCU "${DBF_UNINSTALL}" UninstallString
  ${EndIf}
  StrCpy $2 "/allusers"
  Call DBForesterValidateInstall
!macroend

!macro DBForesterFixture
  Function DBForesterSelectUser
    ${If} $testAction == "launch-error"
    ${OrIf} $testAction == "choose"
      ${NSD_CreateTimer} DBForesterClickNext 120
    ${EndIf}
  FunctionEnd

  Function DBForesterClickNext
    ${NSD_KillTimer} DBForesterClickNext
    SendMessage $MultiUser.InstallModePage.CurrentUser ${BM_CLICK} 0 0
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 1, p 0)'
  FunctionEnd

  Function DBForesterTestLaunchFailed
    ; Retry Next through this wizard. Only the scope page can reach the
    ; same launch path a second time.
    StrCpy $testAction "retry"
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 1, p 0)'
  FunctionEnd

  Function DBForesterCheckPage
    System::Call 'user32::IsWindowVisible(p $MultiUser.InstallModePage.CurrentUser) i.r0'
    SetErrorLevel 89
    StrCmp $0 0 +2
    SetErrorLevel 2
    Quit
  FunctionEnd

  Function DBForesterFixtureInit
    ReadRegStr $0 HKLM "${INSTALL_REGISTRY_KEY}" InstallLocation
    StrCmp $0 "" 0 refuse
    ReadINIStr $testAction "${FIXTURE_DIR}\scenario.ini" test action
    StrCmp $testAction "" refuse
    Call DBForesterResolveMode
    ReadINIStr $testFault "${FIXTURE_DIR}\scenario.ini" test fault
    ReadINIStr $0 "${FIXTURE_DIR}\scenario.ini" test fresh
    ${If} $0 == 1
      DeleteRegKey HKCU "${FIXTURE_KEY}-migration"
    ${EndIf}
    StrCmp $testAction "pending-update" plan
    ${If} $testAction == "clear"
      DeleteRegKey HKCU "${FIXTURE_KEY}-migration"
      SetErrorLevel 0
      Quit
    ${EndIf}
    ${If} $testAction == "migrate"
      IfSilent 0 refuse
      StrCmp $installMode "CurrentUser" 0 refuse
      StrCmp $INSTDIR "${FIXTURE_USER}" 0 refuse
      StrCpy $installMode "all"
      StrCpy $hasPerMachineInstallation 0
      SetShellVarContext current
      StrCpy $INSTDIR "${TEST_TARGET}"
      ${If} $testFault == "other-target"
        StrCpy $INSTDIR "${FIXTURE_DIR}\other-target"
      ${ElseIf} $testFault == "tamper"
        WriteRegStr HKCU "${DBF_JOURNAL}" Files "damaged"
      ${EndIf}
      Return
    ${EndIf}
    ; Exercise the callbacks after scope selection without pretending that
    ; machine privileges were granted or running the real machine section.
    StrCmp $testAction "plan-update" plan
    StrCmp $testAction "blocked" 0 +4
    StrCpy $installMode "all"
    StrCpy $INSTDIR "${FIXTURE_DIR}\blocked\sub"
    Goto plan
    StrCmp $testAction "machine" 0 normal
    StrCpy $installMode "all"
    StrCpy $INSTDIR "${FIXTURE_MACHINE}"
    plan:
      Call DBForesterPlanOverwrite
      FileOpen $1 "${FIXTURE_DIR}\decision" w
      FileWriteUTF16LE $1 "$installMode$\n$INSTDIR$\n$dbPreviousRoot$\n$dbMigrateRoot"
      FileClose $1
      StrCmp $testAction "machine" 0 recorded
      ; Execute the template's real second registry pass. With a historic
      ; pair this must leave HKCU untouched. Only a new all-users install
      ; should reach the migration through customUnInstallCheckCurrentUser.
      Push "HKEY_CURRENT_USER"
      Call uninstallOldVersion
      Push "HKEY_CURRENT_USER"
      Call handleUninstallResult
      recorded:
        SetErrorLevel 0
        Quit
    normal:
      StrCmp $installMode "CurrentUser" 0 refuse
      StrCmp $INSTDIR "${FIXTURE_USER}" done
      StrCmp $testAction "choose" done
      StrCmp $testAction "launch-error" done
      StrCmp $testAction "reuse" done
    refuse:
      SetErrorLevel 88
      Quit
    done:
  FunctionEnd
!macroend

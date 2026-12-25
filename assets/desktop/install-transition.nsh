Var dbTargetSafe
Var dbPreviousRoot
Var dbMigrateRoot

!macro customUnInstallCheck
  !include "${DBFORESTER_INSTALL_ASSETS}\install-scope-registry.nsh"
  ; electron-builder normally continues after a failed ExecWait.
  IfErrors failed
  StrCmp $R0 0 0 failed
  StrCmp $dbPreviousRoot "" checked
  IfFileExists "$dbPreviousRoot\${APP_EXECUTABLE_FILENAME}" failed checked
  failed:
    MessageBox MB_ICONSTOP|MB_OK "$(uninstallFailed) $R0" /SD IDOK
    SetErrorLevel 2
    Quit
  checked:
!macroend

!macro customUnInstallCheckCurrentUser
  Call DBForesterPrepareMachine
!macroend

!macro DBForesterReadAccount PROCESS BUFFER
  System::Call 'advapi32::OpenProcessToken(p ${PROCESS}, i 8, *p .r5) i.r6'
  StrCmp $6 0 release
  System::Call 'advapi32::GetTokenInformation(p r5, i 1, p ${BUFFER}, i 96, *i .r7) i.r6'
  System::Call 'kernel32::CloseHandle(p r5)'
  StrCmp $6 0 release
!macroend

!macro DBForesterTransition
  ; If setup was independently started as administrator there may be no
  ; unelevated outer instance. Verify the desktop owner before retiring HKCU.
  Function DBForesterCheckAccount
    StrCpy $8 0
    System::Call 'user32::GetShellWindow() p.r0'
    StrCmp $0 0 done
    System::Call 'user32::GetWindowThreadProcessId(p r0, *i .r1) i.r2'
    StrCmp $2 0 done
    System::Call 'kernel32::OpenProcess(i 0x1000, i 0, i r1) p.r0'
    StrCmp $0 0 done
    System::Alloc 96
    Pop $1
    System::Alloc 96
    Pop $2
    StrCmp $1 0 release
    StrCmp $2 0 release
    !insertmacro DBForesterReadAccount r0 r1
    !insertmacro DBForesterReadAccount -1 r2
    System::Call '*$1(p.r5)'
    System::Call '*$2(p.r6)'
    System::Call 'advapi32::EqualSid(p r5, p r6) i.r8'
    release:
      System::Free $1
      System::Free $2
      System::Call 'kernel32::CloseHandle(p r0)'
    done:
  FunctionEnd

  ; $0 is always an installation, never a path to user data to be removed.
  ; Check against the local token and against the original user's known folders.
  Function DBForesterCheckLocation
    StrCpy $9 0
    System::Call 'shell32::SHGetFolderPathW(p 0, i 0x1a, p 0, i 0, w .r1) i.r2'
    StrCmp $2 0 0 done
    StrCmp $1 "" done
    StrCpy $1 "$1\${PRODUCT_FILENAME}"
    System::Call 'shlwapi::PathIsPrefixW(w r0, w r1) i.r2'
    StrCmp $2 0 0 done
    System::Call 'shlwapi::PathIsPrefixW(w r1, w r0) i.r2'
    StrCmp $2 0 0 done
    System::Call 'shell32::SHGetFolderPathW(p 0, i 0x1c, p 0, i 0, w .r1) i.r2'
    StrCmp $2 0 0 done
    StrCmp $1 "" done
    StrCpy $1 "$1\${APP_PACKAGE_NAME}-updater"
    System::Call 'shlwapi::PathIsPrefixW(w r0, w r1) i.r2'
    StrCmp $2 0 0 done
    System::Call 'shlwapi::PathIsPrefixW(w r1, w r0) i.r2'
    StrCmp $2 0 0 done
    ; A non-default home may veto a target, never authorize an uninstall.
    ReadEnvStr $1 DBFORESTER_DESKTOP_HOME
    ${If} $1 != ""
      ClearErrors
      GetFullPathName $1 "$1"
      IfErrors done
      System::Call 'shlwapi::PathIsPrefixW(w r0, w r1) i.r2'
      StrCmp $2 0 0 done
      System::Call 'shlwapi::PathIsPrefixW(w r1, w r0) i.r2'
      StrCmp $2 0 0 done
    ${EndIf}
    StrCpy $9 1
    done:
  FunctionEnd

  ; The stock updater recursively moves an earlier installation. Check all
  ; directories it could follow, not just the three product files. Never
  ; follow an entry to another location or accept an incomplete enumeration.
  Function DBForesterCheckContents
    System::Store S
    StrCpy $1 0
    StrCpy $3 -1
    StrLen $1 $0
    IntCmp $1 257 invalid 0 invalid
    System::Alloc 592 ; WIN32_FIND_DATAW
    Pop $1
    StrCmp $1 0 invalid
    StrCpy $2 "$0\*"
    System::Call 'kernel32::FindFirstFileW(w r2, p r1) p.r3 ?e'
    Pop $4
    ${If} $3 == -1
      StrCmp $4 2 done invalid
    ${EndIf}
    entry:
      IntOp $4 $1 + 44
      System::Call '*$4(&w260.r5)'
      StrCmp $5 "." next
      StrCmp $5 ".." next
      StrCpy $4 $5 1 -1
      StrCmp $4 "." invalid
      StrCmp $4 " " invalid
      System::Call '*$1(i.r6)'
      IntOp $6 $6 & 0x410
      StrCmp $6 0 next
      StrCmp $6 16 0 invalid
      Push $0
      StrCpy $0 "$0\$5"
      Call DBForesterCheckContents
      Pop $0
      StrCmp $dbTargetSafe 1 0 invalid
    next:
      System::Call 'kernel32::FindNextFileW(p r3, p r1) i.r4 ?e'
      Pop $5
      StrCmp $4 0 0 entry
      System::Call 'kernel32::FindClose(p r3)'
      StrCpy $3 -1
      StrCmp $5 18 done ; ERROR_NO_MORE_FILES
    invalid:
      StrCpy $dbTargetSafe 0
      StrCmp $3 -1 done
      System::Call 'kernel32::FindClose(p r3)'
    done:
      StrCmp $1 0 +2
      System::Free $1
      System::Store L
  FunctionEnd

  ; $0 is the directory being written or removed, $1 is the other copy.
  Function DBForesterCheckTarget
    Call DBForesterValidateTarget
    StrCmp $dbTargetSafe 1 +2
    Call DBForesterInvalidTarget
  FunctionEnd

  ; Once the new copy is verified, a changed source blocks cleanup only.
  Function DBForesterValidateTarget
    System::Store S
    StrCpy $dbTargetSafe 1
    StrCmp $0 "" invalid
    System::Call 'shlwapi::PathIsRelativeW(w r0) i.r2'
    StrCmp $2 0 0 invalid
    ; GetFullPathName (NSIS) can return an empty string for a directory
    ; which does not exist yet. Normalize without creating it first.
    System::Call 'kernel32::GetFullPathNameW(w r0, i 260, w .r3, p 0) i.r2'
    IntCmp $2 260 invalid 0 invalid
    StrCmp $2 0 invalid
    StrCmp $3 $0 0 invalid
    StrLen $2 $0
    IntCmp $2 3 invalid invalid
    IntCmp $2 260 invalid 0 invalid
    ${If} $1 != ""
      System::Call 'shlwapi::PathIsPrefixW(w r0, w r1) i.r2'
      StrCmp $2 0 0 invalid
      System::Call 'shlwapi::PathIsPrefixW(w r1, w r0) i.r2'
      StrCmp $2 0 0 invalid
    ${EndIf}
    Call DBForesterCheckLocation
    StrCmp $9 1 0 invalid
    ${If} ${UAC_IsInnerInstance}
      StrCpy $9 0
      !insertmacro UAC_AsUser_Call Function DBForesterCheckLocation ${UAC_SYNCREGISTERS}
      StrCmp $9 1 0 invalid
    ${EndIf}
    StrCpy $4 $0
    StrCpy $5 0
    ancestors:
      StrCpy $3 $0 1 -1
      StrCmp $3 " " invalid
      StrCmp $3 "." invalid
      System::Call 'kernel32::GetFileAttributesW(w r0) i.r2 ?e'
      Pop $3
      ${If} $2 == -1
        StrCmp $3 2 next
        StrCmp $3 3 next invalid
      ${EndIf}
      IntOp $2 $2 & 0x410
      StrCmp $2 16 0 invalid
      ; Do not let a short-name alias bypass the protected folder checks.
      System::Call 'kernel32::GetLongPathNameW(w r0, w .r3, i 260) i.r2'
      IntCmp $2 260 invalid 0 invalid
      StrCmp $2 0 invalid
      StrCmp $3 $0 0 invalid
      StrCmp $4 $0 0 next
      StrCpy $5 1
    next:
      ${GetParent} "$0" $0
      StrLen $2 $0
      IntCmp $2 3 done done ancestors
    done:
      ${If} $5 == 1
        StrCpy $0 $4
        Call DBForesterCheckContents
      ${EndIf}
      System::Store L
      Return
    invalid:
      StrCpy $dbTargetSafe 0
      System::Store L
  FunctionEnd

  ; Runs after directory selection, including silent installs, before the
  ; first old uninstaller can run or any application files can be written.
  Function DBForesterPlanOverwrite
    System::Store S
    Call DBForesterProbe
    StrCpy $dbMigrateRoot ""
    ${If} $installMode == "all"
      StrCpy $dbPreviousRoot $dbMachineRoot
      Call DBForesterPlanMigration
      StrCpy $1 $dbUserRoot
    ${Else}
      StrCpy $dbPreviousRoot $dbUserRoot
      StrCpy $1 $dbMachineRoot
      ; Recheck for a new machine copy appearing during the wizard.
      ${If} $dbUserRoot == ""
      ${AndIf} $dbMachineRoot != ""
        Call DBForesterModeChosen
      ${EndIf}
    ${EndIf}
    StrCpy $0 $INSTDIR
    Call DBForesterCheckTarget
    ${If} ${isUpdated}
      ; A changed registration or a late /D override cannot redirect an update.
      ClearErrors
      GetFullPathName $0 "$INSTDIR"
      ${If} ${Errors}
      ${OrIf} $dbPreviousRoot == ""
      ${OrIf} $dbPreviousRoot != $0
        Call DBForesterInvalidTarget
      ${EndIf}
    ${EndIf}
    ${If} $dbPreviousRoot != ""
    ${AndIf} $dbPreviousRoot != $INSTDIR
      StrCpy $0 $dbPreviousRoot
      Call DBForesterCheckTarget
    ${EndIf}
    ${If} $dbMigrateRoot != ""
      StrCpy $0 $dbMigrateRoot
      StrCpy $1 $INSTDIR
      Call DBForesterCheckTarget
    ${EndIf}
    System::Store L
    ClearErrors
  FunctionEnd

!macroend

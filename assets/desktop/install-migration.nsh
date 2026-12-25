; Only the elevated installer writes the journal. These values are evidence,
; never command lines or paths to execute. Reconstruct them on every attempt.
Var dbTargetRoot
Var dbTargetId
Var dbFileId
Var dbInitiator
Var dbPersonalVersion
Var dbPersonalId
Var dbMainHash
Var dbRemoveHash
Var dbSetupHash
Var dbMigrationId
Var dbPhase
Var dbRetry
Var dbPending
Var dbSnapshot
Var dbStage
Var dbShortcutFailed
Var dbVerified
Var dbFinishText

!macro DBForesterEvidence NAME VALUE
  ${If} $dbRetry == 0
    ClearErrors
    WriteRegStr ${DBF_HIVE} "${DBF_JOURNAL}" "${NAME}" "${VALUE}"
    IfErrors invalid
  ${EndIf}
  ClearErrors
  ReadRegStr $0 ${DBF_HIVE} "${DBF_JOURNAL}" "${NAME}"
  IfErrors invalid
  StrCmpS $0 "${VALUE}" 0 invalid
  ${StdUtils.HashText} $1 "SHA2-512" "$1|${NAME}|$0"
  StrLen $2 $1
  StrCmp $2 128 0 invalid
!macroend

!macro DBForesterMatchPhase NAME
  ${StdUtils.HashText} $1 "SHA2-512" "$9|${NAME}"
  StrCmpS $0 "${NAME}:$1" 0 +4
    StrCpy $dbPhase "${NAME}"
    StrCpy $8 1
    Return
!macroend

!macro DBForesterClearEvidence
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Application
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Migration
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" User
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Source
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Version
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Files
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Executable
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Uninstaller
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Target
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Directory
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Package
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" Release
  DeleteRegValue ${DBF_HIVE} "${DBF_JOURNAL}" State
!macroend

!macro DBForesterMigration
  ; Use the volume, file index and creation time. A same-version reinstall
  ; can have identical hashes but is not the installation we may retire.
  Function DBForesterIdentify
    System::Store S
    StrCpy $dbFileId ""
    System::Call 'kernel32::CreateFileW(w r0, i 0x80, i 7, p 0, i 3, i 0x02200000, p 0) p.r1'
    StrCmp $1 -1 done
    System::Alloc 52
    Pop $2
    StrCmp $2 0 close
    System::Call 'kernel32::GetFileInformationByHandle(p r1, p r2) i.r3'
    StrCmp $3 0 release
    System::Call '*$2(i.r3, i.r4, i.r5, i, i, i, i, i.r6, i, i, i.r7, i.r8, i.r9)'
    IntOp $3 $3 & 0x400
    StrCmp $3 0 0 release
    StrCmp $8 0 0 valid
    StrCmp $9 0 release
    valid:
      StrCpy $dbFileId "$6:$8:$9:$4:$5"
    release:
      System::Free $2
    close:
      System::Call 'kernel32::CloseHandle(p r1)'
    done:
      System::Store L
  FunctionEnd

  ; Execute in the original user process. Only $0..$9 cross the UAC bridge.
  ; Result: SID, version, file IDs, two hashes, canonical root and success.
  Function DBForesterSource
    ${If} ${UAC_IsAdmin}
      Call DBForesterCheckAccount
      StrCmp $8 1 0 invalid
    ${EndIf}
    Call DBForesterPersonal
    StrCmp $7 "" invalid
    ReadRegStr $1 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayVersion
    StrCmp $1 "" invalid
    ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" DisplayName
    StrCmp $0 "${PRODUCT_NAME} $1" 0 invalid
    ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" QuietUninstallString
    StrCmp $0 '"$7\${UNINSTALL_FILENAME}" /currentuser /S' 0 invalid
    StrCpy $0 $7
    Call DBForesterIdentify
    StrCmp $dbFileId "" invalid
    StrCpy $2 $dbFileId
    StrCpy $0 "$7\${APP_EXECUTABLE_FILENAME}"
    Call DBForesterIdentify
    StrCmp $dbFileId "" invalid
    StrCpy $2 "$2|$dbFileId"
    Call DBForesterProduct
    StrCmp $dbProductVersion "" invalid
    StrCpy $1 "$1|$dbProductVersion|$dbFileVersion"
    ${StdUtils.HashFile} $3 "SHA2-512" "$0"
    StrCpy $0 "$7\${UNINSTALL_FILENAME}"
    Call DBForesterIdentify
    StrCmp $dbFileId "" invalid
    StrCpy $2 "$2|$dbFileId"
    ${StdUtils.HashFile} $4 "SHA2-512" "$0"
    StrLen $5 $3
    StrCmp $5 128 0 invalid
    StrLen $5 $4
    StrCmp $5 128 0 invalid
    System::Alloc 96
    Pop $0
    StrCmp $0 0 invalid
    Push $7
    StrCpy $8 0
    !insertmacro DBForesterReadAccount -1 r0
    System::Call '*$0(p.r5)'
    System::Call 'advapi32::ConvertSidToStringSidW(p r5, *p .r6) i.r8'
    StrCmp $8 0 release
    System::Call 'kernel32::lstrcpynW(w .r5, p r6, i 184)'
    System::Call 'kernel32::LocalFree(p r6)'
    release:
      Pop $7
      System::Free $0
      StrCmp $8 1 0 invalid
      StrCmp $5 "" invalid
      StrCpy $0 $5
      ${StdUtils.HashText} $6 "SHA2-512" "$0|$1|$2|$3|$4|$7"
      StrLen $8 $6
      StrCmp $8 128 0 invalid
      StrCpy $8 1
      Return
    invalid:
      StrCpy $8 0
  FunctionEnd

  Function DBForesterReadSource
    StrCpy $8 0
    ${If} ${UAC_IsInnerInstance}
      !insertmacro UAC_AsUser_Call Function DBForesterSource ${UAC_SYNCREGISTERS}
    ${Else}
      Call DBForesterSource
    ${EndIf}
  FunctionEnd

  Function DBForesterJournal
    StrCpy $1 ""
    !insertmacro DBForesterEvidence "Application" "${APP_ID}"
    !insertmacro DBForesterEvidence "Migration" "$dbMigrationId"
    !insertmacro DBForesterEvidence "User" "$dbInitiator"
    !insertmacro DBForesterEvidence "Source" "$dbMigrateRoot"
    !insertmacro DBForesterEvidence "Version" "$dbPersonalVersion"
    !insertmacro DBForesterEvidence "Files" "$dbPersonalId"
    !insertmacro DBForesterEvidence "Executable" "$dbMainHash"
    !insertmacro DBForesterEvidence "Uninstaller" "$dbRemoveHash"
    !insertmacro DBForesterEvidence "Target" "$dbTargetRoot"
    !insertmacro DBForesterEvidence "Directory" "$dbTargetId"
    !insertmacro DBForesterEvidence "Package" "$dbSetupHash"
    !insertmacro DBForesterEvidence "Release" "${VERSION}"
    StrCpy $dbRetry 1
    StrCpy $9 $1
    Return
    invalid:
      StrCpy $9 ""
  FunctionEnd

  ; Phase and checksum are one registry value so a torn write cannot advance
  ; a partially written snapshot. Only accept known, unfinished phases.
  Function DBForesterReadPhase
    Call DBForesterJournal
    StrCpy $8 0
    StrCmp $9 "" done
    ReadRegStr $0 ${DBF_HIVE} "${DBF_JOURNAL}" State
    !insertmacro DBForesterMatchPhase preparing
    !insertmacro DBForesterMatchPhase verifying
    !insertmacro DBForesterMatchPhase cleanup
    done:
  FunctionEnd

  Function DBForesterSavePhase
    Call DBForesterJournal
    StrCpy $8 0
    StrCmp $9 "" done
    ${StdUtils.HashText} $1 "SHA2-512" "$9|$dbPhase"
    StrLen $0 $1
    StrCmp $0 128 0 done
    ClearErrors
    WriteRegStr ${DBF_HIVE} "${DBF_JOURNAL}" State "$dbPhase:$1"
    IfErrors done
    ReadRegStr $0 ${DBF_HIVE} "${DBF_JOURNAL}" State
    StrCmpS $0 "$dbPhase:$1" 0 done
    StrCpy $8 1
    done:
  FunctionEnd

  ; Capture the decision BEFORE the template tries either uninstall command.
  ; A residual machine registration, even an incomplete one, isn't consent.
  Function DBForesterPlanMigration
    StrCpy $dbPending 0
    StrCpy $dbRetry 0
    StrCpy $dbVerified 0
    StrCpy $dbStage ""
    StrCpy $dbTargetRoot $INSTDIR
    ClearErrors
    EnumRegValue $0 ${DBF_HIVE} "${DBF_JOURNAL}" 0
    IfErrors +2
      StrCpy $dbPending 1
    ${If} ${isUpdated}
      ; A normal update may replace a verified machine copy. It must never
      ; send a still unverified migration directory to uninstallOldVersion.
      ${If} $dbPending == 1
        ReadRegStr $0 ${DBF_HIVE} "${DBF_JOURNAL}" State
        StrLen $1 $0
        StrCmp $1 136 0 unsafe
        StrCpy $0 $0 8
        StrCmp $0 "cleanup:" 0 unsafe
        ReadRegStr $0 ${DBF_HIVE} "${DBF_JOURNAL}" Target
        StrCmp $0 $dbPreviousRoot 0 unsafe
        Call DBForesterIdentify
        StrCmp $dbFileId "" unsafe
        ReadRegStr $0 ${DBF_HIVE} "${DBF_JOURNAL}" Directory
        StrCmp $0 $dbFileId 0 unsafe
      ${EndIf}
      Return
      unsafe:
        Call DBForesterInvalidTarget
    ${EndIf}
    ${If} $dbPending == 1
      ; Never hand a possibly incomplete target to a recursive uninstaller.
      StrCpy $dbPreviousRoot ""
    ${EndIf}
    StrCmp $dbUserRoot "" done
    ${If} ${Silent}
    ${AndIfNot} ${isForAllUsers}
      Return
    ${EndIf}
    StrCmp $dbPending 1 candidate
    StrCmp $dbMachineRegistered 0 0 done
    StrCmp $dbMachineRoot "" 0 done
    ClearErrors
    EnumRegValue $0 ${DBF_HIVE} "${DBF_INSTALL}" 0
    IfErrors 0 done
    ClearErrors
    EnumRegValue $0 ${DBF_HIVE} "${DBF_UNINSTALL}" 0
    IfErrors 0 done
    IfFileExists "$INSTDIR\${APP_EXECUTABLE_FILENAME}" orphan
    IfFileExists "$INSTDIR\${UNINSTALL_FILENAME}" orphan
    IfFileExists "$INSTDIR\resources\app.asar" orphan candidate
    orphan:
      ; A missing journal plus existing product files is not a new migration.
      ; Use the non-overwriting repair path without retiring the user copy.
      StrCpy $dbPending 1
      Return
    candidate:
      StrCpy $dbMigrateRoot $dbUserRoot
    done:
  FunctionEnd

  Function DBForesterPrepareMachine
    SetErrorLevel 2
    StrCmp $installMode "all" 0 failed
    StrCmp $INSTDIR $dbTargetRoot 0 failed
    StrCmp $dbMigrateRoot "" noSource
    Call DBForesterReadSource
    StrCmp $8 1 0 failed
    StrCmp $7 $dbMigrateRoot 0 failed
    StrCpy $dbInitiator $0
    StrCpy $dbPersonalVersion $1
    StrCpy $dbPersonalId $2
    StrCpy $dbMainHash $3
    StrCpy $dbRemoveHash $4
    StrCpy $dbSnapshot $6
    ${StdUtils.HashFile} $dbSetupHash "SHA2-512" "$EXEPATH"
    StrLen $0 $dbSetupHash
    StrCmp $0 128 0 failed
    ClearErrors
    CreateDirectory "$INSTDIR"
    IfErrors failed
    GetTempFileName $0 "$INSTDIR"
    IfErrors failed
    Delete "$0"
    IfErrors failed
    StrCpy $0 $INSTDIR
    Call DBForesterIdentify
    StrCmp $dbFileId "" failed
    StrCpy $dbTargetId $dbFileId
    ${If} $dbPending == 1
      StrCpy $dbRetry 1
      ReadRegStr $dbMigrationId ${DBF_HIVE} "${DBF_JOURNAL}" Migration
      StrLen $0 $dbMigrationId
      StrCmp $0 38 0 unrelated
      Call DBForesterReadPhase
      StrCmp $8 1 0 unrelated
    ${Else}
      System::Call 'ole32::CoCreateGuid(g .r0) i.r1'
      StrCmp $1 0 0 failed
      StrCpy $dbMigrationId $0
      StrLen $0 $dbMigrationId
      StrCmp $0 38 0 failed
      StrCpy $dbPhase "preparing"
      Call DBForesterSavePhase
      StrCmp $8 1 0 failed
    ${EndIf}
    Goto stage
    unrelated:
      ; An unmatched retry can only repair identical or missing files.
      ; Neither consume the record nor retire either existing installation.
      StrCpy $dbMigrateRoot ""
      Goto stage
    noSource:
      StrCmp $dbPending 1 0 done
      ${If} ${isUpdated}
        Goto done
      ${EndIf}
      StrCpy $0 $INSTDIR
      Call DBForesterIdentify
      StrCpy $dbTargetId $dbFileId
    stage:
      InitPluginsDir
      StrCpy $dbStage "$PLUGINSDIR\migration"
      ClearErrors
      CreateDirectory "$dbStage"
      IfErrors failed
      StrCpy $INSTDIR $dbStage
    done:
      ClearErrors
      Return
    failed:
      Call DBForesterInstallFailed
  FunctionEnd

  ; A second read inside the initiating process closes the gap between the
  ; original identity check and copying the per-user uninstaller.
  Function DBForesterRemovePersonal
    Push $9
    Push $4
    Call DBForesterSource
    Pop $0
    Pop $9
    StrCmp $8 1 0 failed
    StrCmp $6 $9 0 failed
    StrCmp $4 $0 0 failed
    InitPluginsDir
    ClearErrors
    CopyFiles /SILENT "$7\${UNINSTALL_FILENAME}" "$PLUGINSDIR\previous-user.exe"
    IfErrors failed
    ${StdUtils.HashFile} $0 "SHA2-512" "$PLUGINSDIR\previous-user.exe"
    StrCmp $0 $4 0 failed
    ClearErrors
    ExecWait '"$PLUGINSDIR\previous-user.exe" /S /currentuser /KEEP_APP_DATA --updated _?=$7' $0
    IfErrors failed
    StrCmp $0 0 0 failed
    IfFileExists "$7\${APP_EXECUTABLE_FILENAME}" failed
    ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
    StrCmp $0 "" 0 failed
    ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" UninstallString
    StrCmp $0 "" 0 failed
    StrCpy $8 1
    Return
    failed:
      StrCpy $8 0
  FunctionEnd

  Function DBForesterFinishMigration
    StrCmp $installMode "all" 0 done
    StrCmp $dbVerified 1 0 failed
    StrCmp $dbMigrateRoot "" success
    ${If} ${isUpdated}
      Goto failed
    ${EndIf}
    Call DBForesterReadPhase
    StrCmp $8 1 0 warn
    StrCmp $dbPhase "verifying" 0 warn
    StrCpy $dbPhase "cleanup"
    Call DBForesterSavePhase
    StrCmp $8 1 0 warn
    StrCmp $dbShortcutFailed 1 warn
    StrCpy $0 $dbMigrateRoot
    StrCpy $1 $dbTargetRoot
    Call DBForesterValidateTarget
    StrCmp $dbTargetSafe 1 0 warn
    StrCpy $8 0
    StrCpy $9 $dbSnapshot
    StrCpy $4 $dbRemoveHash
    ${If} ${UAC_IsInnerInstance}
      !insertmacro UAC_AsUser_Call Function DBForesterRemovePersonal ${UAC_SYNCREGISTERS}
    ${Else}
      Call DBForesterRemovePersonal
    ${EndIf}
    Push $8
    ; No rollback is permitted after we have accepted a complete machine copy.
    Call DBForesterVerifyMachine
    Pop $8
    StrCmp $8 1 0 warn
    StrCpy $dbPhase "done"
    Call DBForesterSavePhase
    StrCmp $8 1 0 warn
    !insertmacro DBForesterClearEvidence
    DeleteRegKey /ifempty ${DBF_HIVE} "${DBF_JOURNAL}"
    Goto success
    warn:
      StrCpy $dbFinishText "$(DBForesterCleanupPending)"
      DetailPrint "$dbFinishText"
    success:
      SetErrorLevel 0
    done:
      ClearErrors
      Return
    failed:
      Call DBForesterInstallFailed
  FunctionEnd
!macroend

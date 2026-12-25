; Never replace or recursively remove a pre-existing path during migration.
; The only filenames used for publication or rollback come from the package.
!include "${DBFORESTER_PAYLOAD}"
Var dbWalk
Var dbBad
Var dbReference
Var dbIcon
Var dbRegistryStarted

!macro customFiles_x64
  Call DBForesterAfterExtract
!macroend
!macro customFiles_arm64
  Call DBForesterAfterExtract
!macroend
!macro customFiles_ia32
  Call DBForesterAfterExtract
!macroend

!macro DBForesterEntry RELATIVE SIZE SHA
  StrCpy $0 "${RELATIVE}"
  StrCpy $1 "${SIZE}"
  StrCpy $2 "${SHA}"
  Call DBForesterFile
!macroend

; Under a valid retry, only missing values or identical values are allowed.
; Roll back a new value only while it still matches the installer output.
!macro DBForesterRegistration TYPE KEY NAME EXPECTED
  ClearErrors
  ReadReg${TYPE} $0 ${DBF_HIVE} "${KEY}" "${NAME}"
  ${If} $dbWalk == "publish"
    ${If} ${Errors}
      ; A value of the wrong type or too long to read is not a free slot.
      StrCpy $2 0
      ${Do}
        ClearErrors
        EnumRegValue $3 ${DBF_HIVE} "${KEY}" $2
        ${IfThen} ${Errors} ${|} ${ExitDo} ${|}
        ${IfThen} $3 == "${NAME}" ${|} StrCpy $dbBad 1 ${|}
        IntOp $2 $2 + 1
      ${Loop}
      WriteINIStr "$PLUGINSDIR\created.ini" Registry "${NAME}" 1
    ${ElseIf} $0 != '${EXPECTED}'
      StrCpy $dbBad 1
    ${EndIf}
  ${ElseIf} $dbWalk == "undo"
    ${IfNot} ${Errors}
    ${AndIf} $0 == '${EXPECTED}'
      ReadINIStr $1 "$PLUGINSDIR\created.ini" Registry "${NAME}"
      ${If} $1 == 1
        DeleteRegValue ${DBF_HIVE} "${KEY}" "${NAME}"
      ${EndIf}
    ${EndIf}
  ${ElseIf} ${Errors}
  ${OrIf} $0 != '${EXPECTED}'
    StrCpy $dbBad 1
  ${EndIf}
!macroend

!macro DBForesterIntegrity
  Function DBForesterRegistry
    !insertmacro DBForesterRegistration Str "${DBF_INSTALL}" InstallLocation "$INSTDIR"
    !insertmacro DBForesterRegistration Str "${DBF_INSTALL}" KeepShortcuts "true"
    !insertmacro DBForesterRegistration Str "${DBF_INSTALL}" ShortcutName "${SHORTCUT_NAME}"
    !insertmacro DBForesterRegistration Str "${DBF_UNINSTALL}" DisplayName "${UNINSTALL_DISPLAY_NAME}"
    !insertmacro DBForesterRegistration Str "${DBF_UNINSTALL}" DisplayVersion "${VERSION}"
    !insertmacro DBForesterRegistration Str "${DBF_UNINSTALL}" UninstallString '"$INSTDIR\${UNINSTALL_FILENAME}" /allusers'
    !insertmacro DBForesterRegistration Str "${DBF_UNINSTALL}" QuietUninstallString '"$INSTDIR\${UNINSTALL_FILENAME}" /allusers /S'
    !insertmacro DBForesterRegistration DWORD "${DBF_UNINSTALL}" NoModify 1
    !insertmacro DBForesterRegistration DWORD "${DBF_UNINSTALL}" NoRepair 1
    !ifdef ESTIMATED_SIZE
      !insertmacro DBForesterRegistration DWORD "${DBF_UNINSTALL}" EstimatedSize ${ESTIMATED_SIZE}
    !endif
    !insertmacro DBForesterRegistration Str "${DBF_UNINSTALL}" DisplayIcon "$INSTDIR\uninstallerIcon.ico"
    !ifdef COMPANY_NAME
      !insertmacro DBForesterRegistration Str "${DBF_UNINSTALL}" Publisher "${COMPANY_NAME}"
    !endif
    !ifdef APP_DESCRIPTION
      !insertmacro DBForesterRegistration Str "${DBF_UNINSTALL}" Comments "${APP_DESCRIPTION}"
    !endif
  FunctionEnd

  ; $0 = parent directory. Validate ancestors on each pass, creating missing
  ; directories one at a time. Empty directory removal requires the same ID.
  Function DBForesterParents
    System::Store S
    StrCmp $0 $dbTargetRoot done
    System::Call 'shlwapi::PathIsPrefixW(w "$dbTargetRoot", w r0) i.r1'
    StrCmp $1 1 0 failed
    ${StdUtils.HashText} $2 "SHA2-512" "$0"
    StrCpy $3 $0
    ${GetParent} "$0" $0
    StrCmp $dbWalk "undo" remove
    Call DBForesterParents
    StrCmp $dbBad 0 0 done
    StrCpy $0 $3
    System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
    ${If} $1 == -1
      StrCmp $dbWalk "publish" 0 failed
      System::Call 'kernel32::CreateDirectoryW(w r0, p 0) i.r1'
      StrCmp $1 1 0 failed
      Call DBForesterIdentify
      StrCmp $dbFileId "" failed
      WriteINIStr "$PLUGINSDIR\created.ini" Directories "$2" "$dbFileId"
    ${Else}
      IntOp $1 $1 & 0x410
      StrCmp $1 16 0 failed
    ${EndIf}
    Goto done
    remove:
      ReadINIStr $1 "$PLUGINSDIR\created.ini" Directories "$2"
      StrCmp $1 "" done
      StrCpy $4 $0
      StrCpy $0 $3
      Call DBForesterIdentify
      StrCmp $dbFileId $1 0 done
      ClearErrors
      RMDir "$0"
      IfErrors done
      StrCpy $0 $4
      Call DBForesterParents
      Goto done
    failed:
      StrCpy $dbBad 1
    done:
      System::Store L
  FunctionEnd

  ; $0 = compiled relative path, $1 = expected length (or embedded file),
  ; $2 = SHA-512. CopyFile's fail-if-exists protects unrelated files on retry.
  Function DBForesterFile
    StrCmp $dbBad 0 0 done
    StrCpy $3 "$dbTargetRoot\$0"
    StrCpy $4 "$dbStage\$0"
    StrLen $5 $3
    IntCmp $5 260 failed 0 failed
    ${StdUtils.HashText} $6 "SHA2-512" "$0"
    ${GetParent} "$3" $0
    StrCmp $dbWalk "undo" undo
    Call DBForesterParents
    StrCmp $dbBad 0 0 done
    ${If} $dbWalk == "publish"
      System::Call 'kernel32::GetFileAttributesW(w r4) i.r5'
      IntOp $5 $5 & 0x410
      StrCmp $5 0 0 failed
      ${StdUtils.HashFile} $5 "SHA2-512" "$4"
      StrCmp $5 $2 0 failed
      System::Call 'kernel32::CopyFileW(w r4, w r3, i 1) i.r5 ?e'
      Pop $7
      ${If} $5 == 0
        StrCmp $7 80 0 failed
      ${Else}
        StrCpy $0 $3
        Call DBForesterIdentify
        StrCmp $dbFileId "" failed
        WriteINIStr "$PLUGINSDIR\created.ini" Files "$6" "$dbFileId"
        Return
      ${EndIf}
    ${EndIf}
    System::Call 'kernel32::GetFileAttributesW(w r3) i.r5'
    IntOp $5 $5 & 0x410
    StrCmp $5 0 0 failed
    ClearErrors
    FileOpen $5 "$3" r
    IfErrors failed
    FileSeek $5 0 END $7
    FileClose $5
    IfErrors failed
    StrCmp $1 "embedded" +2
    StrCmp $7 $1 0 failed
    ${StdUtils.HashFile} $5 "SHA2-512" "$3"
    StrCmp $5 $2 done failed
    undo:
      ReadINIStr $5 "$PLUGINSDIR\created.ini" Files "$6"
      StrCmp $5 "" done
      StrCpy $0 $3
      Call DBForesterIdentify
      StrCmp $dbFileId $5 0 done
      ${StdUtils.HashFile} $5 "SHA2-512" "$3"
      StrCmp $5 $2 0 done
      Delete "$3"
      ${GetParent} "$3" $0
      Call DBForesterParents
      Return
    failed:
      DetailPrint "$3"
      StrCpy $dbBad 1
    done:
  FunctionEnd

  Function DBForesterFiles
    !insertmacro DBForesterPayload
    !insertmacro DBForesterEntry "uninstallerIcon.ico" "embedded" "$dbIcon"
    !insertmacro DBForesterEntry "${UNINSTALL_FILENAME}" "embedded" "$dbReference"
  FunctionEnd

  ; Restore the true destination before registryAddInstallInfo. The template
  ; still writes its own copy of the uninstaller to the temporary OUTDIR.
  Function DBForesterAfterExtract
    StrCmp $installMode "all" 0 done
    InitPluginsDir
    ClearErrors
    File "/oname=$PLUGINSDIR\reference.exe" "${UNINSTALLER_OUT_FILE}"
    File "/oname=$PLUGINSDIR\reference.ico" "${UNINSTALLER_ICON}"
    IfErrors failed
    ${StdUtils.HashFile} $dbReference "SHA2-512" "$PLUGINSDIR\reference.exe"
    ${StdUtils.HashFile} $dbIcon "SHA2-512" "$PLUGINSDIR\reference.ico"
    StrLen $0 $dbReference
    StrCmp $0 128 0 failed
    StrLen $0 $dbIcon
    StrCmp $0 128 0 failed
    StrCmp $dbStage "" done
    StrCmp $OUTDIR $dbStage 0 failed
    StrCpy $INSTDIR $dbTargetRoot
    ClearErrors
    CopyFiles /SILENT "$PLUGINSDIR\reference.exe" "$dbStage\${UNINSTALL_FILENAME}"
    IfErrors failed
    StrCpy $0 $dbTargetRoot
    StrCpy $1 $dbUserRoot
    Call DBForesterCheckTarget
    Call DBForesterIdentify
    StrCmp $dbFileId "" failed
    StrCmp $dbFileId $dbTargetId 0 failed
    StrCpy $dbWalk "publish"
    StrCpy $dbBad 0
    Call DBForesterRegistry
    StrCmp $dbBad 0 0 failed
    Call DBForesterFiles
    StrCmp $dbBad 0 0 failed
    ${If} $dbMigrateRoot != ""
      StrCpy $dbPhase "verifying"
      Call DBForesterSavePhase
      StrCmp $8 1 0 failed
    ${EndIf}
    StrCpy $dbRegistryStarted 1
    done:
      ClearErrors
      Return
    failed:
      Call DBForesterInstallFailed
  FunctionEnd

  Function DBForesterVerifyMachine
    StrCmp $installMode "all" 0 done
    StrCmp $dbReference "" failed
    GetFullPathName $0 "$INSTDIR"
    StrCmp $0 $dbTargetRoot 0 failed
    StrCpy $1 $dbUserRoot
    Call DBForesterCheckTarget
    ${If} $dbStage != ""
      Call DBForesterIdentify
      StrCmp $dbFileId $dbTargetId 0 failed
    ${EndIf}
    StrCpy $dbWalk "verify"
    StrCpy $dbBad 0
    Call DBForesterRegistry
    StrCmp $dbBad 0 0 failed
    StrCpy $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    Call DBForesterProduct
    StrCmp $dbProductMatches 1 0 failed
    StrCmpS $dbProductVersion "${DBF_PRODUCT_VERSION}" 0 failed
    StrCmpS $dbFileVersion "${DBF_FILE_VERSION}" 0 failed
    StrCpy $0 "$INSTDIR\${UNINSTALL_FILENAME}"
    Call DBForesterProduct
    StrCmp $dbProductMatches 1 0 failed
    Call DBForesterFiles
    StrCmp $dbBad 0 0 failed
    StrCpy $dbVerified 1
    done:
      ClearErrors
      Return
    failed:
      Call DBForesterInstallFailed
  FunctionEnd

  Function DBForesterInstallFailed
    SetErrorLevel 2
    StrCpy $dbFinishText "$(DBForesterInstallError)"
    StrCmp $dbVerified 1 notify
    StrCmp $dbStage "" notify
    StrCpy $INSTDIR $dbTargetRoot
    StrCpy $0 $dbTargetRoot
    StrCpy $1 $dbUserRoot
    Call DBForesterCheckTarget
    Call DBForesterIdentify
    StrCmp $dbFileId "" notify
    StrCmp $dbFileId $dbTargetId 0 notify
    StrCpy $dbBad 0
    StrCpy $dbWalk "undo"
    Call DBForesterFiles
    ${If} $dbRegistryStarted == 1
      Call DBForesterRegistry
    ${EndIf}
    StrCmp $dbSnapshot "" notify
    Call DBForesterReadSource
    StrCmp $8 1 0 notify
    StrCmp $6 $dbSnapshot 0 notify
    StrCpy $dbFinishText "$(DBForesterPersonalPreserved)"
    notify:
      MessageBox MB_ICONSTOP|MB_OK "$dbFinishText" /SD IDOK
      Quit
  FunctionEnd
!macroend

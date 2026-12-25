; Included only by verify:uninstall in a generated copy of the UI definition.
; No switch, choice file or test callback is compiled into a shipping package.
!if "${APP_ID}" != "${FIXTURE_ID}"
  !error "Unexpected uninstaller fixture identity"
!endif
!if "${PRODUCT_FILENAME}" == "DBForester"
  !error "Never exercise the production uninstaller"
!endif
!if "${PRODUCT_FILENAME}" != "${FIXTURE_PRODUCT}"
  !error "Unexpected profile path"
!endif
!if "${APP_PACKAGE_NAME}" != "${FIXTURE_NAME}"
  !error "Unexpected cache path"
!endif
Var fixtureChoice
Var fixtureLock

Function un.FixtureShow
  Call un.DBForesterShowOptions
  ${NSD_CreateTimer} un.FixtureChoose 120
FunctionEnd

Function un.FixtureChoose
  ${NSD_KillTimer} un.FixtureChoose
  StrCmp $INSTDIR "${FIXTURE_DIR}" 0 fail
  FileOpen $0 "${FIXTURE_ROOT}\choice" r
  FileRead $0 $fixtureChoice
  FileClose $0
  StrCmp $fixtureChoice "blocked" blocked
  StrCmp $dbDataBox "" fail
  StrCmp $dbCacheBox "" fail
  ${NSD_GetState} $dbDataBox $0
  ${NSD_GetState} $dbCacheBox $1
  StrCmp $0 0 0 fail
  StrCmp $1 0 0 fail
  StrCpy $0 $fixtureChoice 1
  StrCpy $1 $fixtureChoice 1 1
  StrCmp $0 "1" 0 +2
    SendMessage $dbDataBox ${BM_SETCHECK} ${BST_CHECKED} 0
  StrCmp $1 "1" 0 +2
    SendMessage $dbCacheBox ${BM_SETCHECK} ${BST_CHECKED} 0
  ${If} $fixtureChoice == "10-locked"
  ${OrIf} $fixtureChoice == "11-program"
    StrCpy $1 "${FIXTURE_FILE}"
    ${If} $fixtureChoice == "11-program"
      StrCpy $1 "$INSTDIR\in-use.bin"
    ${EndIf}
    System::Call 'kernel32::CreateFileW(w r1, i 0x80000000, i 0, p 0, i 3, i 0, p 0) p.r0'
    StrCmp $0 -1 fail
    StrCpy $fixtureLock $0
  ${EndIf}
  StrCmp $fixtureChoice "11-cancel" cancel
  ; Let NSIS itself run the normal page leave, uninstall and finish hooks.
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 1, p 0)'
  Return
  blocked:
    StrCmp $dbDataBox "" 0 fail
    StrCmp $dbCacheBox "" 0 fail
  cancel:
    FileOpen $0 "${FIXTURE_ROOT}\cancelled" w
    FileWrite $0 "$fixtureChoice"
    FileClose $0
  fail:
    System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 2, p 0)'
FunctionEnd

Function un.FixtureFinish
  ${If} $fixtureLock != ""
    System::Call 'kernel32::CloseHandle(p $fixtureLock)'
  ${EndIf}
  FileOpen $0 "${FIXTURE_ROOT}\finished" w
  FileWriteUTF16LE $0 "$dbFinishText"
  FileClose $0
  System::Call 'user32::PostMessageW(p $HWNDPARENT, i 0x111, p 1, p 0)'
FunctionEnd
